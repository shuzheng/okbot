import { observeContextProvider } from './contextUsageModel.js';
import { buildModelSessionId, createAgentsOpenAIProvider } from './createAgentsOpenAIProvider.js';
import { Agent, RunState, Runner, tool, type Session, type SessionInputCallback, type Tool } from '@openai/agents';
import { addTokenUsage, emptyTokenUsage, type TokenUsage } from '@okbot/shared';
import { z } from 'zod';
import type {
  ChatMessage,
  ResolvedModelConfig,
  SecuritySettings,
  SquadSettings,
  ToolPreferences,
  WebSettings,
} from '@okbot/shared';
import {
  DEFAULT_RUNNER_MAX_TURNS,
  DEFAULT_SECURITY,
  DEFAULT_SQUAD_SETTINGS,
  DEFAULT_TOOL_PREFERENCES,
} from '@okbot/shared';
import { normalizeMarkdownHeadings } from './promptContext.js';
import {
  buildEphemeralTurnContextText,
  formatHistoryBlock,
  listEnabledToolIds,
  REPLY_STYLE_INSTRUCTION,
  USER_FACING_PRODUCT_LANGUAGE_RULE,
  TASK_PROGRESS_INSTRUCTION,
  MID_RUN_USER_INPUT_INSTRUCTION,
} from './instructions.js';
import {
  applyResumeDecision,
  buildRunOpts,
  consumeAgentTextStream,
  createRunCheckpointBox,
  noteRunCheckpointState,
  runHitlStreamLoop,
  runModelSegment,
  wireRunCheckpointFlush,
  type AgentRunStreamResult,
  type RunCheckpointBox,
  type StreamResetHandle,
} from './hitl.js';
import { buildTools, resolveImageCapability, type SkillLookup } from './tools.js';
import { agentGuardrailsFromSecurity } from './guardrails.js';
import type { ExecutionBackend } from './executionBackend.js';
import { shellFsRoutingSection, type ComputerRoute } from './computerSelection.js';
import { wrapToolExecute, type ToolRunBudget } from './toolRunBudget.js';
import { assertModel } from './model.js';
import type { HitlLoopHooks, RunChatResult, ToolApprovalDecision } from './types.js';

/**
 * Member ask_* / member HITL must not share the host checkpoint callbacks.
 * Those persist RunState as kind: 'squad' and are only valid for the captain.
 * Member approvals already resume via pending-hitl + squadMember.
 */
export function omitHostSquadCheckpoint<T extends HitlLoopHooks>(
  hooks: T,
): Omit<T, 'onRunCheckpoint' | 'registerCheckpointFlush'> {
  const { onRunCheckpoint: _dropCheckpoint, registerCheckpointFlush: _dropFlush, ...rest } = hooks;
  return rest;
}

export interface SquadMemberAgentSpec {
  botId: string;
  name: string;
  description: string;
  soulMd?: string;
  /** Catalog-only skills for this member's nested run. */
  skillsText?: string;
  /** Resolve full skill body for this member's `read_skill` tool. */
  skillLookup?: SkillLookup;
  /** Static fallback; prefer resolveMemoriesText when the member is asked. */
  memoriesText?: string;
  /**
   * Lazy memories when this member enters a model call (ask_* / resume).
   * Host closes over this turn's user text as query and turn-dedupes global hits.
   */
  resolveMemoriesText?: () => string;
}

export interface RunSquadChatInput extends HitlLoopHooks {
  squadName: string;
  squadDescription: string;
  /** Global settings.squad (persona / playbook / maxTurns). */
  squadSettings?: SquadSettings;
  /** All member seats; built-in captain is not among them. */
  members: SquadMemberAgentSpec[];
  sessionSummary?: string;
  /** Search this squad session only for `search_history`. */
  historySearch?: import('./tools.js').HistorySearch;
  /** Manage timed wakeups for this squad (`manage_schedule`). */
  scheduleManage?: import('./tools.js').ScheduleManage;
  /** Durable long-task checklist (`manage_task_progress`). */
  noteManage?: import('./tools.js').NoteManage;
  taskProgressManage?: import('./tools.js').TaskProgressManage;
  /** Pin/forget/promote memories (`manage_memory`). Squads: host binds global-only. */
  memoryManage?: import('./tools.js').MemoryManage;
  /** Formatted durable task checklist for captain system prompt. */
  taskProgressText?: string;
  /** Built-in web_fetch / web_search (`settings.web`). */
  web?: WebSettings;
  model: ResolvedModelConfig;
  tools?: ToolPreferences;
  security?: SecuritySettings;
  /** Shared budget for captain tools + nested member tool executes. */
  toolRunBudget?: ToolRunBudget;
  session?: Session;
  sessionInputCallback?: SessionInputCallback;
  /** Current user turn includes vision image attachments. */
  hasVisionInput?: boolean;
  /** Squad id — generated images land in `~/.okbot/<ownerId>/resources/`. */
  ownerId: string;
  /** Absolute `~/.okbot/<ownerId>/resources` directory. */
  resourcesDir: string;
  onGeneratedImageSaved?: (info: {
    filePath: string;
    assetRel: string;
    title?: string;
  }) => void;
  /**
   * Host same-topic gate for write_file under resources/.
   * Return a tool error string to reject create; null/undefined to allow.
   */
  assertLibraryWriteAllowed?: (input: { filePath: string }) => string | null | undefined;
  /** Shell/fs backend for this run. Ignored when computerRoute is set. */
  executionBackend?: ExecutionBackend;
  /** Per-call computer selection for captain and member shell/fs tools. */
  computerRoute?: ComputerRoute;
  /** Extra captain tools (for example MCP tools). Members do not get them. */
  extraTools?: readonly Tool[];
  /**
   * Build extra captain tools AFTER stream/seal hooks exist so MCP
   * can share onBeforeToolExecute (seal live + reset stream accumulator).
   * Prefer this over a bare extraTools list when the tool must clear mid-turn narration.
   */
  buildExtraTools?: (hooks: {
    onBeforeToolExecute: () => void | Promise<void>;
    toolRunBudget?: ToolRunBudget;
  }) => readonly Tool[] | Promise<readonly Tool[]>;
  /**
   * Seal live narration at auto-allow / post-HITL tool boundaries.
   * Wired by runSquadChat / resume entrypoints; hosts prefer buildExtraTools.
   */
  onBeforeToolExecute?: () => void | Promise<void>;
  history?: ChatMessage[];
  userText: string;
}

function sanitizeToolName(raw: string): string {
  const s = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return s || 'member';
}

/** Unique ask_* tool names parallel to members (ask_base, ask_base_2, …). */
export function allocateAskToolNames(members: { name: string; botId: string }[]): string[] {
  const usedNames = new Set<string>();
  return members.map((member) => {
    const base = sanitizeToolName(member.name || member.botId);
    let toolName = `ask_${base}`;
    let n = 2;
    while (usedNames.has(toolName)) {
      toolName = `ask_${base}_${n}`;
      n += 1;
    }
    usedNames.add(toolName);
    return toolName;
  });
}


/**
 * Sync read-modify-write for shared member usage under concurrent ask_* executes.
 * Must stay synchronous (no await between reads/writes); Node's single-threaded event
 * loop then makes overlapping tool completes safe without an async mutex.
 */
export function recordMemberTokenUsage(
  state: { acc: TokenUsage; byBot: Record<string, TokenUsage> },
  botId: string,
  usage: TokenUsage,
): void {
  state.acc = addTokenUsage(state.acc, usage);
  state.byBot[botId] = addTokenUsage(state.byBot[botId] ?? emptyTokenUsage(), usage);
}

function buildMemberSquadInstructions(
  squadName: string,
  member: SquadMemberAgentSpec,
  prefs: ToolPreferences,
  computerRouting?: string,
  imageCapable?: boolean,
): string {
  const memberLine = `你是《${squadName}》小队的成员。请完成队长交给你的子任务，直接给出结果，不要扮演队长或调用其他队员。`;
  // Prefix-stable order: role/SOUL/style/tools/skills first; memories last (most variable).
  return normalizeMarkdownHeadings(
    [
      `你是「${member.name || 'OkBot'}」，小队成员助手。`,
      memberLine,
      member.description?.trim() ? `对外简介：${member.description.trim()}` : '',
      member.soulMd?.trim()
        ? `以下是本助手的 SOUL.md（系统提示，须遵守）：\n\n${member.soulMd.trim()}`
        : '',
      REPLY_STYLE_INSTRUCTION,
      USER_FACING_PRODUCT_LANGUAGE_RULE,
      TASK_PROGRESS_INSTRUCTION,
      '只处理队长通过工具传入的任务。完成后把结论返回给队长。',
      computerRouting?.trim() || '',
      (() => {
        const enabled = listEnabledToolIds(prefs, { imageCapable: imageCapable === true });
        return enabled.length
          ? `你当前可用的本机工具：${enabled.join('、')}。`
          : '当前没有启用任何本机工具，请直接回答。';
      })(),
      member.skillsText?.trim()
        ? `## Skills（目录；须先加载再遵循）\n\n下方为技能目录。匹配时须先调用 read_skill（传入 slug）加载完整正文再执行；有匹配技能时不要另起炉灶。\n\n${member.skillsText.trim()}`
        : '',
      member.memoriesText?.trim()
        ? `## 记忆（须遵守；过期项已过滤）\n\n${member.memoriesText.trim()}`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
  );
}

export function buildCaptainSquadInstructions(input: {
  squadName: string;
  squadDescription: string;
  persona: string;
  playbook: string;
  members: SquadMemberAgentSpec[];
  /** Parallel to members — real ask_* names including _2 suffixes. */
  askToolNames: string[];
  prefs: ToolPreferences;
  sessionSummary?: string;
  history: ChatMessage[];
  hasVisionInput?: boolean;
  computerRouting?: string;
  /** Must match buildTools generate_image gate for this provider. */
  imageCapable?: boolean;
  taskProgressText?: string;
  /** Cold-resume member replies note; inlined only when ephemeral is inlined. */
  resumeNote?: string;
  /**
   * When true, append handoff / vision / task progress after history inside
   * instructions (no-session / prompt-context). Live Session runs leave this
   * false and inject via sessionInputCallback.
   */
  includeEphemeralInInstructions?: boolean;
}): string {
  const roster = input.members
    .map((m) => {
      return `- ${m.name}${m.description?.trim() ? ` — ${m.description.trim()}` : ''}`;
    })
    .join('\n');
  const toolHint = input.members.length
    ? `你可以调用以下队员工具完成子任务（队员之间不会互相通话；无依赖时可在同一轮并行调用多名，有依赖时等返回后再决定下一步）：${input.members
        .map((m, i) => `${input.askToolNames[i] || `ask_${sanitizeToolName(m.name || m.botId)}`}（参数 task：子任务说明；${m.name}）`)
        .join('、')}。`
    : '当前没有可调用的队员工具，请亲自回答。';
  const enabled = listEnabledToolIds(input.prefs, { imageCapable: input.imageCapable === true });
  const localTools = enabled.length
    ? `你自己也可用本机工具：${enabled.join('、')}。`
    : '';
  // Prefix-stable captain layout: persona/roster/playbook/star rules/tools/style
  // first; handoff / vision / task progress are ephemeral trailing.
  const stable = [
      `你是《${input.squadName}》小队的内置虚拟队长（编排者），不是普通助手列表中的助手。`,
      input.squadDescription?.trim() ? `小队简介：${input.squadDescription.trim()}` : '',
      input.persona?.trim() ? `## 队长人设\n\n${input.persona.trim()}` : '',
      `## 小队花名册\n\n${roster || '（无）'}`,
      input.playbook?.trim() ? `## 协作指引\n\n${input.playbook.trim()}` : '',
      '星型协作：队员只向你汇报；不要假设队员之间能对话。无依赖的子任务可在同一轮并行调用多名队员工具。',
      toolHint,
      localTools,
      input.computerRouting?.trim() || '',
      REPLY_STYLE_INSTRUCTION,
      USER_FACING_PRODUCT_LANGUAGE_RULE,
      enabled.includes('manage_task_progress') ? TASK_PROGRESS_INSTRUCTION : '',
      MID_RUN_USER_INPUT_INSTRUCTION,
      '整合队员结果后，向用户给出最终答复。',
      formatHistoryBlock(input.history),
  ];
  if (input.includeEphemeralInInstructions) {
    stable.push(
      buildEphemeralTurnContextText({
        hasVisionInput: input.hasVisionInput,
        sessionSummary: input.sessionSummary,
        taskProgressText: input.taskProgressText,
        extraTrailing: input.resumeNote,
        taskProgressToolEnabled: enabled.includes('manage_task_progress'),
      }),
    );
  }
  return normalizeMarkdownHeadings(stable.filter(Boolean).join('\n\n'));
}

/** One member reply that finished during a cold resume, before the captain continues. */
export type SquadResumedReply = {
  memberBotId: string;
  memberName: string;
  task: string;
  reply: string;
};

/**
 * Captain instruction block for a continuation after a cold resume.
 * ASD-STE100 style: short sentences, active voice, one instruction per sentence.
 */
export function formatSquadResumeNote(replies: SquadResumedReply[]): string {
  if (!replies.length) return '';
  const rows = replies
    .map(
      (r) =>
        `- 队员「${r.memberName}」\n  子任务：${r.task.trim() || '（无）'}\n  结果：${r.reply.trim() || '（无）'}`,
    )
    .join('\n');
  return [
    '## 恢复的队员结果',
    '应用重启前，你把下面的子任务交给了队员。队员已完成这些子任务。',
    '不要再次分配这些子任务。用这些结果继续完成用户的最新请求。',
    rows,
  ].join('\n\n');
}

type MemberUsageState = { acc: TokenUsage; byBot: Record<string, TokenUsage> };

/**
 * Builds the captain, its runner, and the member agents for one squad run.
 * The live run and the cold resume share this, so a resumed run sees the same
 * agent graph (tool names, instructions, budgets).
 */
/** Merge host `buildExtraTools` (MCP) after seal hooks exist. Exported for contract tests. */
export async function withResolvedExtraTools<T extends {
  extraTools?: readonly Tool[];
  buildExtraTools?: RunSquadChatInput['buildExtraTools'];
  toolRunBudget?: RunSquadChatInput['toolRunBudget'];
  onBeforeToolExecute?: () => void | Promise<void>;
}>(input: T): Promise<T> {
  const build = input.buildExtraTools;
  if (!build || !input.onBeforeToolExecute) return input;
  const built = await build({
    onBeforeToolExecute: input.onBeforeToolExecute,
    toolRunBudget: input.toolRunBudget,
  });
  const merged = [...(input.extraTools ?? []), ...(built ?? [])];
  return { ...input, extraTools: merged, buildExtraTools: undefined };
}

/**
 * Wire streamReset + onBeforeToolExecute (seal live / clear accumulator), then
 * resolve buildExtraTools so MCP shares the same mid-turn boundary as bot runs.
 */
async function prepareSquadRunInput<T extends RunSquadChatInput>(
  input: T,
): Promise<{ ready: T; streamReset: StreamResetHandle }> {
  const streamReset: StreamResetHandle = { reset: () => {} };
  const withCommit: T = {
    ...input,
    onCommitLiveAssistant: async () => {
      await input.onCommitLiveAssistant?.();
      streamReset.committedInterim = true;
      streamReset.reset();
    },
    emitAssistantMessage: async (payload) => {
      await input.emitAssistantMessage?.(payload);
      streamReset.committedInterim = true;
      streamReset.reset();
    },
    /**
     * Auto-allow tool boundary: seal host live text and clear the stream
     * accumulator so done/abort does not re-dump sealed narration.
     * ask_* handoffs skip this hook (wrap without onBefore); host seals via onSquadExchange.
     */
    onBeforeToolExecute: async () => {
      await input.onClearLiveText?.();
      streamReset.reset();
      if (streamReset.committedText) streamReset.committedInterim = true;
    },
  };
  const ready = await withResolvedExtraTools(withCommit);
  return { ready, streamReset };
}

function createSquadRuntime(input: RunSquadChatInput & { resumeNote?: string }) {
  // Captain-only box: member ask_* / HITL must not note or emit into this.
  const checkpointBox = createRunCheckpointBox();
  wireRunCheckpointFlush(input, checkpointBox);
  const toolPrefs = input.tools ?? DEFAULT_TOOL_PREFERENCES;
  const security = input.security ?? DEFAULT_SECURITY;
  const squadSettings = input.squadSettings ?? DEFAULT_SQUAD_SETTINGS;
  const imageApi = {
    baseURL: input.model.baseURL,
    apiKey: input.model.apiKey,
    catalogModelIds: input.model.providerModelIds,
    providerName: input.model.providerName,
  };
  const imageCapable = resolveImageCapability(imageApi) != null;
  const provider = createAgentsOpenAIProvider({
    apiKey: input.model.apiKey,
    baseURL: input.model.baseURL,
    useResponses: input.model.apiFormat === 'responses',
    // Captain: keyed by the squad owner id (same rule as a single-bot chat).
    sessionId: buildModelSessionId(input.ownerId),
    session: input.session,
  });
  const historyForInstructions = input.session ? [] : (input.history ?? []);
  const memberUsageState: MemberUsageState = { acc: emptyTokenUsage(), byBot: {} };
  const askToolNames = allocateAskToolNames(input.members);

  const buildMember = (member: SquadMemberAgentSpec, taskText: string) => {
    const memberRoute = input.computerRoute
      ? {
          ...input.computerRoute,
          userText: [input.computerRoute.userText, taskText].filter(Boolean).join('\n'),
        }
      : undefined;
    // Record hits only when this seat actually runs (not at roster build).
    const memoriesText = member.resolveMemoriesText?.() ?? member.memoriesText;
    const memberForPrompt =
      memoriesText === member.memoriesText ? member : { ...member, memoriesText };
    const agent = new Agent({
      name: member.name || member.botId,
      instructions: buildMemberSquadInstructions(
        input.squadName,
        memberForPrompt,
        toolPrefs,
        shellFsRoutingSection(memberRoute, toolPrefs, { imageCapable }),
        imageCapable,
      ),
      model: input.model.model,
      ...(typeof input.model.maxTokens === 'number' && input.model.maxTokens >= 1
        ? { modelSettings: { maxTokens: input.model.maxTokens } }
        : {}),
      tools: buildTools(toolPrefs, security, input.toolRunBudget, {
        skillLookup: member.skillLookup,
        historySearch: input.historySearch,
        scheduleManage: input.scheduleManage,
        taskProgressManage: input.taskProgressManage,
          noteManage: input.noteManage,
        memoryManage: input.memoryManage,
        onBeforeToolExecute: input.onBeforeToolExecute,
        imageApi,
        imageAssets: {
          ownerId: input.ownerId,
          resourcesDir: input.resourcesDir,
          onSaved: input.onGeneratedImageSaved,
        },
        assertLibraryWriteAllowed: input.assertLibraryWriteAllowed,
        backend: memberRoute ? undefined : input.executionBackend,
        computerRoute: memberRoute,
        web: input.web,
      }),
      ...agentGuardrailsFromSecurity(security),
    });
    // Members get their own provider/key ("okbot:<squadId>:<memberBotId>") so member
    // contexts are not routed under the captain's session key.
    const memberProvider = createAgentsOpenAIProvider({
      apiKey: input.model.apiKey,
      baseURL: input.model.baseURL,
      useResponses: input.model.apiFormat === 'responses',
      sessionId: buildModelSessionId(input.ownerId, member.botId),
    });
    const runner = new Runner({
      modelProvider: memberProvider,
      model: input.model.model,
      toolNotFoundBehavior: 'return_error_to_model',
    });
    const runOpts: {
      stream: true;
      signal?: AbortSignal;
      maxTurns: number;
      toolNotFoundBehavior: 'return_error_to_model';
    } = {
      stream: true,
      signal: input.signal,
      maxTurns: DEFAULT_RUNNER_MAX_TURNS,
      toolNotFoundBehavior: 'return_error_to_model',
    };
    return { agent, runner, runOpts };
  };

  /** Run the member HITL loop to its reply. Approvals carry the member tag for cold resume. */
  const finishMember = async (
    member: SquadMemberAgentSpec,
    toolName: string,
    taskText: string,
    built: ReturnType<typeof buildMember>,
    result: AgentRunStreamResult,
    streamedIn?: string,
  ): Promise<string> => {
    // Do not stream member tokens into the captain bubble.
    // Caller should wrap the initial runner.run + stream with runModelSegment.
    const streamed =
      typeof streamedIn === 'string'
        ? streamedIn
        : await consumeAgentTextStream(result, undefined, input.signal);
    // Member RunState must not enter the captain box or onRunCheckpoint (kind: 'squad').
    const out = await runHitlStreamLoop(
      built.agent,
      built.runner,
      built.runOpts,
      result,
      streamed,
      omitHostSquadCheckpoint({
        signal: input.signal,
        onDelta: undefined,
        toolRunBudget: input.toolRunBudget,
        onModelTurnStart: input.onModelTurnStart,
        onModelTurnEnd: input.onModelTurnEnd,
        onApprovalWaitStart: input.onApprovalWaitStart,
        onApprovalWaitEnd: input.onApprovalWaitEnd,
        onToolApprovalRequest: (req) =>
          input.onToolApprovalRequest({
            ...req,
            squadMember: { botId: member.botId, toolName, task: taskText },
          }),
        onToolResult: input.onToolResult,
      }),
      null,
      createRunCheckpointBox(),
    );
    const reply = out.content?.trim() || '（成员未返回内容）';
    const usage = out.usage ?? emptyTokenUsage();
    recordMemberTokenUsage(memberUsageState, member.botId, usage);
    await input.onSquadExchange?.({
      kind: 'reply',
      memberBotId: member.botId,
      memberName: member.name,
      toolName,
      content: reply,
      usage,
    });
    return reply;
  };

  const memberTools = input.members.map((member, i) => {
    const toolName = askToolNames[i]!;
    return tool({
      name: toolName,
      description: `向小队成员「${member.name}」咨询。传入清晰的子任务说明；成员会自行作答并返回给你。`,
      parameters: z.object({
        task: z.string().describe('交给该成员的子任务说明（越具体越好）'),
      }),
      // No HITL for squad handoffs — the exchange is shown in the transcript instead.
      execute: wrapToolExecute(toolName, input.toolRunBudget, async ({ task }) => {
        try {
          const taskText = String(task ?? '').trim();
          if (!taskText) return '（空任务，已跳过）';
          await input.onSquadExchange?.({
            kind: 'ask',
            memberBotId: member.botId,
            memberName: member.name,
            toolName,
            content: taskText,
          });
          const built = buildMember(member, taskText);
          const first = await runModelSegment(input, async () => {
            const result = (await built.runner.run(
              built.agent,
              taskText,
              built.runOpts,
            )) as AgentRunStreamResult;
            const streamed = await consumeAgentTextStream(result, undefined, input.signal);
            return { result, streamed };
          });
          return await finishMember(
            member,
            toolName,
            taskText,
            built,
            first.result,
            first.streamed,
          );
        } catch (err) {
          // One member's failure must not cancel sibling ask_* calls (SDK sibling cancellation).
          if (input.signal?.aborted) throw err;
          const msg = err instanceof Error ? err.message : String(err);
          const failed = `（成员「${member.name}」执行失败：${msg}）`;
          await input.onSquadExchange?.({
            kind: 'reply',
            memberBotId: member.botId,
            memberName: member.name,
            toolName,
            content: failed,
          });
          return failed;
        }
      }),
    });
  });

  const captain = new Agent({
    name: input.squadName || '小队队长',
    instructions: buildCaptainSquadInstructions({
      squadName: input.squadName,
      squadDescription: input.squadDescription,
      persona: squadSettings.captainPersona,
      playbook: squadSettings.playbook,
      members: input.members,
      askToolNames,
      prefs: toolPrefs,
      sessionSummary: input.sessionSummary,
      history: historyForInstructions,
      hasVisionInput: input.hasVisionInput === true,
      computerRouting: shellFsRoutingSection(input.computerRoute, toolPrefs, { imageCapable }),
      imageCapable,
      taskProgressText: input.taskProgressText,
      resumeNote: input.resumeNote,
      // Session path: ephemeral via buildRunOpts; no-session inlines trailing blocks.
      includeEphemeralInInstructions: !input.session,
    }),
    model: input.model.model,
    modelSettings: {
      // Provider may emit multiple ask_* in one turn; SDK then runs executes concurrently.
      parallelToolCalls: true,
      ...(typeof input.model.maxTokens === 'number' && input.model.maxTokens >= 1
        ? { maxTokens: input.model.maxTokens }
        : {}),
    },
    tools: [
      ...buildTools(toolPrefs, security, input.toolRunBudget, {
        historySearch: input.historySearch,
        scheduleManage: input.scheduleManage,
        taskProgressManage: input.taskProgressManage,
          noteManage: input.noteManage,
        memoryManage: input.memoryManage,
        onBeforeToolExecute: input.onBeforeToolExecute,
        imageApi,
        imageAssets: {
          ownerId: input.ownerId,
          resourcesDir: input.resourcesDir,
          onSaved: input.onGeneratedImageSaved,
        },
        assertLibraryWriteAllowed: input.assertLibraryWriteAllowed,
        backend: input.computerRoute ? undefined : input.executionBackend,
        computerRoute: input.computerRoute,
        web: input.web,
      }),
      ...memberTools,
      ...(input.extraTools ?? []),
    ],
    ...agentGuardrailsFromSecurity(security),
  });

  const runner = new Runner({
    modelProvider: observeContextProvider(provider, input.model, input.onContextRequest),
    model: input.model.model,
    toolNotFoundBehavior: 'return_error_to_model',
  });
  const runOpts = buildRunOpts({
    ...input,
    ephemeralExtraTrailing: input.resumeNote,
  });
  return {
    captain,
    runner,
    runOpts,
    memberUsageState,
    askToolNames,
    buildMember,
    finishMember,
    checkpointBox,
  };
}

/**
 * Squad chat: built-in captain Agent with members exposed as ask_* tools (parallel star topology).
 * Captain remains the only hub; members do not talk to each other. When the model emits multiple
 * ask_* tool calls in one turn, the Agents SDK runs their execute handlers concurrently
 * (maxFunctionToolConcurrency unset → all in-flight).
 *
 * `resumeNote` (see formatSquadResumeNote) continues a turn after a cold resume.
 */
export async function runSquadChat(input: RunSquadChatInput & { resumeNote?: string }): Promise<
  RunChatResult & { memberUsageByBot?: Record<string, TokenUsage> }
> {
  assertModel(input.model);
  if (input.signal?.aborted) return { content: '' };
  const { ready, streamReset } = await prepareSquadRunInput(input);
  const rt = createSquadRuntime(ready);
  const first = await runModelSegment(ready, async () => {
    const result = (await rt.runner.run(rt.captain, ready.userText, rt.runOpts)) as AgentRunStreamResult;
    noteRunCheckpointState(rt.checkpointBox, result.state);
    const streamed = await consumeAgentTextStream(result, ready.onDelta, ready.signal, streamReset);
    return { result, streamed };
  });
  const captainOut = await runHitlStreamLoop(
    rt.captain,
    rt.runner,
    rt.runOpts,
    first.result,
    first.streamed,
    ready,
    streamReset,
    rt.checkpointBox,
  );
  return {
    content: captainOut.content,
    usage: addTokenUsage(captainOut.usage ?? emptyTokenUsage(), rt.memberUsageState.acc),
    memberUsageByBot: rt.memberUsageState.byBot,
  };
}

export type ResumeSquadChatAfterHitlInput = RunSquadChatInput & {
  serializedRunState: string;
  requestId: string;
  toolName: string;
  callId?: string;
  arguments?: unknown;
  decision: ToolApprovalDecision;
  /** Set when the approval came from a member run (see ToolApprovalRequest.squadMember). */
  squadMember?: { botId: string; toolName: string; task: string };
};

export type ResumeSquadChatResult =
  | ({ kind: 'captain' } & RunChatResult)
  | { kind: 'member'; reply: SquadResumedReply; usage?: TokenUsage };

/**
 * Cold-start resume of a squad approval.
 * Captain approval: rebuild the captain, restore its RunState, and run to the final reply.
 * Member approval: rebuild that member, restore the member RunState, and run it to its reply.
 * The caller then continues the captain with formatSquadResumeNote (the captain run that
 * called ask_* did not survive the restart).
 */
export async function resumeSquadChatAfterHitl(
  input: ResumeSquadChatAfterHitlInput,
): Promise<ResumeSquadChatResult> {
  assertModel(input.model);
  const { ready, streamReset } = await prepareSquadRunInput(input);
  const rt = createSquadRuntime(ready);

  if (ready.squadMember) {
    const tag = ready.squadMember;
    const member = ready.members.find((m) => m.botId === tag.botId);
    if (!member) throw new Error(`恢复失败：小队里没有这名队员（${tag.botId}）`);
    const built = rt.buildMember(member, tag.task);
    const state = await RunState.fromString(built.agent, ready.serializedRunState);
    applyResumeDecision(state, ready);
    const first = await runModelSegment(ready, async () => {
      const result = (await built.runner.run(built.agent, state, built.runOpts)) as AgentRunStreamResult;
      const streamed = await consumeAgentTextStream(result, undefined, ready.signal);
      return { result, streamed };
    });
    const reply = await rt.finishMember(
      member,
      tag.toolName,
      tag.task,
      built,
      first.result,
      first.streamed,
    );
    return {
      kind: 'member',
      reply: { memberBotId: member.botId, memberName: member.name, task: tag.task, reply },
      usage: rt.memberUsageState.acc,
    };
  }

  const state = await RunState.fromString(rt.captain, ready.serializedRunState);
  applyResumeDecision(state, ready);
  const first = await runModelSegment(ready, async () => {
    const result = (await rt.runner.run(rt.captain, state, rt.runOpts)) as AgentRunStreamResult;
    noteRunCheckpointState(rt.checkpointBox, result.state);
    const streamed = await consumeAgentTextStream(result, ready.onDelta, ready.signal, streamReset);
    return { result, streamed };
  });
  const out = await runHitlStreamLoop(
    rt.captain,
    rt.runner,
    rt.runOpts,
    first.result,
    first.streamed,
    ready,
    streamReset,
    rt.checkpointBox,
  );
  return {
    kind: 'captain',
    content: out.content,
    usage: addTokenUsage(out.usage ?? emptyTokenUsage(), rt.memberUsageState.acc),
  };
}

/**
 * Session view for a captain continuation after a cold resume: drop tool calls
 * that never got a result (the process stopped inside them). Providers reject a
 * history with an unanswered tool call.
 */

export type ResumeSquadChatFromCheckpointInput = RunSquadChatInput & {
  serializedRunState: string;
};

/**
 * Cold / Watchdog resume from a mid-run captain checkpoint (no HITL decision).
 * Restores captain RunState and continues the HITL loop (may hit interruptions).
 * Member-only checkpoints without a captain state are not supported here;
 * the host refuses agent:'member' blobs before consume-once and does not
 * fromString them onto the captain Agent.
 */
export async function resumeSquadChatFromCheckpoint(
  input: ResumeSquadChatFromCheckpointInput,
): Promise<RunChatResult & { memberUsageByBot?: Record<string, TokenUsage> }> {
  assertModel(input.model);
  if (input.signal?.aborted) return { content: '' };
  const { ready, streamReset } = await prepareSquadRunInput(input);
  const rt = createSquadRuntime(ready);
  const state = await RunState.fromString(rt.captain, ready.serializedRunState);
  const first = await runModelSegment(ready, async () => {
    const result = (await rt.runner.run(rt.captain, state, rt.runOpts)) as AgentRunStreamResult;
    noteRunCheckpointState(rt.checkpointBox, result.state);
    const streamed = await consumeAgentTextStream(result, ready.onDelta, ready.signal, streamReset);
    return { result, streamed };
  });
  const out = await runHitlStreamLoop(
    rt.captain,
    rt.runner,
    rt.runOpts,
    first.result,
    first.streamed,
    ready,
    streamReset,
    rt.checkpointBox,
  );
  return {
    content: out.content,
    usage: addTokenUsage(out.usage ?? emptyTokenUsage(), rt.memberUsageState.acc),
    memberUsageByBot: rt.memberUsageState.byBot,
  };
}

export function dropUnansweredToolCalls<T>(history: T[]): T[] {
  const callIdOf = (item: Record<string, unknown>): string => {
    const id = item.callId ?? item.call_id;
    return typeof id === 'string' ? id : '';
  };
  const answered = new Set<string>();
  for (const raw of history) {
    const item = raw as Record<string, unknown>;
    if (item && item.type === 'function_call_result' && callIdOf(item)) answered.add(callIdOf(item));
  }
  return history.filter((raw) => {
    const item = raw as Record<string, unknown>;
    if (!item || item.type !== 'function_call') return true;
    return answered.has(callIdOf(item));
  });
}
