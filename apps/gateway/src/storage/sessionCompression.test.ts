import assert from 'node:assert/strict';
import { DEFAULT_CONTEXT_COMPRESSION, type ChatMessage, type ResolvedModelConfig, type SessionSummary } from '@okbot/shared';
import { ContextWindowExceededError } from '@okbot/agent';
import {
  ensureSessionCompressed,
  mergeCompressForce,
  resolveModelChangeCompressForce,
  resolveTopicCompressForce,
} from './sessionCompression';

const model: ResolvedModelConfig = {
  baseURL: 'http://example.invalid/v1',
  apiKey: 'test',
  apiFormat: 'chat_completions',
  model: 'test',
  contextWindow: 1000,
  maxTokens: null,
  showThinking: false,
};

function msg(id: string, content: string): ChatMessage {
  return { id, role: 'user', content, createdAt: '2026-01-01T00:00:00.000Z' };
}

function store() {
  let saved: SessionSummary | null = null;
  const writes: string[] = [];
  return {
    writes,
    readSessionSummary: () => saved,
    writeSessionSummary: (_id: string, entry: SessionSummary) => {
      saved = entry;
      writes.push(entry.coveredThroughId);
    },
  };
}

{
  const prior = Array.from({ length: 8 }, (_, i) => msg(`m${i}`, 'a'.repeat(4000)));
  const mem = store();
  const calls: string[][] = [];
  const result = await ensureSessionCompressed({
    storage: mem,
    ownerId: 'bot',
    model,
    contextCompression: DEFAULT_CONTEXT_COMPRESSION,
    staticText: 'hi',
    prior,
    compress: async (input) => {
      calls.push(input.deltaMessages.map((m) => m.id));
      return {
        summary: '目标：\n继续\n',
        consumedThroughId: input.deltaMessages[input.deltaMessages.length - 1]?.id ?? null,
      };
    },
  });
  assert.equal(result.summaryState?.coveredThroughId, 'm7');
  assert.ok(calls.length > 1, 'keep shrinks below the default of 5');
  assert.ok(calls.some((ids) => ids.length > 1));
  assert.equal(result.summaryState?.blocks?.length, 1, 'budget retries produce one incremental block');
  assert.equal(mem.writes.length, 1, 'publish the entire fold atomically, not once per retry');
}

{
  const prior = Array.from({ length: 8 }, (_, i) => msg(`m${i}`, 'a'.repeat(4000)));
  const mem = store();
  await ensureSessionCompressed({
    storage: mem,
    ownerId: 'bot',
    model,
    contextCompression: DEFAULT_CONTEXT_COMPRESSION,
    force: 'newTopic',
    staticText: 'hi',
    prior,
    compress: async (input) => ({
      summary: '约定：\n- 用中文回复\n',
      consumedThroughId: input.deltaMessages[0]?.id ?? null,
    }),
  });
  assert.equal(mem.writes[0], 'm0');
  assert.notEqual(mem.writes[0], 'm2');
}

{
  const prior = [msg('m0', 'hi'), msg('m1', 'yo')];
  const mem = store();
  const tool = 'z'.repeat(5000);
  const result = await ensureSessionCompressed({
    storage: mem,
    ownerId: 'bot',
    model: { ...model, contextWindow: 400 },
    contextCompression: DEFAULT_CONTEXT_COMPRESSION,
    staticText: 'hi',
    prior,
    enforceBudget: true,
    sessionRows: [
      { id: 'm0', item: { type: 'message', role: 'user', content: 'hi' } },
      { id: 't1', item: { type: 'function_call_output', output: tool } },
      { id: 'm1', item: { type: 'message', role: 'user', content: 'yo' } },
    ],
    compress: async () => ({ summary: '目标：\n无\n', consumedThroughId: null }),
  });
  assert.ok(result.omitRecordIds.includes('t1'));
  assert.equal(result.summaryState, null);
}

{
  const prior = [msg('m0', 'hi')];
  const mem = store();
  await assert.rejects(
    () =>
      ensureSessionCompressed({
        storage: mem,
        ownerId: 'bot',
        model: { ...model, contextWindow: 200 },
        contextCompression: DEFAULT_CONTEXT_COMPRESSION,
        staticText: 'q'.repeat(4000),
        prior,
        enforceBudget: true,
        compress: async (input) => ({
          summary: '目标：\n无\n',
          consumedThroughId: input.deltaMessages[0]?.id ?? null,
        }),
      }),
    (err: unknown) => err instanceof ContextWindowExceededError,
  );
}

{
  const prior = Array.from({ length: 10 }, (_, i) => msg(`m${i}`, 'same topic'));
  const base = {
    model,
    contextCompression: DEFAULT_CONTEXT_COMPRESSION,
    prior,
    sessionSummary: '',
    coveredThroughId: null,
    newUserText: '换个话题',
  };
  assert.equal(
    await resolveTopicCompressForce({ ...base, detect: async () => true }),
    'newTopic',
  );
  assert.equal(
    await resolveTopicCompressForce({ ...base, detect: async () => false }),
    undefined,
  );
  let called = false;
  assert.equal(
    await resolveTopicCompressForce({
      ...base,
      contextCompression: { ...DEFAULT_CONTEXT_COMPRESSION, autoTopicCompress: false },
      detect: async () => {
        called = true;
        return true;
      },
    }),
    undefined,
  );
  assert.equal(called, false);
}

{
  // Compress advances coverage; no programmatic 约定/决定 scrape into memory.
  const prior = [msg('m0', 'a'), msg('m1', 'b'), msg('m2', 'c'), msg('m3', 'd')];
  const mem = store();
  let folded = 0;
  let calls = 0;
  await ensureSessionCompressed({
    storage: mem,
    ownerId: 'bot',
    model,
    contextCompression: DEFAULT_CONTEXT_COMPRESSION,
    staticText: '',
    prior,
    force: 'newTopic',
    onHistoryFolded: async ({ deltaMessages, summary }) => {
      folded += 1;
      assert.equal(deltaMessages.length, 4);
      assert.match(summary, /约定/);
    },
    compress: async (input) => {
      calls += 1;
      assert.equal(input.deltaMessages.length, 4);
      return {
        summary: '约定：\n- 保持中文\n决定：\n- 不发公开仓库\n',
        consumedThroughId: input.deltaMessages[input.deltaMessages.length - 1]!.id,
      };
    },
  });
  assert.equal(calls, 1);
  assert.equal(folded, 1);
  assert.equal(mem.readSessionSummary()?.coveredThroughId, 'm3');
}


{
  // Raw estimate under threshold, but ×1.6 crosses it → must compress.
  const prior = [msg('m0', 'a'.repeat(800)), msg('m1', 'b'.repeat(800)), msg('m2', 'c'.repeat(800))];
  const mem = store();
  let calls = 0;
  const result = await ensureSessionCompressed({
    storage: mem,
    ownerId: 'bot',
    model: { ...model, contextWindow: 1000 },
    contextCompression: {
      ...DEFAULT_CONTEXT_COMPRESSION,
      ratio: 0.9,
      estimateSafetyFactor: 1.6,
      keepRecentMax: 2,
      keepRecentMin: 1,
      autoTopicCompress: false,
    },
    staticText: '',
    prior,
    compress: async (input) => {
      calls += 1;
      return {
        summary: '目标：\n校准\n',
        consumedThroughId: input.deltaMessages[input.deltaMessages.length - 1]?.id ?? null,
      };
    },
  });
  assert.ok(calls >= 1, 'safety factor should trigger compress when raw estimate alone would not');
  assert.equal(result.didCompress, true);
}

{
  // Same payload with factor 1.0 may skip compress (raw under threshold).
  const prior = [msg('m0', 'a'.repeat(200)), msg('m1', 'b'.repeat(200))];
  const mem = store();
  let calls = 0;
  await ensureSessionCompressed({
    storage: mem,
    ownerId: 'bot',
    model: { ...model, contextWindow: 100_000 },
    contextCompression: {
      ...DEFAULT_CONTEXT_COMPRESSION,
      ratio: 0.9,
      estimateSafetyFactor: 1.0,
      autoTopicCompress: false,
    },
    staticText: 'hi',
    prior,
    compress: async () => {
      calls += 1;
      return { summary: '目标：\n无\n', consumedThroughId: 'm0' };
    },
  });
  assert.equal(calls, 0);
}


{
  // Partial consume: folded callback only receives messages through consumedThroughId.
  const prior = [msg('m0', 'a'), msg('m1', 'b'), msg('m2', 'c'), msg('m3', 'd')];
  const mem = store();
  let foldedIds: string[] = [];
  await ensureSessionCompressed({
    storage: mem,
    ownerId: 'bot',
    model,
    contextCompression: DEFAULT_CONTEXT_COMPRESSION,
    staticText: '',
    prior,
    force: 'newTopic',
    onHistoryFolded: async ({ deltaMessages }) => {
      foldedIds = deltaMessages.map((m) => m.id);
    },
    compress: async () => ({
      summary: '约定：\n- x\n',
      consumedThroughId: 'm1',
    }),
  });
  assert.deepEqual(foldedIds, ['m0', 'm1']);
  assert.equal(mem.readSessionSummary()?.coveredThroughId, 'm1');
}

{
  // Model change: first observation seeds only (no force).
  assert.equal(
    resolveModelChangeCompressForce({ lastEffectiveModel: null, nextEffectiveModel: 'http://a\nm1' }),
    undefined,
  );
  assert.equal(
    resolveModelChangeCompressForce({ lastEffectiveModel: '', nextEffectiveModel: 'http://a\nm1' }),
    undefined,
  );
  // Same model → no force.
  assert.equal(
    resolveModelChangeCompressForce({
      lastEffectiveModel: 'http://a\nm1',
      nextEffectiveModel: 'http://a\nm1',
    }),
    undefined,
  );
  // Changed model → one compress pass.
  assert.equal(
    resolveModelChangeCompressForce({
      lastEffectiveModel: 'http://a\nm1',
      nextEffectiveModel: 'http://a\nm2',
    }),
    'compress',
  );
  // Empty next → no force.
  assert.equal(
    resolveModelChangeCompressForce({ lastEffectiveModel: 'http://a\nm1', nextEffectiveModel: '  ' }),
    undefined,
  );
}

{
  assert.equal(mergeCompressForce(undefined, undefined), undefined);
  assert.equal(mergeCompressForce('compress', undefined), 'compress');
  assert.equal(mergeCompressForce(undefined, 'compress'), 'compress');
  assert.equal(mergeCompressForce('newTopic', 'compress'), 'newTopic');
  assert.equal(mergeCompressForce('compress', 'newTopic'), 'newTopic');
}

{
  // Model-change force runs one Summary+Buffer pass (keep buffer), then caller
  // would persist lastEffectiveModel — here we only assert compress fires once.
  const prior = Array.from({ length: 12 }, (_, i) => msg(`m${i}`, `row ${i} ` + 'x'.repeat(200)));
  const mem = store();
  let calls = 0;
  const result = await ensureSessionCompressed({
    storage: mem,
    ownerId: 'bot',
    model: { ...model, contextWindow: 100_000 },
    contextCompression: {
      ...DEFAULT_CONTEXT_COMPRESSION,
      ratio: 0.9,
      estimateSafetyFactor: 1.0,
      autoTopicCompress: false,
      keepRecentMax: 8,
      keepRecentMin: 4,
    },
    staticText: 'hi',
    prior,
    force: 'compress',
    compress: async (input) => {
      calls += 1;
      return {
        summary: '目标：\n模型切换后压缩\n',
        consumedThroughId: input.deltaMessages[input.deltaMessages.length - 1]?.id ?? null,
      };
    },
  });
  assert.equal(calls, 1);
  assert.equal(result.didCompress, true);
}

console.log('sessionCompression.test.ts: model-change ok');

// onCompressStart: fires once when the pass actually runs the summarizer (newTopic)…
{
  const prior = Array.from({ length: 8 }, (_, i) => msg(`m${i}`, 'hello ' + i));
  const mem = store();
  const starts: Array<{ force?: string }> = [];
  const result = await ensureSessionCompressed({
    storage: mem,
    ownerId: 'bot',
    model: { ...model, contextWindow: 1_000_000 },
    contextCompression: DEFAULT_CONTEXT_COMPRESSION,
    force: 'newTopic',
    staticText: 'hi',
    prior,
    onCompressStart: (info) => {
      starts.push(info);
    },
    compress: async (input) => ({
      summary: '目标：\n换题\n',
      consumedThroughId: input.deltaMessages[input.deltaMessages.length - 1]?.id ?? null,
    }),
  });
  assert.equal(result.didCompress, true);
  assert.deepEqual(starts, [{ force: 'newTopic' }]);
}

// …and does not fire for a no-op pass (under budget, no force).
{
  const prior = [msg('m0', 'hi'), msg('m1', 'yo')];
  const mem = store();
  let starts = 0;
  const result = await ensureSessionCompressed({
    storage: mem,
    ownerId: 'bot',
    model: { ...model, contextWindow: 1_000_000 },
    contextCompression: DEFAULT_CONTEXT_COMPRESSION,
    staticText: 'hi',
    prior,
    onCompressStart: () => {
      starts += 1;
    },
    compress: async () => {
      throw new Error('must not compress');
    },
  });
  assert.equal(result.didCompress, false);
  assert.equal(starts, 0);
}

// A throwing onCompressStart never fails compression.
{
  const prior = Array.from({ length: 8 }, (_, i) => msg(`m${i}`, 'hello ' + i));
  const mem = store();
  const result = await ensureSessionCompressed({
    storage: mem,
    ownerId: 'bot',
    model: { ...model, contextWindow: 1_000_000 },
    contextCompression: DEFAULT_CONTEXT_COMPRESSION,
    force: 'newTopic',
    staticText: 'hi',
    prior,
    onCompressStart: () => {
      throw new Error('ui boom');
    },
    compress: async (input) => ({
      summary: '目标：\n换题\n',
      consumedThroughId: input.deltaMessages[input.deltaMessages.length - 1]?.id ?? null,
    }),
  });
  assert.equal(result.didCompress, true);
}

console.log('sessionCompression.test.ts: ok');
