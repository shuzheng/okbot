import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FileStorage } from './storage/FileStorage';
import {
  MEMORY_RECHECK_INTERVAL_MS,
  decideMemoryRecheck,
  memoryRecheckStatePath,
  readMemoryRecheckState,
  runMemoryRecheckForBot,
  type MemoryRecheckModelCall,
} from './memoryRecheck';
import { registerOwnerRun, unregisterOwnerRun, type AbortControllerMap } from './ipc/ownerRuns';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'okbot-mem-recheck-'));
const storage = new FileStorage(root);
const bot = storage.createBot({ name: 'Recheck' });
const abortControllers: AbortControllerMap = new Map();

const H = 60 * 60 * 1000;
const base = Date.now() - 2 * H;
const iso = (t: number) => new Date(t).toISOString();

storage.appendMessage(bot.id, { id: 'm1', role: 'user', content: '以后请用中文回复我', createdAt: iso(base) });
storage.appendMessage(bot.id, { id: 'm2', role: 'assistant', content: '好的，之后用中文回复。', createdAt: iso(base + 1000) });
storage.appendMessage(bot.id, { id: 'm3', role: 'user', content: 'From now on please reply in English', createdAt: iso(base + H) });
storage.appendMessage(bot.id, { id: 'm4', role: 'assistant', content: 'Sure, I will reply in English.', createdAt: iso(base + H + 1000) });

storage.upsertMemory('bot', {
  id: 'mem_zh',
  bot_id: bot.id,
  memory: '用户偏好中文回复',
  expires: null,
  tier: 'durable',
  hits: 4,
  createdAt: iso(base),
});
storage.upsertMemory('bot', {
  id: 'mem_zh_dup',
  bot_id: bot.id,
  memory: '用户希望用中文回复',
  expires: null,
  tier: 'durable',
  hits: 0,
  createdAt: iso(base),
});

let calls = 0;
let seenMessages = 0;
const callModel: MemoryRecheckModelCall = async (input) => {
  calls += 1;
  seenMessages = input.messages.length;
  assert.ok(input.existingBot.some((e) => e.id === 'mem_zh'), 'model sees current memory');
  assert.ok(input.messages.some((m) => (m.content || '').includes('以后请用中文回复我')), 'model sees earlier logs');
  return {
    action: 'upsert',
    entries: [{ scope: 'bot', memory: '用户现在偏好英文回复', expires: null, tier: 'durable' }],
    demote: [
      { scope: 'bot', id: 'mem_zh' },
      { scope: 'bot', id: 'mem_zh_dup' },
    ],
  };
};

const now = Date.now();

// Busy bot: skipped, no model call.
const controller = new AbortController();
registerOwnerRun(abortControllers, bot.id, 'run1', controller);
let out = await runMemoryRecheckForBot({ storage, botId: bot.id, abortControllers, now, callModel });
assert.deepEqual(out, { ran: false, reason: 'busy' });
unregisterOwnerRun(abortControllers, bot.id, 'run1');

// Not idle: last message too recent relative to a clock just after it.
out = await runMemoryRecheckForBot({ storage, botId: bot.id, abortControllers, now: base + H + 2000, callModel });
assert.deepEqual(out, { ran: false, reason: 'not_idle' });
assert.equal(calls, 0);

// Due + idle: runs, applies demotions, persists state.
out = await runMemoryRecheckForBot({ storage, botId: bot.id, abortControllers, now, callModel });
assert.equal(out.ran, true);
assert.equal(calls, 1);
assert.equal(seenMessages, 4);
const rows = storage.listBotMemories(bot.id);
assert.equal(rows.length, 3, 'demotion keeps rows on disk');
for (const id of ['mem_zh', 'mem_zh_dup']) {
  const r = rows.find((e) => e.id === id);
  assert.ok(r, id + ' kept');
  assert.equal(r?.tier, 'candidate');
  assert.equal(r?.superseded, true);
}
assert.ok(rows.some((e) => e.memory === '用户现在偏好英文回复' && e.tier === 'durable'));
assert.ok(fs.existsSync(memoryRecheckStatePath(storage, bot.id)), 'state persisted');
const state = readMemoryRecheckState(storage, bot.id);
assert.equal(state.lastMessageId, 'm4');
assert.equal(state.lastCheckedAt, iso(now));

// Same day: not due again.
out = await runMemoryRecheckForBot({ storage, botId: bot.id, abortControllers, now: now + H, callModel });
assert.deepEqual(out, { ran: false, reason: 'too_soon' });
assert.equal(calls, 1);

// Next day, but no new chat since last check: skip model call.
out = await runMemoryRecheckForBot({
  storage,
  botId: bot.id,
  abortControllers,
  now: now + MEMORY_RECHECK_INTERVAL_MS + H,
  callModel,
});
assert.deepEqual(out, { ran: false, reason: 'no_new_messages' });
assert.equal(calls, 1);

// Memory changed while the model was thinking: drop result, do not record check.
storage.appendMessage(bot.id, { id: 'm5', role: 'user', content: '顺便说下我在上海', createdAt: iso(now + 1000) });
const later = now + MEMORY_RECHECK_INTERVAL_MS + 2 * H;
const changing: MemoryRecheckModelCall = async () => {
  calls += 1;
  storage.upsertMemory('bot', {
    id: 'mem_city',
    bot_id: bot.id,
    memory: '用户在上海',
    expires: null,
    tier: 'durable',
    hits: 0,
    createdAt: iso(later),
  });
  return { action: 'upsert', entries: [], demote: [{ scope: 'bot', id: 'mem_city' }] };
};
out = await runMemoryRecheckForBot({ storage, botId: bot.id, abortControllers, now: later, callModel: changing });
assert.deepEqual(out, { ran: false, reason: 'memory_changed' });
assert.equal(storage.listBotMemories(bot.id).find((e) => e.id === 'mem_city')?.tier, 'durable');
assert.equal(readMemoryRecheckState(storage, bot.id).lastCheckedAt, iso(now), 'failed apply does not advance state');

// Pure decision: no messages.
assert.deepEqual(
  decideMemoryRecheck({ now, busy: false, state: { lastCheckedAt: null, lastMessageId: null }, messages: [] }),
  { due: false, reason: 'no_messages' },
);

console.log('memoryRecheck.test.ts: ok');
