/**
 * Shared turn plumbing for 1:1 / squad / cold-restore paths.
 * Public chat IPC still enters via registerChat.ts.
 */
import {
  clipQuotePreview,
  createId,
  formatUserTextWithQuote,
  listHttpUrlsFromText,
  stripThinkContent,
  type ChatMessage,
  type LanguageCode,
  type MessageTrace,
  type NoteCardMeta,
  type QuickChoice,
  type TokenUsage,
} from '@okbot/shared';
import fs from 'node:fs';
import path from 'node:path';
import {
  listOwnerResourceMediaRefsFromMarkdown,
  normalizeReplyMediaMarkdown,
  quoteSessionInputCallback,
  stripImageLinesFromAttachedBlock,
} from '@okbot/agent';
import type { IpcContext } from '../context';

/** Alias kept for turn modules — same shape as IpcContext today. */
export type TurnContext = IpcContext;

export type ChatStartOrigin =
  | 'composer'
  /** Scheduled automation fire (hidden user row; same quiet path as auto_continue). */
  | 'schedule'
  | 'api'
  | 'auto_continue'
  /** Quiet first turn that lets the model open new-assistant onboarding (hidden user row). */
  | 'onboarding'
  /** User emoji reaction on an assistant bubble (hidden user row; quote + emoji). */
  | 'reaction';

/** Synthetic user text for host auto-continue (hidden from UI transcript). */
export const AUTO_CONTINUE_USER_TEXT =
  '[继续未完成任务] tasks.jsonl 仍有 pending/in_progress 任务。请按添加顺序立刻继续推进并用 manage_task_progress(update) 同步状态；禁止只回复确认、询问是否继续、或「核对/继续/落盘中」等口头表态就结束本轮——本轮必须调用工具推进。';

/**
 * Escalated auto-continue after a stall (fingerprint unchanged).
 * Kept while unfinished tasks remain; unchanged fingerprint alone does not stop AC.
 */
export const AUTO_CONTINUE_STALL_ESCALATION_TEXT =
  '[继续未完成任务·加严] 上一轮没有改动未完成任务。禁止再只回复「核对/继续/落盘」；本轮必须立刻调用工具（如 read_file / write_file / manage_task_progress）推进未完成任务并用 update 同步状态。';

export type ChatStartPayload = {
  botId?: string;
  squadId?: string;
  text: string;
  quoteMessageId?: string;
  attachments?: ChatMessage['attachments'];
  /**
   * Optional turn default (HTTP API). Desktop chat omits this.
   * A computer named in `text` still wins; several names are routed per tool call.
   */
  computerId?: string;
  /** Renderer-correlated id for parallel task strip (optional). */
  clientTurnId?: string;
  /**
   * Who initiated the turn. Soft-steer (abort newest run) only for `composer`
   * (or unset, for backward compat). Schedule/API never abort the user's turn.
   */
  origin?: ChatStartOrigin;
  /**
   * Set by orchestrateBotTurn when soft-steer aborted in-flight owner runs.
   * Triggers host resume-context injection (tasks + resources inventory).
   */
  softSteered?: boolean;
  /**
   * Gateway API token id that authenticated this HTTP/attach turn.
   * Used for per-token quotas and usage attribution. Desktop IPC omits this.
   */
  apiTokenId?: string;
};

/** True when the user row must stay in the model session but out of the UI transcript. */
export function isQuietChatOrigin(origin: ChatStartPayload['origin']): boolean {
  return (
    origin === 'auto_continue' ||
    origin === 'onboarding' ||
    origin === 'reaction' ||
    origin === 'schedule'
  );
}

/**
 * Onboarding SOUL/description evolution runs only for real user turns.
 * Quiet origins (auto_continue / onboarding seed / reaction / schedule) carry
 * host-authored text — scheduling evolution with forceSoul would rewrite the
 * assistant profile from that seed.
 */
export function shouldScheduleOnboardingEvolution(
  origin: ChatStartPayload['origin'],
): boolean {
  return !isQuietChatOrigin(origin);
}

/**
 * Soft-steer eligible: composer, reaction, or unset (= composer).
 * Schedule / API / auto_continue never soft-steer via this helper.
 * Does NOT gate leftover Stop-checkpoint consume — see mayConsumeKeptRunCheckpoint.
 */
export function isComposerChatOrigin(origin: ChatStartPayload['origin']): boolean {
  return origin == null || origin === 'composer' || origin === 'reaction';
}

/**
 * Whether this turn may load+clear a kept mid-run checkpoint (Stop leftover or
 * soft-steer handoff). Soft-steered replacements always may. Otherwise only a
 * real composer turn (or unset). Quiet `reaction` must not steal a Stop leftover
 * meant for a later composer「继续」.
 */
export function mayConsumeKeptRunCheckpoint(
  origin: ChatStartPayload['origin'],
  softSteered?: boolean,
): boolean {
  if (softSteered) return true;
  return origin == null || origin === 'composer';
}

export type ChatStartResult = {
  userMessage: ChatMessage;
  assistantMessage?: ChatMessage;
  superseded?: boolean;
  aborted?: boolean;
};

export function resolveQuoteFields(
  storage: TurnContext['storage'],
  ownerId: string,
  quoteMessageId: string | undefined,
  body: string,
): {
  userMsgExtra: Pick<ChatMessage, 'quoteMessageId' | 'quotePreview'>;
  modelText: string;
  sessionInputCallback?: ReturnType<typeof quoteSessionInputCallback>;
} {
  const qid = (quoteMessageId || '').trim();
  if (!qid) return { userMsgExtra: {}, modelText: body };
  const quoted = storage.getMessageById(ownerId, qid);
  const quotedRaw = (quoted?.content || '').trim();
  if (!quotedRaw) return { userMsgExtra: {}, modelText: body };
  // Image paths in a quoted [Attached] block must not leak into the preview or model text.
  const quotedContent = stripImageLinesFromAttachedBlock(quotedRaw).trim() || '（图片）';
  const preview = clipQuotePreview(quotedContent);
  const modelText = formatUserTextWithQuote(body, quotedContent);
  return {
    userMsgExtra: { quoteMessageId: qid, quotePreview: preview },
    modelText,
    sessionInputCallback: quoteSessionInputCallback(modelText),
  };
}

/** Storage surface needed to index reply media/URLs into resources.jsonl. */
export type LibraryMediaIndexStorage = {
  ownerResourcesDir(ownerId: string): string;
  indexOwnerResourceFile(
    ownerId: string,
    input: {
      filePath: string;
      title?: string;
      createdBy?: 'user' | 'assistant';
      sourceMessageId?: string;
      type?: string;
    },
  ): unknown;
  indexOwnerResourceUrl?(
    ownerId: string,
    input: {
      url: string;
      title?: string;
      createdBy?: 'user' | 'assistant';
      sourceMessageId?: string;
    },
  ): unknown;
};

/**
 * Index owner `resources/` files referenced by assistant markdown img srcs.
 * Idempotent (same path updates title/updatedAt). Skips missing files / wrong owner.
 */
export function indexOwnerLibraryMediaFromMarkdown(
  storage: LibraryMediaIndexStorage,
  ownerId: string,
  content: string,
): void {
  const id = (ownerId || '').trim();
  if (!id || !content) return;
  let resourcesDir: string;
  try {
    resourcesDir = storage.ownerResourcesDir(id);
  } catch {
    return;
  }
  for (const ref of listOwnerResourceMediaRefsFromMarkdown(content)) {
    if (ref.ownerId !== id) continue;
    const filePath = path.join(resourcesDir, ref.fileName);
    try {
      if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) continue;
      storage.indexOwnerResourceFile(id, {
        filePath,
        title: ref.title,
        createdBy: 'assistant',
      });
    } catch (err) {
      console.error('[okbot] index library media from markdown failed', err);
    }
  }
}

/**
 * Index http(s) URLs from assistant text into resources.jsonl as `type=url`.
 * Idempotent (normalizeResourceUrl). Skips loopback and `/v1/media/` paths.
 */
export function indexOwnerLibraryUrlsFromText(
  storage: LibraryMediaIndexStorage,
  ownerId: string,
  content: string,
): void {
  const id = (ownerId || '').trim();
  if (!id || !content) return;
  if (typeof storage.indexOwnerResourceUrl !== 'function') return;
  for (const ref of listHttpUrlsFromText(content, 20)) {
    try {
      storage.indexOwnerResourceUrl(id, {
        url: ref.href,
        title: ref.title,
        createdBy: 'assistant',
      });
    } catch (err) {
      console.error('[okbot] index library url from text failed', err);
    }
  }
}

/**
 * Persist assistant text. showThinking only affects renderer projection;
 * stripping on write used to irreversibly truncate when parseThink misfired.
 * Also rewrite legacy okbot-asset: / file://…/.okbot/…/resources/ img srcs to
 * absolute gateway `/v1/media/…` (never leave data:/file:// as the canonical form).
 * When `libraryIndex` is set, also ensure referenced resources/ media and http(s)
 * URLs appear in 资料库.
 */
export function persistAssistantContent(
  content: string,
  _showThinking: boolean,
  libraryIndex?: { ownerId: string; storage: LibraryMediaIndexStorage },
): string {
  const sealed = normalizeReplyMediaMarkdown(content);
  if (libraryIndex?.ownerId && libraryIndex.storage) {
    try {
      indexOwnerLibraryMediaFromMarkdown(
        libraryIndex.storage,
        libraryIndex.ownerId,
        sealed,
      );
    } catch (err) {
      console.error('[okbot] persistAssistantContent library index failed', err);
    }
    try {
      indexOwnerLibraryUrlsFromText(
        libraryIndex.storage,
        libraryIndex.ownerId,
        sealed,
      );
    } catch (err) {
      console.error('[okbot] persistAssistantContent url index failed', err);
    }
  }
  return sealed;
}

/** Stamp runId onto runtime events for a parallel turn (except roster/skill broadcasts). */
export function createTurnEmitter(ctx: TurnContext, turnRunId: string) {
  return (event: Parameters<TurnContext['sendRuntimeEvent']>[0]) => {
    if (
      event.type === 'skills_changed' ||
      event.type === 'sessions_changed' ||
      event.type === 'settings_changed'
    ) {
      ctx.sendRuntimeEvent(event);
      return;
    }
    if (event.type === 'turn_started') {
      ctx.sendRuntimeEvent(event);
      return;
    }
    ctx.sendRuntimeEvent({ ...event, runId: turnRunId } as typeof event);
  };
}


/** Mutable live streaming assistant bubble (1:1 turn / cold-restore). */
export type LiveAssistantState = {
  assistantId: string;
  assistantMsg: ChatMessage;
  /** Emojis placed via send_message reaction this turn (suppress emoji-only final bubble). */
  reactedEmojisThisTurn?: string[];
};

export type LiveAssistantHost = {
  ownerId: string;
  runId: string;
  showThinking: boolean;
  storage: TurnContext['storage'];
  emit: (event: Parameters<TurnContext['sendRuntimeEvent']>[0]) => void;
  /** Optional mesh follow-up stripper (noteCommitted after seal/emit). */
  noteCommitted?: (text: string) => void;
};

export async function commitLiveAssistantBubble(
  state: LiveAssistantState,
  host: LiveAssistantHost,
  opts?: { meshInterim?: boolean; logLabel?: string },
): Promise<boolean> {
  const raw = state.assistantMsg.content || '';
  if (!raw.trim()) return false;
  const sealed = persistAssistantContent(raw, host.showThinking, {
    ownerId: host.ownerId,
    storage: host.storage,
  });
  state.assistantMsg = {
    ...state.assistantMsg,
    content: sealed,
    ...(opts?.meshInterim ? { meshInterim: true } : {}),
  };
  try {
    await host.storage.upsertAssistantMessage(host.ownerId, { ...state.assistantMsg }, {
      allowRebind: false,
      runId: host.runId,
    });
  } catch (err) {
    console.error(`[okbot] ${opts?.logLabel || 'commit live assistant'} failed`, err);
  }
  host.emit({
    type: 'assistant_message',
    botId: host.ownerId,
    message: { ...state.assistantMsg },
  });
  host.noteCommitted?.(sealed);
  state.assistantId = createId('msg');
  state.assistantMsg = {
    id: state.assistantId,
    role: 'assistant',
    content: '',
    createdAt: new Date().toISOString(),
  };
  return true;
}

/**
 * When send_message already delivered this turn, leftover streamed output_text
 * is not a transcript bubble (including short acks like 「已发送。」).
 */
export function dropLeftoverFinalAfterSendMessage(
  state: LiveAssistantState,
  sentMessageThisTurn: boolean,
): void {
  if (sentMessageThisTurn) state.assistantMsg.content = '';
}

/** Where this turn's aggregate usage / trace should land. */
export type TurnUsageTraceCarrier = {
  message: ChatMessage;
  /** True when the live final is empty and we reuse the last sealed bubble. */
  fromSealed: boolean;
};

/**
 * One visible bubble per turn carries the aggregate usage and trace.
 * Prefer the live final (`output_text` fallback or a card-only row). When
 * that final is empty because `send_message` already delivered, use the last
 * sealed bubble. Earlier `send_message` rows stay without usage so the turn
 * is not counted twice.
 */
export function resolveTurnUsageTraceCarrier(
  live: LiveAssistantState,
  lastSealed: ChatMessage | null,
): TurnUsageTraceCarrier {
  if ((live.assistantMsg.content || '').trim()) {
    return { message: live.assistantMsg, fromSealed: false };
  }
  if (lastSealed) {
    return { message: lastSealed, fromSealed: true };
  }
  return { message: live.assistantMsg, fromSealed: false };
}

export type PersistTurnUsageTraceHost = {
  ownerId: string;
  runId?: string | null;
  storage: {
    upsertAssistantMessage: (
      ownerId: string,
      message: ChatMessage,
      opts?: { allowRebind?: boolean; runId?: string | null },
    ) => Promise<void>;
    patchMessage: (
      ownerId: string,
      messageId: string,
      patch: Partial<ChatMessage>,
    ) => ChatMessage | null;
  };
  emit: (event: { type: 'assistant_message'; botId: string; message: ChatMessage }) => void;
};

export type PersistTurnUsageTraceResult = {
  messageId: string;
  content: string;
  choice?: QuickChoice;
  noteCard?: NoteCardMeta;
};

/**
 * Persist usage / trace (and optional cards) onto the carrier bubble.
 * Sealed `send_message` rows are patched in place — id, createdAt, and body
 * stay unchanged; no empty live row is inserted. Live finals still upsert.
 */
export async function persistTurnUsageTrace(opts: {
  live: LiveAssistantState;
  lastSealed: ChatMessage | null;
  usage?: TokenUsage | null;
  trace?: MessageTrace | null;
  choice?: QuickChoice | null;
  noteCard?: NoteCardMeta | null;
  aborted?: boolean;
  host: PersistTurnUsageTraceHost;
}): Promise<PersistTurnUsageTraceResult> {
  const carrier = resolveTurnUsageTraceCarrier(opts.live, opts.lastSealed);
  const choice = opts.aborted ? null : opts.choice || null;
  const noteCard = opts.aborted ? null : opts.noteCard || null;

  if (!carrier.fromSealed) {
    if (opts.usage) opts.live.assistantMsg.usage = opts.usage;
    if (opts.trace) opts.live.assistantMsg.trace = opts.trace;
    if (choice) opts.live.assistantMsg.choice = choice;
    if (noteCard) opts.live.assistantMsg.noteCard = noteCard;
    const live = opts.live.assistantMsg;
    if ((live.content || '').trim() || live.noteCard || live.choice) {
      await opts.host.storage.upsertAssistantMessage(opts.host.ownerId, live, {
        runId: opts.host.runId,
      });
    }
    return {
      messageId: live.id,
      content: live.content,
      ...(live.choice ? { choice: live.choice } : {}),
      ...(live.noteCard ? { noteCard: live.noteCard } : {}),
    };
  }

  const patch: Partial<ChatMessage> = {};
  if (opts.usage) patch.usage = opts.usage;
  if (opts.trace) patch.trace = opts.trace;
  if (choice) patch.choice = choice;
  if (noteCard) patch.noteCard = noteCard;
  let sealed = carrier.message;
  if (Object.keys(patch).length > 0) {
    try {
      const patched = opts.host.storage.patchMessage(opts.host.ownerId, sealed.id, patch);
      if (patched) {
        sealed = patched;
        opts.host.emit({
          type: 'assistant_message',
          botId: opts.host.ownerId,
          message: patched,
        });
      }
    } catch (err) {
      console.error('[okbot] attach usage/trace to sealed assistant failed', err);
    }
  }
  return {
    messageId: sealed.id,
    content: sealed.content,
    ...(sealed.choice ? { choice: sealed.choice } : {}),
    ...(sealed.noteCard ? { noteCard: sealed.noteCard } : {}),
  };
}

/**
 * send_message host: persist a new bubble from tool `content`, emit to UI,
 * rotate live streaming id (allowRebind: false on emitted rows).
 * Streamed leftover is discarded, not sealed as a second bubble.
 */
export async function emitAssistantMessageBubble(
  state: LiveAssistantState,
  content: string,
  host: LiveAssistantHost,
): Promise<void> {
  const text = (content || '').trim();
  if (!text) return;

  // Visible bubbles come only from send_message content — do not promote
  // leftover live output_text into its own row.
  if ((state.assistantMsg.content || '').trim()) {
    state.assistantMsg.content = '';
  }

  const sealed = persistAssistantContent(text, host.showThinking, {
    ownerId: host.ownerId,
    storage: host.storage,
  });
  state.assistantMsg = {
    ...state.assistantMsg,
    content: sealed,
  };
  try {
    await host.storage.upsertAssistantMessage(host.ownerId, { ...state.assistantMsg }, {
      allowRebind: false,
      runId: host.runId,
    });
  } catch (err) {
    console.error('[okbot] emit assistant message failed', err);
  }
  host.emit({
    type: 'assistant_message',
    botId: host.ownerId,
    message: { ...state.assistantMsg },
  });
  host.noteCommitted?.(sealed);

  state.assistantId = createId('msg');
  state.assistantMsg = {
    id: state.assistantId,
    role: 'assistant',
    content: '',
    createdAt: new Date().toISOString(),
  };
}

/**
 * Tool-interrupt live reset (non-streaming friendly):
 * - Default: discard streamed live text (send_message is the only visible bubble).
 * - persistVisible: seal user-visible narration as its own bubble (send_message off).
 * - Think-only / empty → discard silently (never emit a blank UI row).
 */
export async function clearLiveAssistantForTools(
  state: LiveAssistantState,
  host: LiveAssistantHost,
  opts?: { persistVisible?: boolean },
): Promise<void> {
  const raw = state.assistantMsg.content || '';
  if (!raw.trim()) return;
  const visible = stripThinkContent(raw).trim();
  if (visible && opts?.persistVisible) {
    await commitLiveAssistantBubble(state, host, {
      meshInterim: true,
      logLabel: 'commit live before tools',
    });
    return;
  }
  state.assistantMsg.content = '';
}

/** Max product-language length shown on the next-reply placeholder. */
export const ASSISTANT_STATUS_MAX_CHARS = 80;

export type AssistantStatusHost = Pick<LiveAssistantHost, 'ownerId' | 'emit'> & { runId?: string };

/**
 * Emit an ephemeral next-reply placeholder (`assistant_status`).
 * Does not persist or write into the live assistant bubble.
 * Skips when the live bubble already has visible (non-think) text.
 */
export function emitAssistantStatusPlaceholder(
  state: LiveAssistantState,
  status: string,
  host: AssistantStatusHost,
): 'ok' | 'skipped_live_content' | 'empty' {
  const text = (status || '').trim().replace(/\s+/g, ' ');
  if (!text) return 'empty';
  const clipped =
    text.length > ASSISTANT_STATUS_MAX_CHARS
      ? `${text.slice(0, ASSISTANT_STATUS_MAX_CHARS)}…`
      : text;
  const visible = stripThinkContent(state.assistantMsg.content || '').trim();
  if (visible) return 'skipped_live_content';
  host.emit({
    type: 'assistant_status',
    botId: host.ownerId,
    messageId: state.assistantId,
    status: clipped,
    ...(host.runId ? { runId: host.runId } : {}),
  });
  return 'ok';
}

/** Host-emitted generic placeholder shown as soon as a 1:1 turn starts. */
export const IMMEDIATE_ASSISTANT_STATUS_ZH = '正在处理';
export const IMMEDIATE_ASSISTANT_STATUS_EN = 'Working on it';

/** Settings `language: system` falls back to Chinese, matching other gateway copy. */
export function immediateAssistantStatusText(language: LanguageCode | undefined): string {
  return language === 'en' ? IMMEDIATE_ASSISTANT_STATUS_EN : IMMEDIATE_ASSISTANT_STATUS_ZH;
}

/**
 * Host-side immediate next-reply placeholder (same surface as model `set_status`).
 * Skips when the tool is disabled, the origin is quiet, or live text already exists.
 */
export function emitImmediateAssistantStatusPlaceholder(
  state: LiveAssistantState,
  host: AssistantStatusHost,
  opts: {
    setStatusEnabled: boolean;
    quiet: boolean;
    language?: LanguageCode;
  },
): 'ok' | 'skipped_disabled' | 'skipped_quiet' | 'skipped_live_content' | 'empty' {
  if (!opts.setStatusEnabled) return 'skipped_disabled';
  if (opts.quiet) return 'skipped_quiet';
  return emitAssistantStatusPlaceholder(state, immediateAssistantStatusText(opts.language), host);
}

/** Host-emitted placeholder while a synchronous context compression blocks the main model. */
export const COMPRESSING_ASSISTANT_STATUS_ZH = '正在压缩上下文';
export const COMPRESSING_ASSISTANT_STATUS_EN = 'Compressing context';

export function compressingAssistantStatusText(language: LanguageCode | undefined): string {
  return language === 'en' ? COMPRESSING_ASSISTANT_STATUS_EN : COMPRESSING_ASSISTANT_STATUS_ZH;
}

/** Clear the ephemeral placeholder. Not a transcript row; safe at abort / empty done. */
export function clearAssistantStatusPlaceholder(
  state: LiveAssistantState,
  host: AssistantStatusHost,
): void {
  host.emit({
    type: 'assistant_status',
    botId: host.ownerId,
    messageId: state.assistantId,
    status: '',
    ...(host.runId ? { runId: host.runId } : {}),
  });
}

/**
 * Soft-steer abort keeps the last `set_status` placeholder so the replacement
 * turn can update it. Stop / successful finish still clear.
 */
export function shouldClearAssistantStatusOnTurnEnd(opts: {
  aborted: boolean;
  softSteerHandoff: boolean;
}): boolean {
  if (opts.aborted && opts.softSteerHandoff) return false;
  return true;
}
