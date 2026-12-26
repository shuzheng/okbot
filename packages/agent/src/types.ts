import type {
  ChatMessage,
  ResolvedModelConfig,
  SecuritySettings,
  TokenUsage,
  ToolPreferences,
  WebSettings,
} from '@okbot/shared';
import type { Session, SessionInputCallback, Tool } from '@openai/agents';
import type { ToolRunBudget } from './toolRunBudget.js';
import type { EmitAssistantMessage, HistorySearch, MemoryManage, ScheduleManage, SetAssistantStatus, SkillLookup, TaskProgressManage } from './tools.js';
import type { ExecutionBackend } from './executionBackend.js';
import type { ComputerRoute } from './computerSelection.js';

export interface RunChatInput {
  botName: string;
  botDescription: string;
  /** Contents of the bot's SOUL.md (system prompt). */
  soulMd?: string;
  /** Catalog-only skills text (name/slug/when-to-use) for the system prompt. */
  skillsText?: string;
  /** Resolve full skill body by slug for the `read_skill` tool. */
  skillLookup?: SkillLookup;
  /** Search this chat only for `search_history`. */
  historySearch?: HistorySearch;
  /** Manage timed wakeups for this chat (`manage_schedule`). */
  scheduleManage?: ScheduleManage;
  /** Pin/forget/promote memories (`manage_memory`). */
  memoryManage?: MemoryManage;
  /** Durable long-task checklist (`manage_task_progress`). */
  taskProgressManage?: TaskProgressManage;
  noteManage?: import('./tools.js').NoteManage;
  /** Emit a standalone assistant bubble mid-run (`send_message`). */
  emitAssistantMessage?: EmitAssistantMessage;
  /** 1:1 set_status: update the next-reply placeholder (not persisted). */
  setAssistantStatus?: SetAssistantStatus;
  /**
   * Internal: seal live narration at auto-allow tool starts (wired in runAgentChat).
   * Hosts use onClearLiveText; do not set this from desktop.
   */
  onBeforeToolExecute?: () => void | Promise<void>;
  /** Built-in web_fetch / web_search (`settings.web`). */
  web?: WebSettings;
  /** Formatted global + bot memories for the system prompt. */
  memoriesText?: string;
  /** Rolling summary of older turns (when context was compressed). */
  sessionSummary?: string;
  /** Formatted durable task checklist for the system prompt. */
  taskProgressText?: string;
  /**
   * Host soft-steer / cold-restore resume block (system-side; not a user bubble).
   * Prefer structured host injection over more static prompt prose alone.
   */
  resumeContextText?: string;
  /** settings.instructions.assistantRoleTemplate (`{name}` → botName). */
  assistantRoleTemplate?: string;
  /** User-chosen primary assistant (identity hint in system prompt). */
  isDefaultAssistant?: boolean;
  /** New-assistant onboarding guide (system prompt) while onboarding is incomplete. */
  onboardingGuide?: string;
  /**
   * 专注模式 (Focus Mode): host reads `bot.json.focusMode` and passes it here.
   * Omitted (squad / mesh peers) → no focus block, output unchanged.
   */
  focusMode?: boolean;
  model: ResolvedModelConfig;
  /** Recent UI transcript; ignored for model history when `session` is provided. */
  history?: ChatMessage[];
  userText: string;
  signal?: AbortSignal;
  onDelta?: (delta: string) => void;
}

export interface RunChatResult {
  content: string;
  /** Aggregated token usage for this run (captain + nested member runs when squad). */
  usage?: TokenUsage;
}

export interface ToolApprovalRequest {
  requestId: string;
  toolName: string;
  /** SDK function_call call_id when present — preferred cold-resume match key. */
  callId?: string;
  arguments: unknown;
  /** Serialized SDK RunState at the interruption (for cold-start resume). Empty if serialize failed. */
  serializedRunState: string;
  /**
   * Squad only: the call came from a member run inside `ask_*`. Then
   * `serializedRunState` is the member's run, and a cold resume rebuilds that member.
   */
  squadMember?: { botId: string; toolName: string; task: string; exchangeId?: string };
}

export interface ToolApprovalDecision {
  approved: boolean;
  message?: string;
}

export interface RunAgentChatInput extends RunChatInput {
  /** Per-tool enable + approval; omitted tools use defaults. */
  tools?: ToolPreferences;
  /** Local path / shell guardrails; omitted → DEFAULT_SECURITY. */
  security?: SecuritySettings;
  /** Shared per-run tool circuit breaker (1:1 / squad including nested members). */
  toolRunBudget?: ToolRunBudget;
  /** Max agent turns for this 1:1 run (defaults to DEFAULT_RUNNER_MAX_TURNS). */
  maxTurns?: number;
  /**
   * SDK Session for model history (tool calls included).
   * When set, transcript is NOT stuffed into instructions via formatHistoryBlock.
   */
  session?: Session;
  /**
   * Customize how session history is combined with this turn's input.
   * Default when session is set and history was already persisted: return history only
   * (avoids duplicating the user turn the caller already wrote).
   */
  sessionInputCallback?: SessionInputCallback;
  /** Current user turn includes vision image attachments. */
  hasVisionInput?: boolean;
  /** Bot/squad id — generated images land in `~/.okbot/<ownerId>/resources/`. */
  ownerId: string;
  /** Absolute `~/.okbot/<ownerId>/resources` directory. */
  resourcesDir: string;
  /** Host indexes library files under resources/ (generate_image / write_file / edit_file) when set. */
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
  /** Shell/fs backend for this run (local or cloud computer). Ignored when computerRoute is set. */
  executionBackend?: ExecutionBackend;
  /** Per-call computer selection for shell/fs tools. */
  computerRoute?: ComputerRoute;
  /** Extra tools appended after the built-ins (for example MCP tools). Resume must pass the same set. */
  extraTools?: readonly Tool[];
  /**
   * Build extra tools AFTER stream/seal hooks exist so ask_choice / MCP / onboarding
   * can share onBeforeToolExecute (seal live + reset stream accumulator).
   * Prefer this over a bare extraTools list when the tool must clear mid-turn narration.
   */
  buildExtraTools?: (hooks: {
    onBeforeToolExecute: () => void | Promise<void>;
    toolRunBudget?: ToolRunBudget;
  }) => readonly Tool[] | Promise<readonly Tool[]>;
  /**
   * 1:1 peer mesh peers (other assistants). Omitted / empty → no roster / no ask_assistant.
   * Squad runs must not pass this.
   */
  meshPeers?: import('./mesh.js').MeshPeerSpec[];
  /** Mesh settings bag (empty; depth/call caps removed). */
  meshSettings?: import('@okbot/shared').MeshSettings;
  /** Current nesting depth (0 = root). Nested runs set this internally. */
  meshDepth?: number;
  /** Call stack of bot ids (root should be [ownerId]). */
  meshStack?: string[];
  /** Surface mesh ask/reply bubbles in the current 1:1 session. */
  onMeshExchange?: (info: {
    kind: 'ask' | 'reply';
    exchangeId: string;
    peerBotId: string;
    peerName: string;
    callerBotId: string;
    callerName: string;
    content: string;
    usage?: TokenUsage;
  }) => void | Promise<void>;
  onToolApprovalRequest: (req: ToolApprovalRequest) => Promise<ToolApprovalDecision>;
  onToolResult?: (info: {
    requestId: string;
    toolName: string;
    approved: boolean;
    output?: string;
  }) => void;
  /** Clear pre-tool narration from the live assistant bubble when tools interrupt. */
  onClearLiveText?: () => void | Promise<void>;
  /**
   * Mesh ask_assistant: commit interim live text as message A and start message B
   * for the post-peer reply (see HitlLoopHooks.onCommitLiveAssistant).
   */
  onCommitLiveAssistant?: () => void | Promise<void>;
  /** 1:1 send_message host hook (see HitlLoopHooks.emitAssistantMessage). */
  emitAssistantMessage?: EmitAssistantMessage;
  /** 1:1 set_status: update the next-reply placeholder (not persisted). */
  setAssistantStatus?: SetAssistantStatus;
  onContextRequest?: import('./contextUsageModel.js').ContextRequestObserver;
  onModelTurnStart?: () => void | string;
  onModelTurnEnd?: (info: { ok: boolean; error?: string; spanId?: string }) => void;
  onApprovalWaitStart?: (toolName: string) => void | string;
  onApprovalWaitEnd?: (info: { toolName: string; approved: boolean; spanId?: string }) => void;
  onRunCheckpoint?: (info: { serializedRunState: string }) => void;
  /** See HitlLoopHooks.registerCheckpointFlush — Stop / soft-steer flush-before-abort. */
  registerCheckpointFlush?: (flush: () => void) => void;
  /** Max attempts per model segment for transient LLM/HTTP errors (default 3). */
  transientRetries?: number;
}

export interface ResumeAgentChatAfterHitlInput {
  botName: string;
  botDescription: string;
  soulMd?: string;
  skillsText?: string;
  skillLookup?: SkillLookup;
  historySearch?: HistorySearch;
  scheduleManage?: ScheduleManage;
  /** Pin/forget/promote memories (`manage_memory`). */
  memoryManage?: MemoryManage;
  taskProgressManage?: TaskProgressManage;
  noteManage?: import('./tools.js').NoteManage;
  /** Emit a standalone assistant bubble mid-run (`send_message`). */
  emitAssistantMessage?: EmitAssistantMessage;
  /** 1:1 set_status: update the next-reply placeholder (not persisted). */
  setAssistantStatus?: SetAssistantStatus;
  /**
   * Internal: seal live narration at auto-allow tool starts (wired in runAgentChat).
   * Hosts use onClearLiveText; do not set this from desktop.
   */
  onBeforeToolExecute?: () => void | Promise<void>;
  /** Built-in web_fetch / web_search (`settings.web`). */
  web?: WebSettings;
  memoriesText?: string;
  sessionSummary?: string;
  taskProgressText?: string;
  /** Host soft-steer / cold-restore resume block (system-side). */
  resumeContextText?: string;
  assistantRoleTemplate?: string;
  /** User-chosen primary assistant (identity hint in system prompt). */
  isDefaultAssistant?: boolean;
  /** New-assistant onboarding guide (system prompt) while onboarding is incomplete. */
  onboardingGuide?: string;
  /**
   * 专注模式: 续跑取当前开关值（不是中断那一轮的旧值）。
   * 中途切换开关会影响续跑这一轮的系统提示词。
   */
  focusMode?: boolean;
  model: ResolvedModelConfig;
  tools?: ToolPreferences;
  security?: SecuritySettings;
  /** Shared per-run tool circuit breaker. */
  toolRunBudget?: ToolRunBudget;
  /** Max agent turns for this 1:1 resume run (defaults to DEFAULT_RUNNER_MAX_TURNS). */
  maxTurns?: number;
  session?: Session;
  sessionInputCallback?: SessionInputCallback;
  hasVisionInput?: boolean;
  /** Bot/squad id — generated images land in `~/.okbot/<ownerId>/resources/`. */
  ownerId: string;
  /** Absolute `~/.okbot/<ownerId>/resources` directory. */
  resourcesDir: string;
  /** Host indexes library files under resources/ (generate_image / write_file / edit_file) when set. */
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
  /** Shell/fs backend for this run (local or cloud computer). Ignored when computerRoute is set. */
  executionBackend?: ExecutionBackend;
  /** Per-call computer selection for shell/fs tools. */
  computerRoute?: ComputerRoute;
  /** Extra tools appended after the built-ins (for example MCP tools). Resume must pass the same set. */
  extraTools?: readonly Tool[];
  /**
   * Build extra tools AFTER stream/seal hooks exist so ask_choice / MCP / onboarding
   * can share onBeforeToolExecute (seal live + reset stream accumulator).
   * Prefer this over a bare extraTools list when the tool must clear mid-turn narration.
   */
  buildExtraTools?: (hooks: {
    onBeforeToolExecute: () => void | Promise<void>;
    toolRunBudget?: ToolRunBudget;
  }) => readonly Tool[] | Promise<readonly Tool[]>;
  meshPeers?: import('./mesh.js').MeshPeerSpec[];
  meshSettings?: import('@okbot/shared').MeshSettings;
  meshDepth?: number;
  meshStack?: string[];
  onMeshExchange?: (info: {
    kind: 'ask' | 'reply';
    exchangeId: string;
    peerBotId: string;
    peerName: string;
    callerBotId: string;
    callerName: string;
    content: string;
    usage?: TokenUsage;
  }) => void | Promise<void>;
  signal?: AbortSignal;
  onDelta?: (delta: string) => void;
  onToolApprovalRequest: (req: ToolApprovalRequest) => Promise<ToolApprovalDecision>;
  onToolResult?: (info: {
    requestId: string;
    toolName: string;
    approved: boolean;
    output?: string;
  }) => void;
  onClearLiveText?: () => void | Promise<void>;
  onCommitLiveAssistant?: () => void | Promise<void>;
  onContextRequest?: import('./contextUsageModel.js').ContextRequestObserver;
  onModelTurnStart?: () => void | string;
  onModelTurnEnd?: (info: { ok: boolean; error?: string; spanId?: string }) => void;
  onApprovalWaitStart?: (toolName: string) => void | string;
  onApprovalWaitEnd?: (info: { toolName: string; approved: boolean; spanId?: string }) => void;
  onRunCheckpoint?: (info: { serializedRunState: string }) => void;
  /** See HitlLoopHooks.registerCheckpointFlush — Stop / soft-steer flush-before-abort. */
  registerCheckpointFlush?: (flush: () => void) => void;
  /** Max attempts per model segment for transient LLM/HTTP errors (default 3). */
  transientRetries?: number;
  /** Persisted `RunState.toString()` from the interrupted run. */
  serializedRunState: string;
  /** requestId of the pending approval being decided now. */
  requestId: string;
  /** Tool name used to match `state.getInterruptions()`. */
  toolName: string;
  /** SDK function_call callId when saved with the pending HITL (preferred match). */
  callId?: string;
  /** Args snapshot for disambiguating same-name tools when callId missing. */
  arguments?: unknown;
  decision: ToolApprovalDecision;
}

export type HitlLoopHooks = {
  signal?: AbortSignal;
  /**
   * Max attempts per model segment for transient LLM/HTTP errors (default 3).
   * Includes the first try. Gateway maps settings.watchdog.transientRetries here.
   */
  transientRetries?: number;
  onDelta?: (delta: string) => void;
  /**
   * Fired at tool boundaries: HITL interruptions and each auto-allow / post-HITL
   * tool start (via onBeforeToolExecute; skipped for send_message / ask_assistant / set_status).
   * Hosts should seal any user-visible pre-tool narration as its own bubble, or
   * discard think-only/empty without emitting a blank row; then reset the live
   * buffer so only the post-tool formal reply remains.
   */
  onClearLiveText?: () => void | Promise<void>;
  /**
   * 1:1 mesh ask_assistant: finalize the current live assistant text as its own
   * persisted bubble, then rotate to a fresh streaming message id for the
   * post-peer follow-up (do not append into the interim bubble).
   */
  onCommitLiveAssistant?: () => void | Promise<void>;
  /**
   * 1:1 send_message: create a persisted assistant bubble from tool content,
   * then rotate the live streaming id (host also seals any prior live text).
   */
  emitAssistantMessage?: EmitAssistantMessage;
  /** 1:1 set_status: update the next-reply placeholder (not persisted). */
  setAssistantStatus?: SetAssistantStatus;
  /** When set, duration budget pauses while waiting for tool approval (HITL). */
  toolRunBudget?: ToolRunBudget;
  /** Optional turn-span hooks (desktop RunTraceRecorder → message.trace waterfall). */
  onContextRequest?: import('./contextUsageModel.js').ContextRequestObserver;
  onModelTurnStart?: () => void | string;
  onModelTurnEnd?: (info: { ok: boolean; error?: string; spanId?: string }) => void;
  onApprovalWaitStart?: (toolName: string) => void | string;
  onApprovalWaitEnd?: (info: { toolName: string; approved: boolean; spanId?: string }) => void;
  onToolApprovalRequest: (req: ToolApprovalRequest) => Promise<ToolApprovalDecision>;
  onToolResult?: (info: {
    requestId: string;
    toolName: string;
    approved: boolean;
    output?: string;
  }) => void;
  /**
   * Safe tool-boundary checkpoint: serialized RunState after a model+tools segment
   * (and at HITL interruptions). Host persists for crash recovery; keep on Stop /
   * soft-steer abort for later continue / handoff.
   */
  onRunCheckpoint?: (info: { serializedRunState: string }) => void;
  /**
   * Host registers a sync flush invoked before AbortController.abort (Stop /
   * soft-steer / user-stop). Agent supplies a callback that emits the latest
   * safe in-memory RunState via onRunCheckpoint.
   */
  registerCheckpointFlush?: (flush: () => void) => void;
  /** Squad only: surface captain↔member exchanges in the UI transcript. */
  onSquadExchange?: (info: {
    kind: 'ask' | 'reply';
    memberBotId: string;
    memberName: string;
    toolName: string;
    content: string;
    usage?: TokenUsage;
  }) => void | Promise<void>;
  /** 1:1 mesh only: surface ask_assistant ask/reply in the UI transcript. */
  onMeshExchange?: (info: {
    kind: 'ask' | 'reply';
    exchangeId: string;
    peerBotId: string;
    peerName: string;
    callerBotId: string;
    callerName: string;
    content: string;
    usage?: TokenUsage;
  }) => void | Promise<void>;
};

/** Cold resume from a mid-run checkpoint (no pending HITL decision). */
export interface ResumeAgentChatFromCheckpointInput extends Omit<
  ResumeAgentChatAfterHitlInput,
  'requestId' | 'toolName' | 'decision'
> {}
