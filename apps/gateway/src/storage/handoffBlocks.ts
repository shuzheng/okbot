import type { SessionSummary, SessionSummaryBlock } from '@okbot/shared';

export function renderHandoffBlocks(blocks: SessionSummaryBlock[]): string {
  return blocks.map((b) => `## 交接摘要 ${b.id} · ${b.createdAt}\n${b.summary}`).join('\n\n');
}

/** Deterministic lazy conversion: reads/restarts never mint a different legacy ID. */
export function withHandoffBlocks(state: SessionSummary): SessionSummary {
  if (state.blocks) return state;
  const block: SessionSummaryBlock = {
    id: `legacy:${state.coveredThroughId}`,
    createdAt: state.updatedAt,
    summary: state.summary,
    sourceRanges: [{ afterMessageId: null, throughMessageId: state.coveredThroughId }],
    lineage: [],
  };
  return { ...state, blocks: [block], archivedBlocks: [], retrievalCounts: { [block.id]: 0 } };
}

/** Counts/model bookkeeping can change during an LLM call without invalidating the fold. */
export function handoffRevision(state: SessionSummary | null): string {
  return JSON.stringify(state && [state.coveredThroughId, state.summary, state.blocks, state.archivedBlocks]);
}

export function selectHandoffMerge(state: SessionSummary): SessionSummaryBlock[] {
  const blocks = state.blocks ?? [];
  if (blocks.length < 10) return [];
  return blocks.slice().sort((a, b) =>
    ((state.retrievalCounts?.[a.id] ?? 0) - (state.retrievalCounts?.[b.id] ?? 0)) ||
    a.createdAt.localeCompare(b.createdAt) || blocks.indexOf(a) - blocks.indexOf(b),
  ).slice(0, 5);
}

/** A result in the current live tail (or an unknown/deleted endpoint) never counts. */
export function retrievedHandoffIds(state: SessionSummary, messageOrder: string[], hitIds: string[]): string[] {
  const positions = new Map(messageOrder.map((id, i) => [id, i]));
  const hits = hitIds.map((id) => positions.get(id)).filter((i): i is number => i !== undefined);
  return (state.blocks ?? []).filter((b) => b.sourceRanges.some((range) => {
    const end = positions.get(range.throughMessageId);
    const start = range.afterMessageId === null ? -1 : positions.get(range.afterMessageId);
    return end !== undefined && start !== undefined && hits.some((i) => i > start && i <= end);
  })).map((b) => b.id);
}

/** Never place the coverage boundary inside a call/result pair or an unfinished call. */
export function safeHandoffPrefix<T extends { id: string }>(
  messages: T[], rows: Array<{ id: string; item: Record<string, unknown> }>,
): T[] {
  if (!messages.length) return messages;
  const callTypes = new Set(['function_call', 'hosted_tool_call', 'computer_call', 'tool_call']);
  const resultTypes = new Set(['function_call_result', 'function_call_output', 'tool_result', 'computer_call_output', 'hosted_tool_result']);
  const positions = new Map(rows.map((r, i) => [r.id, i]));
  const calls = new Map<string, number>();
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < rows.length; i++) {
    const item = rows[i].item;
    const type = String(item.type ?? '');
    const key = String(item.call_id ?? item.tool_call_id ?? (callTypes.has(type) ? item.id ?? '' : ''));
    if (!key) continue;
    if (callTypes.has(type)) calls.set(key, i);
    if (resultTypes.has(type) && calls.has(key)) {
      pairs.push([calls.get(key)!, i]); calls.delete(key);
    }
  }
  for (const call of calls.values()) pairs.push([call, Infinity]);
  let prefix = messages;
  for (;;) {
    const boundary = positions.get(prefix.at(-1)?.id ?? '');
    if (boundary === undefined) return prefix;
    const crossing = pairs.filter(([call, result]) => call <= boundary && result > boundary);
    if (!crossing.length) return prefix;
    const before = Math.min(...crossing.map(([call]) => call));
    prefix = prefix.filter((m) => (positions.get(m.id) ?? Infinity) < before);
    if (!prefix.length) return prefix;
  }
}
