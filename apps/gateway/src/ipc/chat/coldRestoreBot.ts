import { createId, resolveModelConfig, type ChatMessage } from '@okbot/shared';
import {
  resumeAgentChatAfterHitl,
  runAgentChat,
  createOkbotFileSession,
  createMeshFollowUpStripper,
  stripLeadingCommittedInterim,
  resumeMeshCalleeAfterHitl,
  formatMeshResumeNote,
} from '@okbot/agent';
import {
  attachTraceHooks,
  createRunGuards,
  handleRunFailure,
  isAbortLikeError,
  resolveRunFinishStatus,
  sealMessageTrace,
} from '../runGuards';
import {
  acquireRunSlot,
  ownerHasRuns,
  registerOwnerRun,
  setOwnerRunCheckpointFlush,
  unregisterOwnerRun,
} from '../ownerRuns';
import { createApprovalWaiter, releaseRunApprovals } from '../approvalWaiter';
import { mcpToolsForRun } from '../../mcpRuntime';
import { buildMeshPeerSpecs, computerRouteFor, createMeshExchangeHandler, findLatestUnansweredMeshAsk, skillLookupFor } from '../chatTurnHelpers';
import { historySearchForOwner } from '../historySearchTool';
import { scheduleManageForOwner } from '../scheduleTool';
import { memoryManageForBot } from '../memoryTool';
import { taskProgressManageForOwner } from '../taskProgressTool';
import { noteManageForOwner } from '../noteTool';
import { libraryWriteGateForOwner } from '../sameTopicArtifactGate';
import { applyAssistantSendMessage, applyEmojiOnlyFinalGuard } from '../messageReaction';
import { buildInterruptedRunResumeContext } from './softSteerResumeContext';
import {
  clearAssistantStatusPlaceholder,
  clearLiveAssistantForTools,
  commitLiveAssistantBubble,
  dropLeftoverFinalAfterSendMessage,
  emitAssistantMessageBubble,
  emitAssistantStatusPlaceholder,
  persistAssistantContent,
  persistTurnUsageTrace,
  type LiveAssistantState,
  type TurnContext,
} from './turnContext';
type DiskPending = ReturnType<TurnContext['storage']['listAllPendingHitl']>[number];

/** Cold-restore a 1:1 bot HITL after process restart. */
export async function resumeBotAfterRestart(
  ctx: TurnContext,
  bot: ReturnType<TurnContext['storage']['listBots']>[number],
  disk: DiskPending,
  decision: { approved: boolean; message?: string },
): Promise<{ ok: boolean; error?: string; resumed?: boolean; aborted?: boolean }> {
      if (ownerHasRuns(ctx.abortControllers, bot.id)) {
        return { ok: false, error: '该助手已有进行中的任务' };
      }

      const runSlot = await acquireRunSlot(bot.id);
      // Re-check after waiting on the exclusive chain (a chat turn may have started).
      if (ownerHasRuns(ctx.abortControllers, bot.id)) {
        runSlot.release();
        return { ok: false, error: '该助手已有进行中的任务' };
      }

      const live: LiveAssistantState = {
        assistantId: disk.messageId,
        assistantMsg: {
          id: disk.messageId,
          role: 'assistant',
          content: '',
          createdAt: new Date().toISOString(),
        },
      };
      const meshFollowUp = createMeshFollowUpStripper();
      const controller = new AbortController();
      const resumeRunId = createId('run');
      /** Approvals parked by this resumed run; only these are released at the end. */
      const parkedRequestIds = new Set<string>();
      registerOwnerRun(ctx.abortControllers, bot.id, resumeRunId, controller);
      let turnNoteCard: import('@okbot/shared').NoteCardMeta | null = null;
      // Do NOT clear pending HITL until resume succeeds — a failed resume must leave
      // the card on disk so the user can retry (fail-closed retain).

      const settings = ctx.storage.getSettings();
      const sendMessageEnabled = settings.tools?.send_message?.enabled !== false;
      let sentMessageThisTurn = false;
      let lastSealedAssistant: ChatMessage | null = null;
      const emitResumeTurn: typeof ctx.sendRuntimeEvent = (event) => {
        if (
          event.type === 'assistant_message' &&
          event.botId === bot.id &&
          event.message.role === 'assistant' &&
          !event.message.meshExchange
        ) {
          lastSealedAssistant = event.message;
        }
        ctx.sendRuntimeEvent(event);
      };
      const modelConfig = resolveModelConfig(settings.model, { providerId: bot.providerId, modelId: bot.modelId });
      const guards = createRunGuards({
        controller,
      });
      try {
        const soulMd = ctx.storage.readSoulMd(bot.id);
        const skillsText = ctx.storage.formatSkillsForPrompt(bot.id);
        const skillLookup = skillLookupFor(ctx.storage, bot.id);
        const turnGlobalHitIds = new Set<string>();
        const memoriesText = ctx.storage.formatMemoriesForPrompt(bot.id, {
          ...(disk.userText ? { query: disk.userText } : {}),
          recordHits: false,
          recordedGlobalHitIds: turnGlobalHitIds,
        });
        const summaryState = ctx.storage.readSessionSummary(bot.id);
        const sessionSummary = summaryState?.summary?.trim() || '';
        const fileSession = createOkbotFileSession(
          ctx.storage.createSessionStore(bot.id, {
            afterMessageId: summaryState?.coveredThroughId ?? null,
            runId: resumeRunId,
          }),
        );

        const meshPeers = buildMeshPeerSpecs(ctx.storage, bot.id, {
          recordedGlobalHitIds: turnGlobalHitIds,
          recordHits: false,
        });
        const meshExchange = createMeshExchangeHandler({
          storage: ctx.storage,
          emit: (event) => emitResumeTurn(event),
        });

        // Mesh ask_assistant callee HITL: serializedRunState belongs to the peer, not the caller.
        if (disk.squadMember && disk.squadMember.botId) {
          const tag = disk.squadMember;
          const peer = meshPeers.find((p) => p.id === tag.botId);
          if (!peer) {
            throw new Error(`恢复失败：找不到被呼叫的助手（${tag.botId}）`);
          }
          const peerRoster = meshPeers.map((p) => ({
            id: p.id,
            name: p.name,
            description: p.description,
          }));
          const persistedExchangeId =
            typeof tag.exchangeId === 'string' && tag.exchangeId.trim()
              ? tag.exchangeId.trim()
              : undefined;
          const unansweredAskExchangeId = persistedExchangeId
            ? undefined
            : findLatestUnansweredMeshAsk(ctx.storage.getMessages(bot.id), {
                peerBotId: tag.botId,
                callerBotId: bot.id,
              })?.meshExchange?.exchangeId;
          const calleeOut = await resumeMeshCalleeAfterHitl({
            peer,
            task: tag.task || '',
            callerBotId: bot.id,
            callerName: bot.name,
            ...(persistedExchangeId ? { exchangeId: persistedExchangeId } : {}),
            ...(unansweredAskExchangeId ? { unansweredAskExchangeId } : {}),
            peers: meshPeers,
            mesh: { depth: 0, stack: [bot.id] },
            model: modelConfig,
            tools: settings.tools,
            security: settings.security,
            toolRunBudget: guards.budget,
            web: settings.web,
            ownerId: bot.id,
            resourcesDir: ctx.storage.ownerResourcesDir(bot.id),
            onGeneratedImageSaved: (info) => {
              try {
                ctx.storage.indexOwnerResourceFile(bot.id, {
                  filePath: info.filePath,
                  title: info.title,
                  createdBy: 'assistant',
                });
              } catch (err) {
                console.error('[okbot] indexOwnerResourceFile failed', err);
              }
            },
            assertLibraryWriteAllowed: libraryWriteGateForOwner(
              ctx.storage,
              bot.id,
              ctx.storage.ownerResourcesDir(bot.id),
            ),
            computerRoute: computerRouteFor(settings, disk.userText, disk.computerId),
            rosterForCallee: (calleeId) => peerRoster.filter((p) => p.id !== calleeId),
            signal: controller.signal,
            serializedRunState: disk.serializedRunState,
            requestId: disk.requestId,
            toolName: disk.toolName,
            ...(typeof disk.callId === 'string' && disk.callId.trim()
              ? { callId: disk.callId.trim() }
              : {}),
            ...(disk.arguments !== undefined ? { arguments: disk.arguments } : {}),
            decision,
            onMeshExchange: meshExchange,
            onToolApprovalRequest: createApprovalWaiter(ctx, {
              ownerId: bot.id,
              messageId: () => live.assistantId,
              settings,
              signal: controller.signal,
              computerId: disk.computerId,
              userText: disk.userText,
              runId: resumeRunId,
              onParked: (id) => parkedRequestIds.add(id),
            }),
            onToolResult: ({ requestId, toolName, approved, output }) => {
              if (!approved) {
                guards.budget.recordRejection(toolName, {}, output);
              }
              emitResumeTurn({
                type: 'tool_result',
                botId: bot.id,
                messageId: live.assistantId,
                requestId,
                toolName,
                approved,
                output,
                runId: resumeRunId,
              });
            },
            ...attachTraceHooks(guards, (sample) => ctx.storage.recordContextUsage(bot.id, sample)),
          });

          try {
            ctx.storage.clearPendingHitlRequest(bot.id, disk.requestId);
          } catch (err) {
            console.error('[okbot] clear pending hitl after mesh callee resume failed', err);
          }

          // Continue the caller with a resume note (mirrors squad captain continuation).
          const resumeNote = formatMeshResumeNote(calleeOut.peerName, calleeOut.task, calleeOut.reply);
          const result = await runAgentChat({
            botName: bot.name,
            botDescription: bot.description,
            soulMd,
            skillsText,
            skillLookup,
            historySearch: historySearchForOwner(ctx.storage, bot.id),
            scheduleManage: scheduleManageForOwner(ctx.storage, bot.id),
      memoryManage: memoryManageForBot(ctx.storage, bot.id),
            noteManage: noteManageForOwner(ctx.storage, bot.id, (card) => {
              turnNoteCard = card;
            }),
            taskProgressManage: async (input) => {
              const r = await taskProgressManageForOwner(ctx.storage, bot.id)(input);
              try {
                emitResumeTurn({
                  type: 'tasks_changed',
                  botId: bot.id,
                  tasks: ctx.storage.loadOpenTasks(bot.id),
                });
              } catch (err) {
                console.error('[okbot] tasks_changed emit failed', err);
              }
              return r;
            },
            web: settings.web,
            memoriesText,
            sessionSummary: sessionSummary || undefined,
            taskProgressText: ctx.storage.formatTaskProgressForPrompt(bot.id) || undefined,
            resumeContextText: buildInterruptedRunResumeContext(ctx.storage, bot.id, 'cold_restore'),
            assistantRoleTemplate: settings.instructions?.assistantRoleTemplate,
            isDefaultAssistant: settings.defaultAssistantId === bot.id,
            focusMode: bot.focusMode === true,
            model: modelConfig,
            tools: settings.tools,
            security: settings.security,
            toolRunBudget: guards.budget,
            buildExtraTools: async ({ onBeforeToolExecute, toolRunBudget }) =>
              mcpToolsForRun(settings, toolRunBudget, onBeforeToolExecute),
            session: fileSession,
            ownerId: bot.id,
            resourcesDir: ctx.storage.ownerResourcesDir(bot.id),
            onGeneratedImageSaved: (info) => {
              try {
                ctx.storage.indexOwnerResourceFile(bot.id, {
                  filePath: info.filePath,
                  title: info.title,
                  createdBy: 'assistant',
                });
              } catch (err) {
                console.error('[okbot] indexOwnerResourceFile failed', err);
              }
            },
            assertLibraryWriteAllowed: libraryWriteGateForOwner(
              ctx.storage,
              bot.id,
              ctx.storage.ownerResourcesDir(bot.id),
            ),
            computerRoute: computerRouteFor(settings, disk.userText, disk.computerId),
            meshPeers,
            meshSettings: settings.mesh,
            meshDepth: 0,
            meshStack: [bot.id],
            userText: resumeNote,
            signal: controller.signal,
            onClearLiveText: async () => {
              await clearLiveAssistantForTools(live, {
                ownerId: bot.id,
                runId: resumeRunId,
                showThinking: modelConfig.showThinking,
                storage: ctx.storage,
                emit: (event) => emitResumeTurn(event),
                noteCommitted: (t) => meshFollowUp.noteCommitted(t),
              }, { persistVisible: !sendMessageEnabled });
            },
            onCommitLiveAssistant: async () => {
              await commitLiveAssistantBubble(live, {
                ownerId: bot.id,
                runId: resumeRunId,
                showThinking: modelConfig.showThinking,
                storage: ctx.storage,
                emit: (event) => emitResumeTurn(event),
                noteCommitted: (t) => meshFollowUp.noteCommitted(t),
              }, { meshInterim: true, logLabel: 'commit mesh interim assistant' });
            },
            emitAssistantMessage: async (input) => {
              await applyAssistantSendMessage(
                ctx,
                bot.id,
                input,
                async (content) => {
                  await emitAssistantMessageBubble(live, content, {
                    ownerId: bot.id,
                    runId: resumeRunId,
                    showThinking: modelConfig.showThinking,
                    storage: ctx.storage,
                    emit: (event) => emitResumeTurn(event),
                    noteCommitted: (t) => meshFollowUp.noteCommitted(t),
                  });
                  sentMessageThisTurn = true;
                },
                {
                  onReacted: (emoji) => {
                    (live.reactedEmojisThisTurn ??= []).push(emoji);
                  },
                },
              );
            },
            setAssistantStatus: (status) =>
              emitAssistantStatusPlaceholder(live, status, {
                ownerId: bot.id,
                runId: resumeRunId,
                emit: (event) => emitResumeTurn(event),
              }),
            onDelta: (delta) => {
              const piece = meshFollowUp.acceptDelta(delta);
              if (piece == null || !piece) return;
              live.assistantMsg.content += piece;
            },
            ...attachTraceHooks(guards, (sample) => ctx.storage.recordContextUsage(bot.id, sample)),
            onMeshExchange: meshExchange,
            onToolApprovalRequest: createApprovalWaiter(ctx, {
              ownerId: bot.id,
              messageId: () => live.assistantId,
              settings,
              signal: controller.signal,
              computerId: disk.computerId,
              userText: disk.userText,
              runId: resumeRunId,
              onParked: (id) => parkedRequestIds.add(id),
            }),
            onToolResult: ({ requestId, toolName, approved, output }) => {
              if (!approved) {
                guards.budget.recordRejection(toolName, {}, output);
              }
              emitResumeTurn({
                type: 'tool_result',
                botId: bot.id,
                messageId: live.assistantId,
                requestId,
                toolName,
                approved,
                output,
                runId: resumeRunId,
              });
            },
            registerCheckpointFlush: (flush) => {
              setOwnerRunCheckpointFlush(bot.id, resumeRunId, flush);
            },
            onRunCheckpoint: ({ serializedRunState }) => {
              try {
                ctx.storage.saveRunCheckpoint(bot.id, {
                  kind: 'bot',
                  runId: resumeRunId,
                  messageId: live.assistantId,
                  serializedRunState,
                  createdAt: new Date().toISOString(),
                  computerId: disk.computerId,
                  userText: disk.userText,
                });
              } catch (err) {
                console.error('[okbot] save run checkpoint failed', err);
              }
            },
          });

          const interim = meshFollowUp.getCommitted();
          let finalized = (result.content || '').trim()
            ? result.content
            : live.assistantMsg.content;
          finalized = meshFollowUp.finalize(finalized || '');
          if (interim) {
            finalized = stripLeadingCommittedInterim(finalized, interim);
            live.assistantMsg.content = stripLeadingCommittedInterim(live.assistantMsg.content, interim);
          }
          if (
            finalized &&
            (!live.assistantMsg.content.trim() || finalized.length >= live.assistantMsg.content.length)
          ) {
            live.assistantMsg.content = finalized;
          }
          live.assistantMsg.content = persistAssistantContent(
          live.assistantMsg.content,
          modelConfig.showThinking,
          { ownerId: bot.id, storage: ctx.storage },
        );
          live.assistantMsg.content = await applyEmojiOnlyFinalGuard(
            ctx,
            bot.id,
            live.assistantMsg.content,
            { reactedEmojisThisTurn: live.reactedEmojisThisTurn },
          );
        dropLeftoverFinalAfterSendMessage(live, sentMessageThisTurn);
        const botTrace = sealMessageTrace(
          guards,
          resolveRunFinishStatus({ aborted: controller.signal.aborted }),
        );
        const doneMeta = await persistTurnUsageTrace({
          live,
          lastSealed: lastSealedAssistant,
          usage: result.usage,
          trace: botTrace,
          noteCard: controller.signal.aborted ? null : turnNoteCard,
          host: {
            ownerId: bot.id,
            runId: resumeRunId,
            storage: ctx.storage,
            emit: emitResumeTurn,
          },
        });
        if (result.usage && (result.usage.input || result.usage.output || result.usage.cache)) {
          try {
            ctx.storage.recordUsage(bot.id, result.usage, { modelId: modelConfig.model });
          } catch (err) {
            console.error('[okbot] record bot usage failed', err);
          }
        }
        emitResumeTurn({
          type: 'done',
          botId: bot.id,
          messageId: doneMeta.messageId,
          content: doneMeta.content,
          usage: result.usage,
          ...(botTrace ? { trace: botTrace } : {}),
          ...(doneMeta.noteCard ? { noteCard: doneMeta.noteCard } : {}),
          ...(controller.signal.aborted ? { aborted: true } : {}),
        });
          try {
            ctx.storage.clearRunCheckpoint(bot.id);
          } catch (err) {
            console.error('[okbot] clear run checkpoint after mesh resume failed', err);
          }
          return { ok: true, resumed: true };
        }

        const result = await resumeAgentChatAfterHitl({
          botName: bot.name,
          botDescription: bot.description,
          soulMd,
          skillsText,
          skillLookup,
          historySearch: historySearchForOwner(ctx.storage, bot.id),
          scheduleManage: scheduleManageForOwner(ctx.storage, bot.id),
      memoryManage: memoryManageForBot(ctx.storage, bot.id),
          noteManage: noteManageForOwner(ctx.storage, bot.id, (card) => {
              turnNoteCard = card;
            }),
          taskProgressManage: async (input) => {
            const result = await taskProgressManageForOwner(ctx.storage, bot.id)(input);
            try {
              emitResumeTurn({
                type: 'tasks_changed',
                botId: bot.id,
                tasks: ctx.storage.loadOpenTasks(bot.id),
              });
            } catch (err) {
              console.error('[okbot] tasks_changed emit failed', err);
            }
            return result;
          },
          web: settings.web,
          memoriesText,
          sessionSummary: sessionSummary || undefined,
          taskProgressText: ctx.storage.formatTaskProgressForPrompt(bot.id) || undefined,
          resumeContextText: buildInterruptedRunResumeContext(ctx.storage, bot.id, 'cold_restore'),
          assistantRoleTemplate: settings.instructions?.assistantRoleTemplate,
          isDefaultAssistant: settings.defaultAssistantId === bot.id,
          focusMode: bot.focusMode === true,
          model: modelConfig,
          tools: settings.tools,
          security: settings.security,
          toolRunBudget: guards.budget,
          buildExtraTools: async ({ onBeforeToolExecute, toolRunBudget }) =>
              mcpToolsForRun(settings, toolRunBudget, onBeforeToolExecute),
          session: fileSession,
          ownerId: bot.id,
          resourcesDir: ctx.storage.ownerResourcesDir(bot.id),
          onGeneratedImageSaved: (info) => {
            try {
              ctx.storage.indexOwnerResourceFile(bot.id, {
                filePath: info.filePath,
                title: info.title,
                createdBy: 'assistant',
              });
            } catch (err) {
              console.error('[okbot] indexOwnerResourceFile failed', err);
            }
          },
          assertLibraryWriteAllowed: libraryWriteGateForOwner(
            ctx.storage,
            bot.id,
            ctx.storage.ownerResourcesDir(bot.id),
          ),
          computerRoute: computerRouteFor(settings, disk.userText, disk.computerId),
          meshPeers,
          meshSettings: settings.mesh,
          meshDepth: 0,
          meshStack: [bot.id],
          signal: controller.signal,
          serializedRunState: disk.serializedRunState,
          requestId: disk.requestId,
          toolName: disk.toolName,
          ...(typeof disk.callId === 'string' && disk.callId.trim()
            ? { callId: disk.callId.trim() }
            : {}),
          ...(disk.arguments !== undefined ? { arguments: disk.arguments } : {}),
          decision,
          onClearLiveText: async () => {
            await clearLiveAssistantForTools(live, {
              ownerId: bot.id,
              runId: resumeRunId,
              showThinking: modelConfig.showThinking,
              storage: ctx.storage,
              emit: (event) => emitResumeTurn(event),
              noteCommitted: (t) => meshFollowUp.noteCommitted(t),
            }, { persistVisible: !sendMessageEnabled });
          },
          onCommitLiveAssistant: async () => {
            await commitLiveAssistantBubble(live, {
              ownerId: bot.id,
              runId: resumeRunId,
              showThinking: modelConfig.showThinking,
              storage: ctx.storage,
              emit: (event) => emitResumeTurn(event),
              noteCommitted: (t) => meshFollowUp.noteCommitted(t),
            }, { meshInterim: true, logLabel: 'commit mesh interim assistant' });
          },
          emitAssistantMessage: async (input) => {
            await applyAssistantSendMessage(
              ctx,
              bot.id,
              input,
              async (content) => {
                await emitAssistantMessageBubble(live, content, {
                  ownerId: bot.id,
                  runId: resumeRunId,
                  showThinking: modelConfig.showThinking,
                  storage: ctx.storage,
                  emit: (event) => emitResumeTurn(event),
                  noteCommitted: (t) => meshFollowUp.noteCommitted(t),
                });
                  sentMessageThisTurn = true;
              },
              {
                onReacted: (emoji) => {
                  (live.reactedEmojisThisTurn ??= []).push(emoji);
                },
              },
            );
          },
          setAssistantStatus: (status) =>
            emitAssistantStatusPlaceholder(live, status, {
              ownerId: bot.id,
              runId: resumeRunId,
              emit: (event) => emitResumeTurn(event),
            }),
          onDelta: (delta) => {
            const piece = meshFollowUp.acceptDelta(delta);
            if (piece == null || !piece) return;
            live.assistantMsg.content += piece;
        // Non-streaming UI: buffer until done; do not emit token deltas.
          },
          ...attachTraceHooks(guards, (sample) => ctx.storage.recordContextUsage(bot.id, sample)),
          onMeshExchange: createMeshExchangeHandler({
            storage: ctx.storage,
            emit: (event) => emitResumeTurn(event),
          }),
          onToolApprovalRequest: createApprovalWaiter(ctx, {
            ownerId: bot.id,
            messageId: () => live.assistantId,
            settings,
            signal: controller.signal,
            computerId: disk.computerId,
            userText: disk.userText,
            runId: resumeRunId,
            onParked: (id) => parkedRequestIds.add(id),
          }),
          onToolResult: ({ requestId, toolName, approved, output }) => {
            if (!approved) {
              guards.budget.recordRejection(toolName, {}, output);
            }
            emitResumeTurn({
              type: 'tool_result',
              botId: bot.id,
              messageId: live.assistantId,
              requestId,
              toolName,
              approved,
              output,
              runId: resumeRunId,
            });
          },
          registerCheckpointFlush: (flush) => {
            setOwnerRunCheckpointFlush(bot.id, resumeRunId, flush);
          },
          onRunCheckpoint: ({ serializedRunState }) => {
            try {
              ctx.storage.saveRunCheckpoint(bot.id, {
                kind: 'bot',
                runId: resumeRunId,
                messageId: live.assistantId,
                serializedRunState,
                createdAt: new Date().toISOString(),
                computerId: disk.computerId,
                userText: disk.userText,
              });
            } catch (err) {
              console.error('[okbot] save run checkpoint failed', err);
            }
          },
        });

        // result.content prefers live stream (cleared at tools → formal only). Never shrink
        // an already-visible bubble if the agent returned a shorter finalOutput fallback.
        const interim = meshFollowUp.getCommitted();
        let finalized = (result.content || '').trim()
          ? result.content
          : live.assistantMsg.content;
        finalized = meshFollowUp.finalize(finalized || '');
        if (interim) {
          finalized = stripLeadingCommittedInterim(finalized, interim);
          live.assistantMsg.content = stripLeadingCommittedInterim(live.assistantMsg.content, interim);
        }
        if (
          finalized &&
          (!live.assistantMsg.content.trim() || finalized.length >= live.assistantMsg.content.length)
        ) {
          live.assistantMsg.content = finalized;
        }
        live.assistantMsg.content = persistAssistantContent(
          live.assistantMsg.content,
          modelConfig.showThinking,
          { ownerId: bot.id, storage: ctx.storage },
        );
        live.assistantMsg.content = await applyEmojiOnlyFinalGuard(
          ctx,
          bot.id,
          live.assistantMsg.content,
          { reactedEmojisThisTurn: live.reactedEmojisThisTurn },
        );
        dropLeftoverFinalAfterSendMessage(live, sentMessageThisTurn);
        const botTrace = sealMessageTrace(
          guards,
          resolveRunFinishStatus({ aborted: controller.signal.aborted }),
        );
        const doneMeta = await persistTurnUsageTrace({
          live,
          lastSealed: lastSealedAssistant,
          usage: result.usage,
          trace: botTrace,
          noteCard: controller.signal.aborted ? null : turnNoteCard,
          host: {
            ownerId: bot.id,
            runId: resumeRunId,
            storage: ctx.storage,
            emit: emitResumeTurn,
          },
        });
        if (result.usage && (result.usage.input || result.usage.output || result.usage.cache)) {
          try {
            ctx.storage.recordUsage(bot.id, result.usage, { modelId: modelConfig.model });
          } catch (err) {
            console.error('[okbot] record bot usage failed', err);
          }
        }
        emitResumeTurn({
          type: 'done',
          botId: bot.id,
          messageId: doneMeta.messageId,
          content: doneMeta.content,
          usage: result.usage,
          ...(botTrace ? { trace: botTrace } : {}),
          ...(doneMeta.noteCard ? { noteCard: doneMeta.noteCard } : {}),
          ...(controller.signal.aborted ? { aborted: true } : {}),
        });
        try {
          ctx.storage.clearPendingHitlRequest(bot.id, disk.requestId);
        } catch (err) {
          console.error('[okbot] clear pending hitl after resume failed', err);
        }
        try {
          ctx.storage.clearRunCheckpoint(bot.id);
        } catch (err) {
          console.error('[okbot] clear run checkpoint after resume failed', err);
        }
        return { ok: true, resumed: true };
      } catch (err) {
        // Stop / abort: settle quietly.
        if (
          (controller.signal.aborted || isAbortLikeError(err))
        ) {
          const abortTrace = sealMessageTrace(
            guards,
            resolveRunFinishStatus({
              aborted: true,
            }),
          );
          dropLeftoverFinalAfterSendMessage(live, sentMessageThisTurn);
          const doneMeta = await persistTurnUsageTrace({
            live,
            lastSealed: lastSealedAssistant,
            trace: abortTrace,
            aborted: true,
            host: {
              ownerId: bot.id,
              runId: resumeRunId,
              storage: ctx.storage,
              emit: emitResumeTurn,
            },
          });
          emitResumeTurn({
            type: 'done',
            botId: bot.id,
            messageId: doneMeta.messageId,
            content: doneMeta.content,
            ...(abortTrace ? { trace: abortTrace } : {}),
            aborted: true,
          });
          try {
            ctx.storage.clearPendingHitlRequest(bot.id, disk.requestId);
          } catch (err) {
            console.error('[okbot] clear pending hitl after abort failed', err);
          }
          try {
            ctx.storage.clearRunCheckpoint(bot.id);
          } catch (err) {
            console.error('[okbot] clear run checkpoint after abort failed', err);
          }
          return { ok: true, resumed: true, aborted: true };
        }
        const message = handleRunFailure({
          root: ctx.storage.dataRoot,
          ownerId: bot.id,
          messageId: live.assistantId,
          phase: 'resumeHitl',
          err,
          guards,
        });
        console.error('[okbot] resumeHitl failed', err);
        if (!live.assistantMsg.content) {
          live.assistantMsg.content = `错误：${message}`;
          const errTrace = guards.trace.getMessageTrace();
          if (errTrace) live.assistantMsg.trace = errTrace;
          await ctx.storage.upsertAssistantMessage(bot.id, live.assistantMsg, { allowRebind: false, runId: resumeRunId });
        }
        emitResumeTurn({
          type: 'error',
          botId: bot.id,
          messageId: live.assistantId,
          error: message,
        });
        return { ok: false, error: message };
      } finally {
        clearAssistantStatusPlaceholder(live, {
          ownerId: bot.id,
          runId: resumeRunId,
          emit: (event) => emitResumeTurn(event),
        });
        guards.dispose();
        unregisterOwnerRun(ctx.abortControllers, bot.id, resumeRunId, controller);
        // Align with squad resume / live turns: only this run's parked cards.
        releaseRunApprovals(ctx, bot.id, parkedRequestIds, '已结束');
        runSlot.release();
      }
}
