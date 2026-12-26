import {
  createId,
  effectiveModelKey,
  isTransientRunError,
  resolveModelConfig,
  type ChatMessage,
  type QuickChoice,
} from '@okbot/shared';
import {
  runAgentChat,
  resumeAgentChatFromCheckpoint,
  createOkbotFileSession,
  resolveSessionInputCallbackForTurn,
  createMeshFollowUpStripper,
  stripLeadingCommittedInterim,
  type RunAgentChatInput,
  type ResumeAgentChatFromCheckpointInput,
} from '@okbot/agent';
import { normalizeMessageAttachments } from '../../storage/sessionJsonl';
import {
  ensureSessionCompressed,
  mergeCompressForce,
  resolveModelChangeCompressForce,
  resolveTopicCompressForce,
} from '../../storage/sessionCompression';
import {
  extractMemoriesFromFoldedHistory,
  runThrottledPostTurnMaintenance,
} from '../../contextMaterials';
import { onboardingRunExtras, scheduleOnboardingEvolution } from './botOnboarding';
import {
  attachTraceHooks,
  createRunGuards,
  handleRunFailure,
  isAbortLikeError,
  resolveRunFinishStatus,
  sealMessageTrace,
} from '../runGuards';
import { isAutoContinueCancelled } from '../autoContinueGate';
import {
  acquireParallelGate,
  ownerHasRuns,
  registerOwnerRun,
  setOwnerRunCheckpointFlush,
  releaseOwnerBusyHold,
  unregisterOwnerRun,
  withOwnerMaintenanceLock,
} from '../ownerRuns';
import { createApprovalWaiter, releaseRunApprovals } from '../approvalWaiter';
import { mcpToolsForRun } from '../../mcpRuntime';
import { buildMeshPeerSpecs, computerRouteFor, createMeshExchangeHandler, skillLookupFor } from '../chatTurnHelpers';
import { historySearchForOwner } from '../historySearchTool';
import { scheduleManageForOwner } from '../scheduleTool';
import { memoryManageForBot } from '../memoryTool';
import { taskProgressManageForOwner } from '../taskProgressTool';
import { noteManageForOwner } from '../noteTool';
import { libraryWriteGateForOwner } from '../sameTopicArtifactGate';
import {
  buildInterruptedRunResumeContext,
  formatRunCheckpointToolDigest,
  shouldResumeSerializedRunState,
  type InterruptedRunReason,
} from './softSteerResumeContext';
import {
  clearSoftSteerCheckpointHandoff,
  hasSoftSteerCheckpointHandoff,
  shouldKeepRunCheckpointOnTurnEnd,
} from '../softSteerGate';
import { applyAssistantSendMessage, applyEmojiOnlyFinalGuard } from '../messageReaction';
import {
  clearAssistantStatusPlaceholder,
  clearLiveAssistantForTools,
  commitLiveAssistantBubble,
  createTurnEmitter,
  dropLeftoverFinalAfterSendMessage,
  emitAssistantMessageBubble,
  emitAssistantStatusPlaceholder,
  emitImmediateAssistantStatusPlaceholder,
  compressingAssistantStatusText,
  persistTurnUsageTrace,
  shouldClearAssistantStatusOnTurnEnd,
  persistAssistantContent,
  resolveQuoteFields,
  isQuietChatOrigin,
  shouldScheduleOnboardingEvolution,
  mayConsumeKeptRunCheckpoint,
  type ChatStartPayload,
  type ChatStartResult,
  type LiveAssistantState,
  type TurnContext,
} from './turnContext';

/** Optional test seams so tests can observe emit order vs compress / model. */
export type StartBotTurnDeps = {
  resolveTopicCompressForce?: typeof resolveTopicCompressForce;
  ensureSessionCompressed?: typeof ensureSessionCompressed;
  runAgentChat?: typeof runAgentChat;
  resumeAgentChatFromCheckpoint?: typeof resumeAgentChatFromCheckpoint;
};

/** 1:1 bot turn (behavior-preserving extract from registerChat). */
export async function startBotTurn(
  ctx: TurnContext,
  payload: ChatStartPayload,
  text: string,
  deps: StartBotTurnDeps = {},
): Promise<ChatStartResult> {
      const bots = ctx.storage.listBots();
      const bot = bots.find((b) => b.id === payload.botId);
      if (!bot) throw new Error('助手不存在');

      const quote = resolveQuoteFields(ctx.storage, bot.id, payload.quoteMessageId, text);
      const attachments = normalizeMessageAttachments(payload.attachments, bot.id, {
        dataRoot: ctx.storage.dataRoot,
      });
      // Quiet origins share the hidden-user-row marker; only true auto_continue
      // participates in the AC cancel/re-check chain below.
      const isQuiet = isQuietChatOrigin(payload.origin);
      const isAutoContinueOrigin = payload.origin === 'auto_continue';
      const userMsg: ChatMessage = {
        id: createId('msg'),
        role: 'user',
        content: text,
        createdAt: new Date().toISOString(),
        ...quote.userMsgExtra,
        ...(attachments ? { attachments } : {}),
        ...(isQuiet ? { autoContinue: true } : {}),
      };
      // Persist immediately so parallel turns and the UI see the new task.
      // Quiet rows stay in the model session but are hidden from the UI.
      ctx.storage.appendMessage(bot.id, userMsg);
      ctx.storage.touchBot(bot.id);

      const parallelGate = await acquireParallelGate(bot.id);
      try {
        if (!parallelGate.proceed) {
          // Soft-steer may have left a busy hold; no registerOwnerRun will clear it.
          releaseOwnerBusyHold(bot.id);
          // Still notify UI of the persisted user bubble (no run to bind).
          // Quiet origins stay quiet (no visible user bubble).
          if (!isQuiet) {
            ctx.sendRuntimeEvent({ type: 'user_message', botId: bot.id, message: userMsg });
          }
          return { userMessage: userMsg, superseded: true };
        }

        // Auto-continue only: re-check after the gate wait. Composer soft-steer may
        // have cancelled the chain or registered a user turn while we awaited a slot.
        // Schedule / onboarding / reaction must not be dropped by AC cancel.
        if (
          isAutoContinueOrigin &&
          (isAutoContinueCancelled(bot.id) || ownerHasRuns(ctx.abortControllers, bot.id))
        ) {
          releaseOwnerBusyHold(bot.id);
          return { userMessage: userMsg, superseded: true };
        }

      const live: LiveAssistantState = {
        assistantId: createId('msg'),
        assistantMsg: {
          id: '',
          role: 'assistant',
          content: '',
          createdAt: new Date().toISOString(),
        },
      };
      live.assistantMsg.id = live.assistantId;
      /** After ask_assistant / send_message: strip repeated interim from follow-up. */
      const meshFollowUp = createMeshFollowUpStripper();
      // Do not persist empty assistant placeholder — Runner/Session writes the
      // real assistant (+ tool) items; UI streams against this ephemeral id.

      /** Approvals parked by this run; only these are released at the end. */
      const parkedRequestIds = new Set<string>();
      let keepForTransientFailure = false;
      const controller = new AbortController();
      registerOwnerRun(ctx.abortControllers, bot.id, parallelGate.runId, controller);
      const turnRunId = parallelGate.runId;
      const clientTurnId = (payload.clientTurnId || '').trim() || undefined;
      const emitTurnRaw = createTurnEmitter(ctx, turnRunId);
      /** Last reply bubble sealed this turn (quick-choice fallback target). */
      let lastSealedAssistant: ChatMessage | null = null;
      let sentMessageThisTurn = false;
      const emitTurn: typeof emitTurnRaw = (event) => {
        if (
          event.type === 'assistant_message' &&
          event.botId === bot.id &&
          event.message.role === 'assistant' &&
          !event.message.meshExchange
        ) {
          lastSealedAssistant = event.message;
        }
        emitTurnRaw(event);
      };
      /** Quick-choice card the model asked for this turn (`ask_choice`). */
      let turnChoice: QuickChoice | null = null;
      let turnNoteCard: import('@okbot/shared').NoteCardMeta | null = null;
      const onboarding = onboardingRunExtras(ctx.storage, bot, (choice) => {
        turnChoice = choice;
      });
      // turn_started first so SSE/gateway can bind runId (+ clientTurnId) before deltas.
      emitTurn({
        type: 'turn_started',
        botId: bot.id,
        runId: turnRunId,
        userMessageId: userMsg.id,
        assistantMessageId: live.assistantId,
        ...(clientTurnId ? { clientTurnId } : {}),
      });
      // Quiet origins: no visible user bubble (row still in session for the model).
      if (!isQuiet) {
        emitTurn({ type: 'user_message', botId: bot.id, message: userMsg });
      }

      const settings = ctx.storage.getSettings();
      const sendMessageEnabled = settings.tools?.send_message?.enabled !== false;
      const setStatusEnabled = settings.tools?.set_status?.enabled !== false;
      const uiLanguage = (ctx.getUiSettings?.() ?? settings).language;
      // Show the next-reply placeholder immediately (same surface as set_status).
      // Topic detect + compress still run next, before the model turn.
      emitImmediateAssistantStatusPlaceholder(live, {
        ownerId: bot.id,
        runId: turnRunId,
        emit: emitTurn,
      }, {
        setStatusEnabled,
        quiet: isQuiet,
        language: uiLanguage,
      });
      const resolveTopic = deps.resolveTopicCompressForce ?? resolveTopicCompressForce;
      const ensureCompressed = deps.ensureSessionCompressed ?? ensureSessionCompressed;
      const runChat = deps.runAgentChat ?? runAgentChat;
      const resumeChat = deps.resumeAgentChatFromCheckpoint ?? resumeAgentChatFromCheckpoint;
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
          query: text,
          recordHits: true,
          recordedGlobalHitIds: turnGlobalHitIds,
        });

        // All prior turns (exclude the empty streaming assistant placeholder).
        const allMessages = ctx.storage
          .getMessages(bot.id)
          .filter((m) => m.id !== live.assistantId)
          .filter((m) => m.role === 'user' || m.role === 'assistant')
          .filter((m) => !m.meshExchange && !m.meshInterim)
          .filter((m) => (m.id === userMsg.id ? true : Boolean(m.content?.trim())));

        const prior = allMessages.filter((m) => m.id !== userMsg.id);
        const staticText = [soulMd, skillsText, memoriesText, bot.name, bot.description, text]
          .filter(Boolean)
          .join('\n');
        const existingSummary = ctx.storage.readSessionSummary(bot.id);
        const nextModelKey = effectiveModelKey(modelConfig);
        const modelForce = resolveModelChangeCompressForce({
          lastEffectiveModel: ctx.storage.readLastEffectiveModel(bot.id),
          nextEffectiveModel: nextModelKey,
        });
        const topicForce = await resolveTopic({
          model: modelConfig,
          contextCompression: settings.contextCompression,
          prior,
          sessionSummary: existingSummary?.summary,
          coveredThroughId: existingSummary?.coveredThroughId,
          newUserText: text,
          signal: controller.signal,
          ownerId: bot.id,
        });
        const compressForce = mergeCompressForce(topicForce, modelForce);
        const statusHost = { ownerId: bot.id, runId: turnRunId, emit: emitTurn };
        const hostStatusEnabled = setStatusEnabled && !isQuiet;
        let showedCompressingStatus = false;
        guards.trace.beginSystem('compress');
        let sessionSummary: string;
        let summaryState: Awaited<ReturnType<typeof ensureSessionCompressed>>['summaryState'];
        let omitRecordIds: Awaited<ReturnType<typeof ensureSessionCompressed>>['omitRecordIds'];
        try {
          const compressed = await withOwnerMaintenanceLock(bot.id, () => ensureCompressed({
            storage: ctx.storage,
            ownerId: bot.id,
            model: modelConfig,
            contextCompression: settings.contextCompression,
            staticText,
            prior,
            sessionRows: ctx.storage.listSessionBudgetRows(bot.id),
            signal: controller.signal,
            force: compressForce,
            enforceBudget: true,
            // Compression (newTopic / forced / ratio) runs synchronously before the model.
            // Surface it on the same placeholder as set_status so the user sees why it waits.
            onCompressStart: () => {
              if (!hostStatusEnabled || controller.signal.aborted) return;
              showedCompressingStatus = true;
              emitAssistantStatusPlaceholder(live, compressingAssistantStatusText(uiLanguage), statusHost);
            },
            onHistoryFolded: async ({ deltaMessages }) => {
              await extractMemoriesFromFoldedHistory({
                storage: ctx.storage,
                botId: bot.id,
                botName: bot.name,
                model: modelConfig,
                deltaMessages,
                signal: controller.signal,
              });
            },
          }));
          sessionSummary = compressed.sessionSummary;
          summaryState = compressed.summaryState;
          omitRecordIds = compressed.omitRecordIds;
          // Seed / advance lastEffectiveModel only after a successful compress phase
          // so a failed forced pass can retry on the next turn.
          try {
            ctx.storage.writeLastEffectiveModel(bot.id, nextModelKey);
          } catch (err) {
            console.error('[okbot] write lastEffectiveModel failed', err);
          }
          guards.trace.endSystem('compress', { status: 'ok' });
        } catch (compressErr) {
          guards.trace.endSystem('compress', {
            status: 'error',
            error: compressErr instanceof Error ? compressErr.message : String(compressErr),
          });
          throw compressErr;
        }
        // Compression finished: put the generic "working" placeholder back so
        // "compressing" never lingers while the model runs. On failure / abort the
        // turn-end finally clears the placeholder instead.
        if (showedCompressingStatus && hostStatusEnabled && !controller.signal.aborted) {
          emitImmediateAssistantStatusPlaceholder(live, statusHost, {
            setStatusEnabled,
            quiet: isQuiet,
            language: uiLanguage,
          });
        }

        // Model session view = yet-uncompressed tail after coveredThroughId (full jsonl unchanged).
        const fileSession = createOkbotFileSession(
          ctx.storage.createSessionStore(bot.id, {
            afterMessageId: summaryState?.coveredThroughId ?? null,
            omitRecordIds,
            runId: parallelGate.runId,
          }),
        );

        const sessionInputCallback = await resolveSessionInputCallbackForTurn({
          modelText: quote.modelText,
          quoteSessionInputCallback: quote.sessionInputCallback,
          attachments,
          security: settings.security,
        });
        const hasVisionInput = (attachments ?? []).some((a) => a.kind === 'image');

        const meshPeers = buildMeshPeerSpecs(ctx.storage, bot.id, {
          recordedGlobalHitIds: turnGlobalHitIds,
        });
        const resourcesDir = ctx.storage.ownerResourcesDir(bot.id);
        // Soft-steer handoff OR leftover after manual Stop: read+consume the
        // kept mid-run checkpoint so this turn can resume RunState / inject digest.
        // Soft-steered or composer (unset) consume-once; reaction/schedule/api leave
        // a Stop leftover for a real composer「继续」.
        let steeredCheckpoint: ReturnType<typeof ctx.storage.loadRunCheckpoint> = null;
        let resumeReason: InterruptedRunReason | undefined = payload.softSteered
          ? 'soft_steer'
          : undefined;
        const mayConsumeKeptCheckpoint = mayConsumeKeptRunCheckpoint(
          payload.origin,
          payload.softSteered,
        );
        if (mayConsumeKeptCheckpoint) {
          try {
            const loaded = ctx.storage.loadRunCheckpoint(bot.id);
            if (loaded?.serializedRunState) {
              // Consume-once before resume so a second start cannot double-apply.
              ctx.storage.clearRunCheckpoint(bot.id);
              steeredCheckpoint = loaded;
              if (!resumeReason) resumeReason = 'manual_stop';
            }
          } catch (err) {
            console.error('[okbot] load kept run checkpoint failed', err);
            steeredCheckpoint = null;
          }
          if (payload.softSteered) {
            clearSoftSteerCheckpointHandoff(bot.id);
          }
        }
        const steeredToolDigest = steeredCheckpoint
          ? formatRunCheckpointToolDigest(steeredCheckpoint.serializedRunState)
          : '';
        const resumeContextText = resumeReason
          ? buildInterruptedRunResumeContext(ctx.storage, bot.id, resumeReason, {
              interruptUserText: text,
              runCheckpoint: steeredCheckpoint
                ? {
                    runId: steeredCheckpoint.runId,
                    createdAt: steeredCheckpoint.createdAt,
                    toolDigest: steeredToolDigest,
                    resumedFromRunState: shouldResumeSerializedRunState({
                      softSteered: payload.softSteered,
                      hasSerializedRunState: true,
                    }),
                  }
                : null,
            })
          : undefined;
        const assertLibraryWriteAllowed = libraryWriteGateForOwner(
          ctx.storage,
          bot.id,
          resourcesDir,
        );

        type SoftSteerSharedAgentInput = Omit<
          RunAgentChatInput,
          'history' | 'sessionInputCallback' | 'hasVisionInput' | 'userText'
        >;
        const agentTurnInput: SoftSteerSharedAgentInput = {

          botName: bot.name,
          botDescription: bot.description,
          soulMd,
          skillsText,
          skillLookup,
          historySearch: historySearchForOwner(ctx.storage, bot.id),
          scheduleManage: scheduleManageForOwner(ctx.storage, bot.id),
          memoryManage: memoryManageForBot(ctx.storage, bot.id),
          taskProgressManage: async (input) => {
            const result = await taskProgressManageForOwner(ctx.storage, bot.id)(input);
            try {
              ctx.sendRuntimeEvent({
                type: 'tasks_changed',
                botId: bot.id,
                tasks: ctx.storage.loadOpenTasks(bot.id),
              });
            } catch (err) {
              console.error('[okbot] tasks_changed emit failed', err);
            }
            return result;
          },
          noteManage: noteManageForOwner(ctx.storage, bot.id, (card) => {
            turnNoteCard = card;
          }),
          web: settings.web,
          memoriesText,
          sessionSummary: sessionSummary || undefined,
          taskProgressText: ctx.storage.formatTaskProgressForPrompt(bot.id) || undefined,
          ...(resumeContextText ? { resumeContextText } : {}),
          assistantRoleTemplate: settings.instructions?.assistantRoleTemplate,
          isDefaultAssistant: settings.defaultAssistantId === bot.id,
          focusMode: bot.focusMode === true,
          model: modelConfig,
          tools: settings.tools,
          security: settings.security,
          toolRunBudget: guards.budget,
          // Build after runAgentChat wires onBeforeToolExecute so ask_choice /
          // save_assistant_profile / MCP seal live + reset the stream accumulator
          // (otherwise mid-turn narration concatenates into one escalating bubble).
          buildExtraTools: async ({ onBeforeToolExecute, toolRunBudget }) => {
            const boundary = { onBeforeToolExecute, toolRunBudget };
            const onboard = onboardingRunExtras(ctx.storage, bot, (choice) => {
              turnChoice = choice;
            }, boundary);
            return [
              ...(await mcpToolsForRun(settings, toolRunBudget, onBeforeToolExecute)),
              ...onboard.tools,
            ];
          },
          ...(onboarding.onboardingGuide ? { onboardingGuide: onboarding.onboardingGuide } : {}),
          session: fileSession,
          ownerId: bot.id,
          resourcesDir,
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
          assertLibraryWriteAllowed,
          computerRoute: computerRouteFor(settings, text, payload.computerId),
          meshPeers,
          meshSettings: settings.mesh,
          meshDepth: 0,
          meshStack: [bot.id],
          signal: controller.signal,
          transientRetries: settings.watchdog?.transientRetries,
          onClearLiveText: async () => {
            await clearLiveAssistantForTools(live, {
              ownerId: bot.id,
              runId: parallelGate.runId,
              showThinking: modelConfig.showThinking,
              storage: ctx.storage,
              emit: emitTurn,
              noteCommitted: (t) => meshFollowUp.noteCommitted(t),
            }, { persistVisible: !sendMessageEnabled });
          },
          onCommitLiveAssistant: async () => {
            await commitLiveAssistantBubble(live, {
              ownerId: bot.id,
              runId: parallelGate.runId,
              showThinking: modelConfig.showThinking,
              storage: ctx.storage,
              emit: emitTurn,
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
                  runId: parallelGate.runId,
                  showThinking: modelConfig.showThinking,
                  storage: ctx.storage,
                  emit: emitTurn,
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
              runId: turnRunId,
              emit: emitTurn,
            }),
          onDelta: (delta) => {
            const piece = meshFollowUp.acceptDelta(delta);
            if (piece == null) return; // still matching repeated interim prefix
            if (!piece) return;
            live.assistantMsg.content += piece;
            // Non-streaming UI: buffer until done / send_message; do not emit token deltas.
          },
          ...attachTraceHooks(guards, (sample) => ctx.storage.recordContextUsage(bot.id, sample)),
          onMeshExchange: createMeshExchangeHandler({
            storage: ctx.storage,
            emit: emitTurn,
          }),
          onToolApprovalRequest: createApprovalWaiter(ctx, {
            ownerId: bot.id,
            messageId: () => live.assistantId,
            settings,
            signal: controller.signal,
            computerId: payload.computerId,
            userText: text,
            runId: turnRunId,
            emit: emitTurn,
            onParked: (id) => parkedRequestIds.add(id),
          }),
          onToolResult: ({ requestId, toolName, approved, output }) => {
            if (!approved) {
              guards.budget.recordRejection(toolName, {}, output);
            }
            emitTurn({
              type: 'tool_result',
              botId: bot.id,
              messageId: live.assistantId,
              requestId,
              toolName,
              approved,
              output,
            });
          },
          registerCheckpointFlush: (flush) => {
            setOwnerRunCheckpointFlush(bot.id, turnRunId, flush);
          },
          onRunCheckpoint: ({ serializedRunState }) => {
            try {
              ctx.storage.saveRunCheckpoint(bot.id, {
                kind: 'bot',
                runId: turnRunId,
                messageId: live.assistantId,
                serializedRunState,
                createdAt: new Date().toISOString(),
                computerId: payload.computerId,
                userText: text,
              });
            } catch (err) {
              console.error('[okbot] save run checkpoint failed', err);
            }
          },
        };

        // Soft-steer keeps the checkpoint for digest/resume context, but must
        // start a fresh model turn with the new user message as current input.
        // Resuming mid-run RunState continues the interrupted plan first, so
        // the insert appears queued behind the previous question.
        const result = shouldResumeSerializedRunState({
          softSteered: payload.softSteered,
          hasSerializedRunState: Boolean(steeredCheckpoint),
        })
          ? await resumeChat({
              ...agentTurnInput,
              serializedRunState: steeredCheckpoint!.serializedRunState,
            } satisfies ResumeAgentChatFromCheckpointInput)
          : await runChat({
              ...agentTurnInput,
              history: [], // model history via session
              sessionInputCallback,
              hasVisionInput,
              userText: text,
            } satisfies RunAgentChatInput);
        // result.content prefers live stream (cleared at tools → formal only). Never shrink
        // an already-visible bubble if the agent returned a shorter finalOutput fallback.
        // Mesh: strip sealed interim A if the model repeated it into follow-up B.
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
          {
            reactedEmojisThisTurn: live.reactedEmojisThisTurn,
            targetUserMessageId: userMsg.id,
          },
        );
        dropLeftoverFinalAfterSendMessage(live, sentMessageThisTurn);
        // Quick-choice + note preview cards travel with usage/trace onto the
        // live final, or the last sealed send_message bubble when that final
        // is empty. Do not upsert an empty leftover row.
        const botTrace = sealMessageTrace(
          guards,
          resolveRunFinishStatus({ aborted: controller.signal.aborted }),
        );
        const doneMeta = await persistTurnUsageTrace({
          live,
          lastSealed: lastSealedAssistant,
          usage: result.usage,
          trace: botTrace,
          choice: controller.signal.aborted ? null : (turnChoice as QuickChoice | null),
          noteCard: controller.signal.aborted ? null : turnNoteCard,
          host: {
            ownerId: bot.id,
            runId: parallelGate.runId,
            storage: ctx.storage,
            emit: emitTurn,
          },
        });
        if (result.usage && (result.usage.input || result.usage.output || result.usage.cache)) {
          try {
            ctx.storage.recordUsage(bot.id, result.usage, { modelId: modelConfig.model });
            if (payload.apiTokenId) {
              try {
                ctx.storage.recordApiTokenUsage(payload.apiTokenId, bot.id, {
                  messages: 1,
                  tokens: result.usage,
                });
              } catch (err) {
                console.error('[okbot] record api-token usage failed', err);
              }
            }
          } catch (err) {
            console.error('[okbot] record bot usage failed', err);
          }
        }
        emitTurn({
          type: 'done',
          botId: bot.id,
          messageId: doneMeta.messageId,
          content: doneMeta.content,
          usage: result.usage,
          ...(botTrace ? { trace: botTrace } : {}),
          ...(doneMeta.choice ? { choice: doneMeta.choice } : {}),
          ...(doneMeta.noteCard ? { noteCard: doneMeta.noteCard } : {}),
          ...(controller.signal.aborted ? { aborted: true } : {}),
        });
        // New-assistant onboarding: every answered step evolves SOUL.md + description
        // in the background (never blocks this reply or the next turn); onboarding
        // completes after the model says done and that final evolution ran.
        const onboardingOpen =
          ctx.storage.listBots().find((b) => b.id === bot.id)?.onboardingComplete === false;
        if (onboardingOpen) {
          // Quiet origins must not evolve SOUL from host seed text (UI-hide
          // split in 3ddeb4dc accidentally narrowed this to auto_continue only).
          if (shouldScheduleOnboardingEvolution(payload.origin) && !controller.signal.aborted) {
            void scheduleOnboardingEvolution(ctx.storage, bot.id, text, emitTurn);
          }
        } else {
          // Silent SOUL.md / skills / memory maintenance (throttled) — next turn reloads from disk.
          try {
            if (!controller.signal.aborted) {
              const ran = await withOwnerMaintenanceLock(bot.id, () =>
                runThrottledPostTurnMaintenance({
                  storage: ctx.storage,
                  botId: bot.id,
                  botName: bot.name,
                  model: modelConfig,
                  soulMd,
                  userText: text,
                  signal: controller.signal,
                }),
              );
              if (ran) {
                emitTurn({ type: 'evolution_complete', botId: bot.id });
              }
            }
          } catch (err) {
            console.error('[okbot] SOUL.md/skills/memory refresh failed', err);
          }
        }
        return { userMessage: userMsg, assistantMessage: live.assistantMsg };
      } catch (err) {
        // Stop (or peer-unrelated abort): settle quietly.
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
              runId: parallelGate.runId,
              storage: ctx.storage,
              emit: emitTurn,
            },
          });
          emitTurn({
            type: 'done',
            botId: bot.id,
            messageId: doneMeta.messageId,
            content: doneMeta.content,
            ...(abortTrace ? { trace: abortTrace } : {}),
            aborted: true,
          });
          return { userMessage: userMsg, assistantMessage: live.assistantMsg, aborted: true };
        }
        if (isTransientRunError(err)) {
          keepForTransientFailure = true;
        }
        const message = handleRunFailure({
          root: ctx.storage.dataRoot,
          ownerId: bot.id,
          messageId: live.assistantId,
          phase: 'chatStart',
          err,
          guards,
        });
        console.error('[okbot] chatStart failed', err);
        if (!live.assistantMsg.content) {
          live.assistantMsg.content = `错误：${message}`;
          const errTrace = guards.trace.getMessageTrace();
          if (errTrace) live.assistantMsg.trace = errTrace;
          await ctx.storage.upsertAssistantMessage(bot.id, live.assistantMsg, { allowRebind: false, runId: parallelGate.runId });
        }
        emitTurn({
          type: 'error',
          botId: bot.id,
          messageId: live.assistantId,
          error: message,
        });
        throw err;
      } finally {
        if (
          shouldClearAssistantStatusOnTurnEnd({
            aborted: controller.signal.aborted,
            softSteerHandoff: hasSoftSteerCheckpointHandoff(bot.id),
          })
        ) {
          clearAssistantStatusPlaceholder(live, {
            ownerId: bot.id,
            runId: turnRunId,
            emit: emitTurn,
          });
        }
        guards.dispose();
        unregisterOwnerRun(ctx.abortControllers, bot.id, parallelGate.runId, controller);
        releaseRunApprovals(ctx, bot.id, parkedRequestIds, '已结束');
        // Clear mid-run checkpoint on successful finish / softSteered fail-before-consume.
        // Soft-steer abort, manual Stop, and exhausted transient failures keep it.
        // A softSteered replacement that fails before consume must abandon handoff
        // so later successful finishes do not keep a sticky ckpt.
        // Quiet reaction (etc.) successful finish must not wipe an unconsumed Stop leftover
        // (foreign runId still on disk) — composer「继续」still needs it.
        // Crash (no finally) also leaves it for cold resume / Watchdog.
        try {
          const aborted = controller.signal.aborted;
          let existingCheckpointRunId: string | null | undefined;
          try {
            existingCheckpointRunId = ctx.storage.loadRunCheckpoint(bot.id)?.runId ?? null;
          } catch {
            existingCheckpointRunId = undefined;
          }
          if (
            shouldKeepRunCheckpointOnTurnEnd({
              ownerId: bot.id,
              softSteered: payload.softSteered,
              aborted,
              transientFailure: keepForTransientFailure,
              currentRunId: turnRunId,
              existingCheckpointRunId,
            })
          ) {
            // keep run-checkpoint.json for soft-steer handoff or post-Stop continue
          } else {
            if (payload.softSteered) {
              clearSoftSteerCheckpointHandoff(bot.id);
            }
            ctx.storage.clearRunCheckpoint(bot.id);
          }
        } catch (err) {
          console.error('[okbot] clear run checkpoint failed', err);
        }
      }
      } finally {
        parallelGate.release();
      }
}
