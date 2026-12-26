/**
 * Ephemeral next-reply placeholder from `set_status`.
 * Not a transcript message; never persisted. One placeholder per owner.
 */
import { t, type UiLang } from '../../i18n';

export type AssistantStatusPlaceholder = {
  messageId: string;
  status: string;
  runId?: string;
  /**
   * Desktop-local time (ms) when the currently displayed step started.
   * Kept while repeated `assistant_status` events carry the same step text;
   * reset when the step text changes. Not sent by the gateway.
   */
  startedAt?: number;
};

export type AssistantStatusEventInput = {
  type: string;
  botId: string;
  messageId?: string;
  status?: string;
  runId?: string;
  /** Visible assistant text when the event carries it (`done` / error body). */
  hasVisibleReply?: boolean;
  /** True when a `done` event is an abort (Stop / soft-steer). */
  aborted?: boolean;
  /**
   * Most recent `turn_started` runId for this owner. Events from an older
   * run must not clear a placeholder already kept or updated for the new run.
   */
  latestRunId?: string;
};

function eventIsFromStaleRun(event: AssistantStatusEventInput): boolean {
  const ev = (event.runId || '').trim();
  const latest = (event.latestRunId || '').trim();
  return Boolean(ev && latest && ev !== latest);
}

/**
 * Update per-owner placeholder state from a runtime event.
 * - `assistant_status` with text sets/updates the same placeholder.
 * - empty `status` or a real reply / turn end (`done` / `error` / visible
 *   `assistant_message`) clears it, unless the event belongs to a stale run.
 * - aborted `done` (soft-steer / Stop) does not clear; Stop still emits an
 *   empty `assistant_status` for the same run (and the composer clears locally).
 */
export function reduceAssistantStatusPlaceholders(
  prev: Record<string, AssistantStatusPlaceholder>,
  event: AssistantStatusEventInput,
  now: number = Date.now(),
): Record<string, AssistantStatusPlaceholder> {
  const ownerId = event.botId;
  const current = prev[ownerId];

  const clearIfCurrentRun = (): Record<string, AssistantStatusPlaceholder> => {
    if (!current) return prev;
    if (eventIsFromStaleRun(event)) return prev;
    const ev = (event.runId || '').trim();
    const currentRun = (current.runId || '').trim();
    const latest = (event.latestRunId || '').trim();
    // A finish/reply from the latest run must replace a leftover placeholder
    // still tagged with the aborted run after a soft-steer handoff.
    if (latest && ev && ev === latest) {
      const next = { ...prev };
      delete next[ownerId];
      return next;
    }
    // Without latestRunId (or untagged events): only clear the same run.
    if (currentRun && ev && currentRun !== ev) return prev;
    const next = { ...prev };
    delete next[ownerId];
    return next;
  };

  if (event.type === 'assistant_status') {
    const text = (event.status || '').trim();
    if (!text) return clearIfCurrentRun();
    const messageId = (event.messageId || current?.messageId || '').trim();
    if (!messageId) return prev;
    // Never inherit an older runId: a new status without runId must not be
    // cleared later by the aborted run's done / empty-status event.
    const runId = (event.runId || '').trim() || (event.latestRunId || '').trim() || undefined;
    // Elapsed-time hint: one displayed step = one status text. Repeating the
    // same text (e.g. host re-emitting "正在处理") keeps the original start;
    // a different text is a new step and restarts the clock.
    const startedAt =
      current && current.status === text && typeof current.startedAt === 'number'
        ? current.startedAt
        : now;
    const next: AssistantStatusPlaceholder = {
      messageId,
      status: text,
      ...(runId ? { runId } : {}),
      startedAt,
    };
    if (
      current &&
      current.messageId === next.messageId &&
      current.status === next.status &&
      current.runId === next.runId &&
      current.startedAt === next.startedAt
    ) {
      return prev;
    }
    return { ...prev, [ownerId]: next };
  }

  if (event.type === 'assistant_message' && event.hasVisibleReply) {
    return clearIfCurrentRun();
  }

  if (event.type === 'done' || event.type === 'error') {
    if (event.type === 'done' && event.aborted) return prev;
    return clearIfCurrentRun();
  }

  return prev;
}

/** Host-emitted generic placeholder copy (gateway may send either locale). */
const HOST_IMMEDIATE_ASSISTANT_STATUS = new Set(['正在处理', 'Working on it']);

/** Host-emitted "compressing context" placeholder copy (gateway may send either locale). */
const HOST_COMPRESSING_ASSISTANT_STATUS = new Set(['正在压缩上下文', 'Compressing context']);

/** Map host-emitted placeholder copy to the current UI language. */
export function displayAssistantStatus(lang: UiLang, status: string): string {
  const text = (status || '').trim();
  if (HOST_IMMEDIATE_ASSISTANT_STATUS.has(text)) return t(lang, 'statusWorking');
  if (HOST_COMPRESSING_ASSISTANT_STATUS.has(text)) return t(lang, 'statusCompressing');
  return text;
}

const STATUS_ELAPSED_MINUTE_MS = 60_000;

/**
 * Whole minutes the current step has been showing, or null while under 1 minute
 * (the hint is hidden until the step has run for at least 1 minute).
 * 60s → 1, 119s → 1, 120s → 2.
 */
export function statusElapsedWholeMinutes(
  startedAt: number | undefined,
  now: number,
): number | null {
  if (typeof startedAt !== 'number' || !Number.isFinite(startedAt)) return null;
  const elapsed = now - startedAt;
  if (!(elapsed >= STATUS_ELAPSED_MINUTE_MS)) return null;
  return Math.floor(elapsed / STATUS_ELAPSED_MINUTE_MS);
}

/** Delay until the elapsed-minute hint next changes (next whole-minute boundary). */
export function msUntilNextStatusElapsedChange(startedAt: number, now: number): number {
  const elapsed = Math.max(0, now - startedAt);
  const nextBoundary = (Math.floor(elapsed / STATUS_ELAPSED_MINUTE_MS) + 1) * STATUS_ELAPSED_MINUTE_MS;
  // Small slack so a timer firing a hair early does not re-read the old minute.
  return Math.max(1, nextBoundary - elapsed) + 50;
}

/** Appended hint, e.g. " · 1 分钟" / " · 2 min"; empty string while hidden. */
export function formatStatusElapsedSuffix(lang: UiLang, minutes: number | null): string {
  if (minutes == null || minutes < 1) return '';
  return ` · ${t(lang, 'statusElapsedMinutes', { n: String(minutes) })}`;
}
