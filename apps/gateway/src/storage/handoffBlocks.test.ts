import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ChatMessage, ResolvedModelConfig, SessionSummary, SessionSummaryBlock } from '@okbot/shared';
import { DEFAULT_CONTEXT_COMPRESSION } from '@okbot/shared';
import { FileStorage } from './FileStorage';
import { ensureSessionCompressed } from './sessionCompression';
import { historySearchForOwner } from '../ipc/historySearchTool';
import { renderHandoffBlocks, safeHandoffPrefix, selectHandoffMerge, withHandoffBlocks } from './handoffBlocks';

const model: ResolvedModelConfig = {
  baseURL: 'http://example.invalid/v1', apiKey: 'test', apiFormat: 'chat_completions',
  model: 'test', contextWindow: 100_000, maxTokens: null, showThinking: false,
};
const message = (i: number): ChatMessage => ({
  id: `m${i}`, role: i % 2 ? 'assistant' : 'user', content: `original-keyword row ${i}`,
  createdAt: `2026-01-01T00:${String(i).padStart(2, '0')}:00.000Z`,
});
const roots: string[] = [];
function fixture(count = 0) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'okbot-handoff-'));
  roots.push(root);
  const storage = new FileStorage(root);
  const bot = storage.createBot({ name: 'Handoff' });
  const prior = Array.from({ length: 18 }, (_, i) => message(i));
  for (const m of prior) storage.appendMessage(bot.id, m);
  const blocks: SessionSummaryBlock[] = Array.from({ length: count }, (_, i) => ({
    id: `b${i}`, createdAt: prior[i].createdAt, summary: `目标：block-${i}`,
    sourceRanges: [{ afterMessageId: i ? prior[i - 1].id : null, throughMessageId: prior[i].id }],
    lineage: [],
  }));
  if (count) storage.writeSessionSummary(bot.id, {
    summary: renderHandoffBlocks(blocks), coveredThroughId: prior[count - 1].id,
    updatedAt: prior[count - 1].createdAt, blocks, archivedBlocks: [],
    retrievalCounts: Object.fromEntries(blocks.map((b) => [b.id, 0])),
  });
  const input = {
    storage, ownerId: bot.id, model, contextCompression: DEFAULT_CONTEXT_COMPRESSION,
    staticText: '', prior, force: 'newTopic' as const,
  };
  return { root, storage, bot, prior, blocks, input };
}
type Compress = NonNullable<Parameters<typeof ensureSessionCompressed>[0]['compress']>;
const compress: Compress = async (input) => ({
  summary: `目标：${input.handoffMode} result`, consumedThroughId: input.deltaMessages.at(-1)?.id ?? null,
});

try {
  // Append-only: nine old blocks are byte-for-byte stable, including IDs and time.
  {
    const f = fixture(9);
    // The combined handoff can exceed one block's cap without truncating old blocks.
    f.blocks[0].summary += 'x'.repeat(4000);
    const seeded = f.storage.readSessionSummary(f.bot.id)!;
    f.storage.writeSessionSummary(f.bot.id, { ...seeded, blocks: f.blocks, summary: renderHandoffBlocks(f.blocks) });
    let calls = 0;
    const result = await ensureSessionCompressed({ ...f.input, compress: async (i) => {
      calls++;
      assert.equal(i.handoffMode, 'incremental');
      assert.equal(i.previousSummary, undefined);
      assert.deepEqual(i.deltaMessages.map((m) => m.id), f.prior.slice(9).map((m) => m.id));
      return compress(i);
    } });
    assert.equal(calls, 1);
    assert.equal(result.summaryState?.blocks?.length, 10);
    assert.deepEqual(result.summaryState?.blocks?.slice(0, 9), f.blocks);
    assert.equal(result.summaryState?.retrievalCounts?.[result.summaryState.blocks[9].id], 0);
  }
  // Ten -> six -> seven; count first, age for ties; merge never reads delta/other blocks.
  {
    const f = fixture(10);
    const state = f.storage.readSessionSummary(f.bot.id)!;
    state.retrievalCounts = { ...state.retrievalCounts, b0: 5, b1: 3 };
    f.storage.writeSessionSummary(f.bot.id, state);
    // Explicit metadata updates use the retrieval API, not stale summary writes.
    f.storage.recordSummaryRetrieval(f.bot.id, ['m0']);
    f.storage.recordSummaryRetrieval(f.bot.id, ['m1']);
    const before = f.storage.readSessionSummary(f.bot.id)!;
    assert.deepEqual(selectHandoffMerge(before).map((b) => b.id), ['b2', 'b3', 'b4', 'b5', 'b6']);
    assert.deepEqual(selectHandoffMerge({ ...before, blocks: before.blocks!.slice().reverse() }).map((b) => b.id), ['b2', 'b3', 'b4', 'b5', 'b6']);
    const modes: string[] = [];
    const result = await ensureSessionCompressed({ ...f.input, compress: async (i) => {
      modes.push(i.handoffMode!);
      if (i.handoffMode === 'merge') {
        assert.deepEqual(i.deltaMessages.map((m) => m.id), ['b2', 'b3', 'b4', 'b5', 'b6']);
        assert.equal(i.sessionRows, undefined);
      } else assert.equal(i.previousSummary, undefined);
      return compress(i);
    } });
    assert.deepEqual(modes, ['merge', 'incremental']);
    const after = result.summaryState!;
    assert.equal(after.blocks?.length, 7);
    assert.deepEqual(after.archivedBlocks?.map((b) => b.id), ['b2', 'b3', 'b4', 'b5', 'b6']);
    assert.equal(after.retrievalCounts?.b2, 0);
    // Merged block is appended after the blocks that were already there, so that prefix stays stable.
    // A later incremental block may follow the merged block.
    assert.deepEqual(after.blocks?.slice(0, 5), f.blocks.filter((b) => ['b0','b1','b7','b8','b9'].includes(b.id)));
    const merged = after.blocks!.find((b) => b.lineage.includes('b2'))!;
    assert.equal(after.blocks!.indexOf(merged), 5);
    assert.deepEqual(merged.lineage, ['b2','b3','b4','b5','b6']);
    assert.equal(merged.sourceRanges.length, 5);
    assert.equal(after.retrievalCounts?.[merged.id], 0);
    // Real search returns old original text after merging; each active block +1 at most.
    const oldContent = fs.readFileSync(path.join(f.root, 'data', f.bot.id, 'session.jsonl'), 'utf8');
    const text = await historySearchForOwner(f.storage, f.bot.id)('original-keyword', 40);
    assert.match(text, /row 2/);
    const counted = f.storage.readSessionSummary(f.bot.id)!;
    assert.equal(counted.retrievalCounts?.[merged.id], 1);
    assert.equal(counted.retrievalCounts?.b2, 0, 'archived count is frozen');
    assert.equal(counted.summary, after.summary, 'metadata changes do not alter injected bytes');
    assert.equal(fs.readFileSync(path.join(f.root, 'data', f.bot.id, 'session.jsonl'), 'utf8'), oldContent);
    const restarted = new FileStorage(f.root);
    assert.deepEqual(restarted.readSessionSummary(f.bot.id), counted);
    let calls = 0;
    await ensureSessionCompressed({ ...f.input, storage: restarted, compress: async (i) => { calls++; return compress(i); } });
    assert.equal(calls, 0, 'restart never folds the covered span again');
  }
  // No increment still permits merge, but creates no empty increment.
  {
    const f = fixture(10);
    const seeded = f.storage.readSessionSummary(f.bot.id)!;
    seeded.blocks![0].lineage = ['ancestor'];
    f.storage.writeSessionSummary(f.bot.id, seeded);
    const result = await ensureSessionCompressed({ ...f.input, prior: f.prior.slice(0, 10), compress });
    assert.ok(result.summaryState?.blocks?.some((b) => b.lineage.includes('ancestor')));
    assert.equal(result.summaryState?.blocks?.length, 6);
    assert.equal(result.summaryState?.coveredThroughId, 'm9');
    const second = await ensureSessionCompressed({ ...f.input, prior: f.prior.slice(0, 10), compress });
    assert.equal(second.didCompress, false);
  }
  // Near-tail hits, duplicate hits, empty hits and rejected searches do not inflate counts.
  {
    const f = fixture(2);
    f.storage.recordSummaryRetrieval(f.bot.id, ['m0', 'm0', 'm1', 'm15', 'missing']);
    let state = f.storage.readSessionSummary(f.bot.id)!;
    assert.deepEqual(state.retrievalCounts, { b0: 1, b1: 1 });
    const before = state.summary;
    await historySearchForOwner(f.storage, f.bot.id)('not-present', 10);
    const bad = Object.create(f.storage) as FileStorage;
    bad.searchMessagesForOwner = async () => { throw new Error('search failed'); };
    await assert.rejects(historySearchForOwner(bad, f.bot.id)('x', 10), /search failed/);
    state = f.storage.readSessionSummary(f.bot.id)!;
    assert.equal(state.summary, before);
    assert.deepEqual(state.retrievalCounts, { b0: 1, b1: 1 });
  }
  // Concurrent retrieval/model bookkeeping during an LLM call survives the atomic fold.
  {
    const f = fixture(10);
    const result = await ensureSessionCompressed({ ...f.input, compress: async (i) => {
      f.storage.recordSummaryRetrieval(f.bot.id, ['m2', 'm2']);
      f.storage.writeLastEffectiveModel(f.bot.id, 'http://example.invalid\ntest-next');
      return compress(i);
    } });
    assert.equal(result.summaryState?.retrievalCounts?.b2, 2);
    assert.equal(result.summaryState?.lastEffectiveModel, 'http://example.invalid\ntest-next');
    assert.equal(result.summaryState?.blocks?.length, 7);
  }
  // An LLM failure/abort after merge, or a concurrent replacement, publishes no staged data.
  for (const kind of ['failure', 'abort', 'conflict'] as const) {
    const f = fixture(10);
    const before = f.storage.readSessionSummary(f.bot.id)!;
    const controller = new AbortController();
    await assert.rejects(ensureSessionCompressed({ ...f.input, signal: controller.signal, compress: async (i) => {
      if (i.handoffMode === 'incremental') {
        if (kind === 'failure') throw new Error('model failed');
        if (kind === 'abort') controller.abort();
        if (kind === 'conflict') f.storage.writeSessionSummary(f.bot.id, { ...before, summary: 'replacement' });
      }
      return compress(i);
    } }));
    const after = f.storage.readSessionSummary(f.bot.id)!;
    assert.deepEqual(after.blocks, before.blocks);
    assert.deepEqual(after.archivedBlocks, []);
    assert.equal(after.coveredThroughId, before.coveredThroughId);
  }
  // A failed atomic rename leaves the old block/count snapshot readable after restart.
  {
    const f = fixture(10);
    const file = path.join(f.root, 'data', f.bot.id, 'session-summary.json');
    const bytes = fs.readFileSync(file, 'utf8');
    const rename = fs.renameSync;
    fs.renameSync = ((from, to) => {
      if (String(to) === file) throw new Error('injected rename failure');
      return rename(from, to);
    }) as typeof fs.renameSync;
    try {
      await assert.rejects(ensureSessionCompressed({ ...f.input, compress }), /injected rename failure/);
    } finally { fs.renameSync = rename; }
    assert.equal(fs.readFileSync(file, 'utf8'), bytes);
    assert.equal(new FileStorage(f.root).readSessionSummary(f.bot.id)?.blocks?.length, 10);
  }
  // Coverage cannot split paired tool items or cross an unfinished tool call.
  {
    const f = fixture();
    const rows = [
      { id: 'm0', item: { type: 'message', role: 'user', content: 'a' } },
      { id: 'call', item: { type: 'function_call', call_id: 'c', name: 'read', arguments: '{}' } },
      { id: 'm1', item: { type: 'message', role: 'assistant', content: 'working' } },
      { id: 'result', item: { type: 'function_call_output', call_id: 'c', output: 'done' } },
      { id: 'm2', item: { type: 'message', role: 'assistant', content: 'complete' } },
      { id: 'm3', item: { type: 'message', role: 'user', content: 'next' } },
    ];
    assert.deepEqual(safeHandoffPrefix(f.prior.slice(0, 2), rows).map((m) => m.id), ['m0']);
    assert.deepEqual(safeHandoffPrefix(f.prior.slice(0, 3), rows).map((m) => m.id), ['m0', 'm1', 'm2']);
    const unfinished = rows.filter((r) => r.id !== 'result');
    assert.deepEqual(safeHandoffPrefix(f.prior.slice(0, 3), unfinished).map((m) => m.id), ['m0']);
    const result = await ensureSessionCompressed({
      ...f.input, force: 'compress', prior: f.prior.slice(0, 4), sessionRows: rows,
      contextCompression: { ...DEFAULT_CONTEXT_COMPRESSION, keepRecentMin: 1, keepRecentMax: 2 },
      compress: async (i) => {
        assert.deepEqual(i.deltaMessages.map((m) => m.id), ['m0']);
        return compress(i);
      },
    });
    assert.equal(result.summaryState?.coveredThroughId, 'm0');
    // A partially successful model call that stopped inside the pair is rejected too.
    const other = fixture();
    await assert.rejects(ensureSessionCompressed({
      ...other.input, prior: other.prior.slice(0, 4), sessionRows: rows,
      compress: async () => ({ summary: '目标：partial', consumedThroughId: 'm1' }),
    }), /unsafe_tool_boundary/);
    assert.equal(other.storage.readSessionSummary(other.bot.id), null);
  }
  // Per-owner queue avoids two concurrent compressions folding the same segment.
  {
    const f = fixture(1);
    let calls = 0;
    const run = () => ensureSessionCompressed({ ...f.input, compress: async (i) => {
      calls++; await Promise.resolve(); return compress(i);
    } });
    await Promise.all([run(), run()]);
    assert.equal(calls, 1);
    assert.equal(f.storage.readSessionSummary(f.bot.id)?.blocks?.length, 2);
  }
  // Legacy handoff is restored losslessly as one deterministic block; model updates retain it.
  {
    const f = fixture();
    const file = path.join(f.root, 'data', f.bot.id, 'session-summary.json');
    const legacy: SessionSummary = { summary: '目标：legacy original', coveredThroughId: 'm2', updatedAt: f.prior[2].createdAt };
    fs.writeFileSync(file, JSON.stringify(legacy));
    const converted = withHandoffBlocks(legacy);
    assert.deepEqual(f.storage.readSessionSummary(f.bot.id), converted);
    f.storage.writeLastEffectiveModel(f.bot.id, 'provider\nmodel');
    const result = await ensureSessionCompressed({ ...f.input, compress });
    assert.deepEqual(result.summaryState?.blocks?.[0], converted.blocks![0]);
    assert.equal(result.summaryState?.blocks?.length, 2);
    assert.equal(new FileStorage(f.root).readSessionSummary(f.bot.id)?.blocks?.[0].id, 'legacy:m2');
    // Corruption is fail-closed; it must not be silently treated as no history.
    fs.writeFileSync(file, '{invalid');
    assert.throws(() => f.storage.readSessionSummary(f.bot.id), /session_summary_corrupt/);
    assert.throws(() => f.storage.writeSessionSummary(f.bot.id, legacy));
    assert.equal(fs.readFileSync(file, 'utf8'), '{invalid');
  }
  console.log('handoffBlocks.test.ts: ok');
} finally {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
}
