import { createContextUsageEvent, CONTEXT_USAGE_MAX_EVENTS } from './contextUsageStore';
import { randomUUID } from 'node:crypto';
import { renderHandoffBlocks, safeHandoffPrefix, selectHandoffMerge, withHandoffBlocks } from './handoffBlocks';
import {
  messagesAfterCoverage,
  normalizeContextCompression,
  uncoveredOlderMessages,
  type ChatMessage,
  type ContextCompressionSettings,
  type ResolvedModelConfig,
  type SessionSummary,
  type SessionSummaryBlock,
} from '@okbot/shared';
import {
  buildModelSessionId,
  compressSessionHistory,
  detectTopicChange,
  ContextWindowExceededError,
  estimatePackedSessionTokens,
  omitOldestToolResultsUntilFit,
  rowsForPriorBudget,
  type BudgetSessionRow,
  type SessionHistoryCompressResult,
} from '@okbot/agent';

export type SessionSummaryStore = {
  readSessionSummary(ownerId: string): SessionSummary | null;
  writeSessionSummary(ownerId: string, entry: SessionSummary, expected?: SessionSummary | null): void;
};

export type SessionCompressForceMode = 'compress' | 'newTopic';

type CompressImpl = (input: {
  model: ResolvedModelConfig;
  previousSummary?: string | null;
  handoffMode?: 'incremental' | 'merge';
  deltaMessages: ChatMessage[];
  signal?: AbortSignal;
  summaryMaxChars?: number;
  sessionRows?: Array<{ id: string; item: Record<string, unknown> }>;
  sessionId?: string;
}) => Promise<SessionHistoryCompressResult>;

type TopicDetectImpl = (input: {
  model: ResolvedModelConfig;
  sessionSummary?: string | null;
  recentMessages: ChatMessage[];
  newUserText: string;
  signal?: AbortSignal;
  sessionId?: string;
}) => Promise<boolean>;

/**
 * On send: optionally classify topic change.
 * A new topic forces `newTopic` (keep=0: summary + new message only).
 * Same topic returns undefined so the ratio path keeps the recent buffer.
 * Classify failure → undefined (fail open).
 */
export async function resolveTopicCompressForce(input: {
  model: ResolvedModelConfig;
  contextCompression: ContextCompressionSettings | unknown;
  prior: ChatMessage[];
  sessionSummary: string | null | undefined;
  coveredThroughId: string | null | undefined;
  newUserText: string;
  signal?: AbortSignal;
  /** Test seam. Defaults to detectTopicChange. */
  detect?: TopicDetectImpl;
  /** Owner (bot/squad) id; when set, the classify call carries x-session-id okbot:<ownerId>. */
  ownerId?: string;
}): Promise<SessionCompressForceMode | undefined> {
  const cc = normalizeContextCompression(input.contextCompression);
  if (!cc.autoTopicCompress) return undefined;
  const liveBuffer = messagesAfterCoverage(input.prior, input.coveredThroughId);
  // Nothing useful to fold → skip the classify call (same as force compress noop).
  if (liveBuffer.length <= cc.keepRecentMin) return undefined;
  const detect = input.detect ?? detectTopicChange;
  const isNew = await detect({
    model: input.model,
    sessionSummary: input.sessionSummary,
    recentMessages: liveBuffer,
    newUserText: input.newUserText,
    signal: input.signal,
    sessionId: buildModelSessionId(input.ownerId),
  });
  return isNew ? 'newTopic' : undefined;
}

/**
 * When the resolved model for this turn differs from the last recorded key,
 * force one Summary+Buffer compress (keep recent buffer). First observation
 * (no last key) returns undefined — caller should seed lastEffectiveModel
 * without compressing so we do not spam on cold sessions.
 */
export function resolveModelChangeCompressForce(input: {
  lastEffectiveModel: string | null | undefined;
  nextEffectiveModel: string;
}): SessionCompressForceMode | undefined {
  const next = (input.nextEffectiveModel || '').trim();
  if (!next) return undefined;
  const last = (input.lastEffectiveModel || '').trim();
  if (!last) return undefined;
  return last === next ? undefined : 'compress';
}

/**
 * Combine topic + model-change force modes. `newTopic` wins (keep=0).
 */
export function mergeCompressForce(
  ...modes: Array<SessionCompressForceMode | undefined>
): SessionCompressForceMode | undefined {
  if (modes.some((m) => m === 'newTopic')) return 'newTopic';
  if (modes.some((m) => m === 'compress')) return 'compress';
  return undefined;
}

function rowsFromPrior(prior: ChatMessage[]): BudgetSessionRow[] {
  return prior.map((m) => ({
    id: m.id,
    item: { type: 'message', role: m.role, content: m.content || '' },
  }));
}

/**
 * Summary+Buffer for any chat owner (bot or squad). Advances coveredThroughId
 * only through items the summarizer actually read. Does not trim session.jsonl.
 *
 * `force`:
 * - compress — one pass now, bypass ratio; keep recent buffer per settings
 * - newTopic — one pass covering all prior into summary (keep=0) so the next
 *   model turn sees summary + new user text only; UI transcript unchanged
 *
 * Auto send path: token estimate uses the live tail that will be sent, including
 * tool arguments and tool results. If still over budget after one compress, keep
 * shrinks down to 0 (not floored at keepRecentMin). Oldest tool results in the
 * remaining tail are dropped next. `enforceBudget` then fails the turn instead
 * of sending an over-long request.
 */
async function ensureSessionCompressedImpl(input: {
  storage: SessionSummaryStore;
  ownerId: string;
  model: ResolvedModelConfig;
  contextCompression: ContextCompressionSettings | unknown;
  /** Non-history material (agents, roster, current user text, …). */
  staticText: string;
  /** Prior UI messages excluding the just-appended user turn. */
  prior: ChatMessage[];
  /**
   * Full session rows (message + tool). When omitted, prior message bodies are used
   * and tool payloads are not visible to the estimate.
   */
  sessionRows?: BudgetSessionRow[];
  signal?: AbortSignal;
  force?: SessionCompressForceMode;
  /** When true (send path), refuse to return if the packed prompt is still over budget. */
  enforceBudget?: boolean;
  /**
   * After a successful compress that advanced coverage: run LLM memory extraction on the
   * delta that left the live window (before it exists only as summary prose).
   * No programmatic scraping of 约定/决定 — model owns write + dedup via refreshMemories.
   */
  onHistoryFolded?: (info: {
    deltaMessages: ChatMessage[];
    summary: string;
  }) => void | Promise<void>;
  /** Test seam. Defaults to compressSessionHistory. */
  compress?: CompressImpl;
  /**
   * Called once, right before this pass starts the summarizer LLM work (auto ratio,
   * forced, or newTopic). Not called when the pass is a no-op. Hosts use it to show a
   * "compressing" placeholder while compression blocks the main model turn.
   * Callback errors are swallowed and never fail compression.
   */
  onCompressStart?: (info: { force?: SessionCompressForceMode }) => void;
}): Promise<{
  sessionSummary: string;
  summaryState: SessionSummary | null;
  didCompress: boolean;
  /** Tool-result record ids to hide from the model-facing session tail. */
  omitRecordIds: string[];
}> {
  const cc = normalizeContextCompression(input.contextCompression);
  const threshold = Math.floor(input.model.contextWindow * cc.ratio);
  const safetyFactor = cc.estimateSafetyFactor;
  const compressFn = input.compress ?? compressSessionHistory;
  const allRows = input.sessionRows?.length ? input.sessionRows : rowsFromPrior(input.prior);

  let summaryState = input.storage.readSessionSummary(input.ownerId);
  if (summaryState) summaryState = withHandoffBlocks(summaryState);
  let sessionSummary = summaryState?.summary?.trim() || '';
  let didCompress = false;
  const expected = summaryState;
  let stagedIncrement: SessionSummaryBlock | undefined;

  const budgetRows = () =>
    rowsForPriorBudget(allRows, input.prior, summaryState?.coveredThroughId);
  const packedEstimate = () =>
    estimatePackedSessionTokens(input.staticText, sessionSummary, budgetRows());
  /** Local heuristic scaled to better match provider billed usage before threshold checks. */
  const effectiveEstimate = (raw: number) => Math.floor(raw * safetyFactor);

  // Model-facing tail only (matches createSessionStore afterMessageId filter).
  const liveBuffer = messagesAfterCoverage(input.prior, summaryState?.coveredThroughId);
  let estimated = packedEstimate();
  const tokensBeforeCompression = effectiveEstimate(estimated);

  const autoTrigger =
    !input.force && effectiveEstimate(estimated) >= threshold &&
    (liveBuffer.length > 0 || (summaryState?.blocks?.length ?? 0) >= 10);
  const forceTrigger =
    input.force === 'newTopic'
      ? liveBuffer.length >= 1 || (summaryState?.blocks?.length ?? 0) >= 10
      : input.force === 'compress'
        ? liveBuffer.length > cc.keepRecentMin || (summaryState?.blocks?.length ?? 0) >= 10
        : false;

  /** Deltas folded this pass (for memory extraction at compress time). */
  const foldedDeltas: ChatMessage[] = [];

  if (autoTrigger || forceTrigger) {
    if (input.onCompressStart) {
      try {
        input.onCompressStart({ ...(input.force ? { force: input.force } : {}) });
      } catch (err) {
        console.error('[okbot] onCompressStart failed', err);
      }
    }
    let keep: number;
    /** Messages we may fold into the summary this pass. */
    let workset: ChatMessage[];
    if (input.force === 'newTopic') {
      // New topic folds all *uncovered* prior; existing handoff blocks are never re-read.
      keep = 0;
      workset = liveBuffer.slice();
    } else {
      // Auto / manual compress: only the yet-uncovered live buffer.
      workset = liveBuffer.slice();
      keep = Math.min(cc.keepRecentMax, Math.max(0, workset.length - 1));
      keep = Math.max(cc.keepRecentMin, keep);
      if (keep >= workset.length) keep = Math.max(0, workset.length - 1);
    }

    // Stage the optional merge and entire increment together. An abort, model failure,
    // or rejected compare-and-swap leaves the last durable snapshot untouched.
    let pendingMerge = true;
    const mergeOldBlocks = async () => {
      if (!pendingMerge) return false;
      pendingMerge = false;
      if (!summaryState) return false;
      const selected = selectHandoffMerge(summaryState);
      if (!selected.length) return false;
      const mergeMessages: ChatMessage[] = selected.map((b) => ({
        id: b.id, role: 'user', content: b.summary, createdAt: b.createdAt,
      }));
      const merged = await compressFn({
        model: input.model, handoffMode: 'merge', deltaMessages: mergeMessages,
        signal: input.signal, summaryMaxChars: cc.summaryMaxChars,
        sessionId: buildModelSessionId(input.ownerId),
      });
      if (!merged.summary.trim() || merged.consumedThroughId !== selected.at(-1)!.id) {
        throw new Error('session_merge_incomplete');
      }
      const ids = new Set(selected.map((b) => b.id));
      const block: SessionSummaryBlock = {
        id: randomUUID(), createdAt: new Date().toISOString(), summary: merged.summary,
        sourceRanges: selected.flatMap((b) => b.sourceRanges),
        lineage: [...new Set(selected.flatMap((b) => [b.id, ...b.lineage]))],
      };
      const blocks = summaryState.blocks!.filter((b) => !ids.has(b.id));
      // Append merged block at the end so earlier handoff prefix stays cache-stable.
      blocks.push(block);
      summaryState = {
        ...summaryState, blocks, summary: renderHandoffBlocks(blocks),
        archivedBlocks: [...(summaryState.archivedBlocks ?? []), ...selected],
        retrievalCounts: { ...summaryState.retrievalCounts, [block.id]: 0 },
        updatedAt: block.createdAt,
      };
      return true;
    };

    for (;;) {
      const older = safeHandoffPrefix(keep === 0 ? workset.slice() : workset.slice(0, -keep), allRows);

      try {
        const merged = await mergeOldBlocks();
        const deltaMessages = uncoveredOlderMessages(older, summaryState?.coveredThroughId);
        if (deltaMessages.length) {
          const compressed = await compressFn({
            model: input.model,
            // Never feed the existing handoff back into the incremental summarizer.
            handoffMode: 'incremental',
            previousSummary: stagedIncrement?.summary,
            deltaMessages, signal: input.signal, summaryMaxChars: cc.summaryMaxChars,
            sessionRows: input.sessionRows,
            sessionId: buildModelSessionId(input.ownerId),
          });
          const tipIdx = deltaMessages.findIndex((m) => m.id === compressed.consumedThroughId);
          if (tipIdx < 0 || !compressed.summary.trim()) throw new Error('session_increment_incomplete');
          if (safeHandoffPrefix(deltaMessages.slice(0, tipIdx + 1), allRows).length !== tipIdx + 1) {
            throw new Error('session_increment_unsafe_tool_boundary');
          }
          const tip = deltaMessages[tipIdx].id;
          const block: SessionSummaryBlock = {
            id: stagedIncrement?.id ?? randomUUID(),
            createdAt: stagedIncrement?.createdAt ?? new Date().toISOString(), summary: compressed.summary,
            sourceRanges: [{ afterMessageId: expected?.coveredThroughId ?? null, throughMessageId: tip }],
            lineage: [],
          };
          const blocks = [...(summaryState?.blocks ?? []).filter((b) => b.id !== stagedIncrement?.id), block];
          stagedIncrement = block;
          summaryState = {
            ...summaryState, blocks, summary: renderHandoffBlocks(blocks), coveredThroughId: tip,
            updatedAt: block.createdAt,
            retrievalCounts: { ...summaryState?.retrievalCounts, [block.id]: 0 },
          };
          didCompress = true;
          sessionSummary = summaryState.summary;
          foldedDeltas.push(...deltaMessages.slice(0, tipIdx + 1));
        } else if (merged) {
          didCompress = true;
          sessionSummary = summaryState!.summary;
        }
      } catch (err) {
        console.error('[okbot] session compress failed', err);
        summaryState = input.storage.readSessionSummary(input.ownerId);
        if (summaryState) summaryState = withHandoffBlocks(summaryState);
        didCompress = false;
        foldedDeltas.length = 0;
        sessionSummary = summaryState?.summary?.trim() || '';
        // Do not append around a failed merge or retry a failed model call in this pass.
        if (input.force) throw err;
        break;
      }

      // Forced manual pass: one shot (no ratio-driven keep shrinking).
      if (input.force) break;

      estimated = packedEstimate();
      if (effectiveEstimate(estimated) < threshold || keep <= 0) break;

      // Still over budget: do not stop at keepRecentMin. Halve, then 0.
      const nextKeep = Math.floor(keep / 2);
      if (nextKeep >= keep) break;
      keep = nextKeep;
    }
  }

  let omitRecordIds: string[] = [];
  if (input.enforceBudget) {
    estimated = packedEstimate();
    // omitOldestToolResultsUntilFit compares raw estimate to threshold; pass a
    // lowered target so calibrated (raw × factor) fits the real threshold.
    const omitTarget = Math.max(1, Math.floor(threshold / safetyFactor));
    if (effectiveEstimate(estimated) >= threshold) {
      const dropped = omitOldestToolResultsUntilFit({
        staticText: input.staticText,
        summary: sessionSummary,
        rows: budgetRows(),
        threshold: omitTarget,
      });
      omitRecordIds = dropped.omitRecordIds;
      estimated = estimatePackedSessionTokens(input.staticText, sessionSummary, dropped.rows);
    }
    if (effectiveEstimate(estimated) >= threshold) throw new ContextWindowExceededError();
  }

  if (didCompress && summaryState) {
    if (input.signal?.aborted) throw new Error('session_compress_aborted');
    const compressionEvent = createContextUsageEvent({
      kind: 'compression', at: new Date().toISOString(), model: input.model.model,
      limit: input.model.contextWindow, source: 'estimate', before: tokensBeforeCompression,
      after: effectiveEstimate(estimatePackedSessionTokens(
        input.staticText, sessionSummary, budgetRows().filter((row) => !omitRecordIds.includes(row.id)),
      )),
      reason: input.force === 'newTopic' ? 'newTopic' : input.force ? 'forced' : 'ratio',
    });
    summaryState = {
      ...summaryState,
      contextCompressionEvents: [...(summaryState.contextCompressionEvents ?? []), compressionEvent].slice(-CONTEXT_USAGE_MAX_EVENTS),
    };
    input.storage.writeSessionSummary(input.ownerId, summaryState, expected);
    summaryState = input.storage.readSessionSummary(input.ownerId) ?? summaryState;
    sessionSummary = summaryState.summary;
  }

  if (foldedDeltas.length && didCompress && input.onHistoryFolded && sessionSummary.trim()) {
    try {
      await input.onHistoryFolded({
        deltaMessages: foldedDeltas,
        summary: sessionSummary,
      });
    } catch (err) {
      console.error('[okbot] compress-time memory extract failed', err);
    }
  }

  return { sessionSummary, summaryState, didCompress, omitRecordIds };
}

/** Serialize compressions only; synchronous retrieval RMWs remain live during LLM calls. */
const compressionQueues = new WeakMap<SessionSummaryStore, Map<string, Promise<unknown>>>();
export async function ensureSessionCompressed(input: Parameters<typeof ensureSessionCompressedImpl>[0]) {
  let owners = compressionQueues.get(input.storage);
  if (!owners) { owners = new Map(); compressionQueues.set(input.storage, owners); }
  const previous = owners.get(input.ownerId) ?? Promise.resolve();
  const operation = previous.catch(() => {}).then(() => ensureSessionCompressedImpl(input));
  owners.set(input.ownerId, operation);
  try { return await operation; }
  finally { if (owners.get(input.ownerId) === operation) owners.delete(input.ownerId); }
}
