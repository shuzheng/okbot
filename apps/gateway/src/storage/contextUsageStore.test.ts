import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ContextRequestSample, ResolvedModelConfig } from '@okbot/shared';
import { DEFAULT_CONTEXT_COMPRESSION } from '@okbot/shared';
import { FileStorage } from './FileStorage';
import { ensureSessionCompressed } from './sessionCompression';
import { CONTEXT_USAGE_MAX_EVENTS, readContextUsage, appendContextUsage } from './contextUsageStore';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'okbot-context-usage-'));
try {
  const storage = new FileStorage(root);
  const bot = storage.createBot({ name: 'Context' });
  assert.deepEqual(storage.readContextUsage(bot.id), { events: [], truncated: false }, 'old sessions have no synthetic historical samples');
  assert.throws(() => storage.readContextUsage('../outside'), /owner_not_found/);
  const sample: ContextRequestSample = { kind: 'request', at: '2026-01-01T00:00:00Z', model: 'main', limit: 5000, tokens: 321, source: 'api', status: 'ok' };
  storage.recordContextUsage(bot.id, sample);
  assert.deepEqual(new FileStorage(root).readContextUsage(bot.id), storage.readContextUsage(bot.id));
  const model: ResolvedModelConfig = { model: 'main', contextWindow: 100_000, apiKey: 'test', baseURL: 'http://example.invalid', apiFormat: 'chat_completions', maxTokens: null, showThinking: false };
  const prior = Array.from({ length: 20 }, (_, i) => ({ id: `m${i}`, role: 'user' as const, content: 'x'.repeat(500), createdAt: sample.at }));
  const input = { storage, ownerId: bot.id, prior, model, contextCompression: DEFAULT_CONTEXT_COMPRESSION, staticText: 'static', force: 'newTopic' as const };
  await assert.rejects(ensureSessionCompressed({ ...input, compress: async () => { throw new Error('model failed'); } }));
  assert.equal(storage.readContextUsage(bot.id).events.length, 1, 'failed compression never produces a successful marker/drop');
  await ensureSessionCompressed({ ...input, compress: async (i) => ({ summary: '目标：done', consumedThroughId: i.deltaMessages.at(-1)!.id }) });
  let events = storage.readContextUsage(bot.id).events;
  assert.equal(events.length, 2);
  const event = events[1];
  assert.equal(event.kind, 'compression');
  if (event.kind !== 'compression') throw new Error('expected compression');
  assert.ok(event.before > event.after);
  assert.equal(event.limit, model.contextWindow);
  assert.equal(event.reason, 'newTopic');
  assert.equal(event.source, 'estimate');
  await ensureSessionCompressed({ ...input, compress: async () => { throw new Error('must not re-fold'); } });
  assert.equal(storage.readContextUsage(bot.id).events.length, 2, 'no-op is not a compression event');
  // A successful fold may be larger. Record it honestly rather than manufacturing a drop.
  const largerBot = storage.createBot({ name: 'Larger estimate' });
  await ensureSessionCompressed({
    ...input, ownerId: largerBot.id, prior: [{ ...prior[0], content: 'short' }],
    compress: async () => ({ summary: 'x'.repeat(1500), consumedThroughId: prior[0].id }),
  });
  const larger = storage.readContextUsage(largerBot.id).events[0];
  assert.equal(larger.kind, 'compression');
  if (larger.kind !== 'compression') throw new Error('expected compression');
  assert.ok(larger.after > larger.before);
  // Marker and handoff commit together, not via a second telemetry write.
  const committed = storage.readSessionSummary(largerBot.id)!;
  assert.equal(committed.contextCompressionEvents?.[0].id, larger.id);
  assert.equal(fs.existsSync(path.join(root, 'data', largerBot.id, 'context-usage.json')), false);
  const file = path.join(root, 'bounded.json');
  fs.writeFileSync(file, JSON.stringify({ events: Array.from({ length: CONTEXT_USAGE_MAX_EVENTS }, (_, i) => ({ ...sample, id: String(i) })), truncated: false }));
  appendContextUsage(file, { ...sample, limit: 9000 });
  assert.equal(readContextUsage(file).events.length, CONTEXT_USAGE_MAX_EVENTS);
  assert.equal(readContextUsage(file).truncated, true);
  const bytes = fs.readFileSync(file, 'utf8');
  const rename = fs.renameSync;
  fs.renameSync = (() => { throw new Error('rename failed'); }) as typeof fs.renameSync;
  try { assert.throws(() => appendContextUsage(file, sample), /rename failed/); }
  finally { fs.renameSync = rename; }
  assert.equal(fs.readFileSync(file, 'utf8'), bytes);
  fs.writeFileSync(file, '{bad');
  assert.throws(() => readContextUsage(file));
  assert.throws(() => appendContextUsage(file, sample));
  assert.equal(fs.readFileSync(file, 'utf8'), '{bad');
  events = storage.readContextUsage(bot.id).events;
  assert.equal(events.length, 2);
  console.log('contextUsageStore.test.ts: ok');
} finally { fs.rmSync(root, { recursive: true, force: true }); }
