import type { AgentInputItem } from '@openai/agents';
import { VISION_TURN_INSTRUCTION } from './visionTurnPrompt.js';
import {
  TASK_PROGRESS_UNFINISHED_SYNC,
  formatSessionSummarySection,
} from './instructionPrompts.js';

/** Turn-only materials that must sit after session history for prefix-cache stability. */
export type EphemeralTurnContextInput = {
  /** New-assistant onboarding guide (only while onboarding is incomplete). */
  onboardingGuide?: string;
  /** When this turn carries vision image parts. */
  hasVisionInput?: boolean;
  /** Formatted memories for this turn (already capped / selected). */
  memoriesText?: string;
  /** Rolling session handoff / summary body. */
  sessionSummary?: string;
  /** Formatted durable multi-task queue. */
  taskProgressText?: string;
  /** Soft-steer / cold-restore resume block. */
  resumeContextText?: string;
  /**
   * Extra trailing notes (e.g. squad resume of member replies).
   * Appended after the standard blocks.
   */
  extraTrailing?: string;
  /**
   * Whether the manage_task_progress tool is enabled for this run.
   * The unfinished-task sync rule tells the model to call that tool, so it is
   * only attached when the tool exists. Omitted -> treated as enabled.
   */
  taskProgressToolEnabled?: boolean;
};

/**
 * Build trailing turn context (schematic parts 9–14).
 * Not written into session history — callers append it as a separate trailing
 * item on each model request, or inline it after history in the no-session
 * instructions path.
 */
export function buildEphemeralTurnContextText(input: EphemeralTurnContextInput): string {
  const taskProgressText = input.taskProgressText?.trim() || '';
  const hasUnfinishedTasks =
    Boolean(taskProgressText) &&
    (taskProgressText.includes('[待做]') ||
      taskProgressText.includes('[进行中]') ||
      taskProgressText.includes('[阻塞]'));

  const memoriesBlock = input.memoriesText?.trim()
    ? `## 记忆（须遵守；过期项已过滤）\n\n${input.memoriesText.trim()}`
    : '';
  const summaryBlock = formatSessionSummarySection(input.sessionSummary);

  return [
    input.onboardingGuide?.trim() || '',
    input.hasVisionInput ? VISION_TURN_INSTRUCTION : '',
    memoriesBlock,
    summaryBlock,
    taskProgressText,
    hasUnfinishedTasks && input.taskProgressToolEnabled !== false
      ? TASK_PROGRESS_UNFINISHED_SYNC
      : '',
    input.resumeContextText?.trim() || '',
    input.extraTrailing?.trim() || '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

export const EPHEMERAL_TURN_CONTEXT_LEAD =
  '---\n（以下为本轮系统附加上下文，非用户输入；须遵守，但不要当作用户原话复述。）\n';

/** Marker text that identifies the request-only ephemeral context item. */
const EPHEMERAL_MARKER = '以下为本轮系统附加上下文';

function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      if (typeof part === 'string') return part;
      if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') {
        return (part as { text: string }).text;
      }
      return '';
    })
    .join('');
}

/**
 * True for the request-only ephemeral context item (Chat Completions
 * `role: 'user'` or Responses `type: 'message', role: 'user'` shape).
 * Used to tell it apart from the real user message of the current turn.
 */
export function isEphemeralTurnContextItem(item: unknown): boolean {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
  const rec = item as { role?: unknown; content?: unknown };
  if (rec.role !== 'user') return false;
  return contentText(rec.content).includes(EPHEMERAL_MARKER);
}

/** True for a real user message (not the ephemeral context item). */
function isRealUserItem(item: unknown): boolean {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
  return (item as { role?: unknown }).role === 'user' && !isEphemeralTurnContextItem(item);
}

/**
 * Per-session trailing text for the current run.
 * Keyed by the Session object so the model wrapper created with that session
 * can insert it into every model request, including tool-loop follow-ups.
 */
const sessionEphemeralTail = new WeakMap<object, string>();

/** Remember (or clear) the trailing ephemeral text for this session's model requests. */
export function setSessionEphemeralTail(session: object, text: string): void {
  const trimmed = text.trim();
  if (!trimmed) {
    sessionEphemeralTail.delete(session);
    return;
  }
  sessionEphemeralTail.set(session, trimmed);
}

export function getSessionEphemeralTail(session: object): string {
  return sessionEphemeralTail.get(session) ?? '';
}

export function buildEphemeralTurnContextItem(ephemeralText: string): {
  role: 'user';
  content: string;
} {
  return {
    role: 'user',
    content: `${EPHEMERAL_TURN_CONTEXT_LEAD}${ephemeralText.trim()}`,
  };
}

/**
 * Return a model input with the ephemeral context inserted right after the
 * last real user message, i.e. before this turn's assistant / tool_call / tool
 * (or function_call / function_call_output) items.
 *
 * - Fresh turn `[..., user(N)]` -> `[..., user(N), ephemeral]` (still the end).
 * - Tool continuation `[..., user(N), assistant(tool_calls), tool]`
 *   -> `[..., user(N), ephemeral, assistant(tool_calls), tool]`.
 *
 * So the prefix stays identical across tool steps of one turn, the sequence
 * keeps `user -> assistant(tool_calls) -> tool`, and reasoning_content
 * backfill still sees the real user message as the turn start.
 * No user item at all -> appended at the end.
 * Does not mutate the input array or its items, so session persistence — which
 * tracks the SDK's own input objects — never sees this item.
 */
export function appendEphemeralTurnContextToModelInput(
  input: string | AgentInputItem[],
  ephemeralText: string,
): string | AgentInputItem[] {
  const trimmed = ephemeralText.trim();
  if (!trimmed) return input;
  const tail = buildEphemeralTurnContextItem(trimmed) as AgentInputItem;
  if (typeof input === 'string') {
    const items: AgentInputItem[] = input
      ? ([{ role: 'user', content: input }] as AgentInputItem[])
      : [];
    return [...items, tail];
  }
  if (!Array.isArray(input)) return input;
  let lastUser = -1;
  for (let i = 0; i < input.length; i++) {
    if (isRealUserItem(input[i])) lastUser = i;
  }
  if (lastUser < 0) return [...input, tail];
  return [...input.slice(0, lastUser + 1), tail, ...input.slice(lastUser + 1)];
}

type ModelLike = {
  getResponse(request: { input: string | AgentInputItem[] }): Promise<unknown>;
  getStreamedResponse(request: { input: string | AgentInputItem[] }): AsyncIterable<unknown>;
};

/**
 * Wrap a model so each request carries this session's ephemeral context right
 * after the current turn's real user message.
 * The SDK builds and persists session history before calling the model, and the
 * wire body is produced inside the model, so the extra item is request-only.
 */
export function wrapModelWithSessionEphemeralTail<T extends ModelLike>(
  model: T,
  session: object,
): T {
  const withTail = <R extends { input: string | AgentInputItem[] }>(request: R): R => {
    const text = getSessionEphemeralTail(session);
    if (!text) return request;
    return {
      ...request,
      input: appendEphemeralTurnContextToModelInput(request.input, text),
    };
  };
  return new Proxy(model, {
    get(target, key) {
      if (key === 'getResponse') {
        return (request: { input: string | AgentInputItem[] }) =>
          target.getResponse(withTail(request));
      }
      if (key === 'getStreamedResponse') {
        return (request: { input: string | AgentInputItem[] }) =>
          target.getStreamedResponse(withTail(request));
      }
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
