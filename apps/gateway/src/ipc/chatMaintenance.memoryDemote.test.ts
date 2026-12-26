import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FileStorage } from '../storage/FileStorage';
import { applyMemoryDemotions, upsertBotMemoriesFromEntries } from './chatMaintenance';
import { parseMemoryMaintenanceReply, buildMemoryRefreshSystemPrompt } from '@okbot/agent';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'okbot-mem-conflict-'));
const storage = new FileStorage(root);
const bot = storage.createBot({ name: 'Conflict' });

storage.upsertMemory('bot', {
  id: 'mem_old',
  bot_id: bot.id,
  memory: '用户偏好中文回复',
  expires: null,
  tier: 'durable',
  hits: 6,
  createdAt: new Date().toISOString(),
});
storage.upsertMemory('bot', {
  id: 'mem_pinned',
  bot_id: bot.id,
  memory: '用户住在北京',
  expires: null,
  tier: 'durable',
  pinned: true,
  hits: 2,
  createdAt: new Date().toISOString(),
});

// Post-turn refresh reply: new preference + demote the contradicted old one (+ pinned, ignored).
const parsed = parseMemoryMaintenanceReply(
  JSON.stringify({
    action: 'upsert',
    entries: [{ scope: 'bot', memory: '用户现在偏好英文回复', expires: null, tier: 'durable' }],
    demote: [
      { scope: 'bot', id: 'mem_old' },
      { scope: 'bot', id: 'mem_pinned' },
      { scope: 'bot', id: 'mem_missing' },
    ],
  }),
);
assert.equal(parsed.action, 'upsert');
if (parsed.action !== 'upsert') throw new Error('unreachable');
upsertBotMemoriesFromEntries(storage, bot.id, parsed.entries);
assert.equal(applyMemoryDemotions(storage, bot.id, parsed.demote), 1);

const rows = storage.listBotMemories(bot.id);
const oldRow = rows.find((e) => e.id === 'mem_old');
assert.ok(oldRow, 'conflict demotion must not delete the old memory');
assert.equal(oldRow?.tier, 'candidate');
assert.equal(oldRow?.superseded, true);
assert.equal(oldRow?.memory, '用户偏好中文回复');
assert.equal(rows.find((e) => e.id === 'mem_pinned')?.tier, 'durable', 'pinned stays');
assert.ok(rows.some((e) => e.memory === '用户现在偏好英文回复' && e.tier === 'durable'));
assert.equal(rows.length, 3);

// Demote-only reply (no entries) is still applied.
const only = parseMemoryMaintenanceReply('{"action":"upsert","entries":[],"demote":["[bot/mem_pinned]"]}');
// pinned -> skipped, nothing applied
if (only.action === 'upsert') assert.equal(applyMemoryDemotions(storage, bot.id, only.demote), 0);
assert.equal(storage.listBotMemories(bot.id).length, 3);

// Model rewriting an existing durable row as candidate holds it as superseded.
upsertBotMemoriesFromEntries(storage, bot.id, [
  { scope: 'bot', memory: '用户现在偏好英文回复', expires: null, tier: 'candidate', replaceId: rows.find((e) => e.memory === '用户现在偏好英文回复')!.id },
]);
const rewritten = storage.listBotMemories(bot.id).find((e) => e.memory === '用户现在偏好英文回复');
assert.equal(rewritten?.tier, 'candidate');
assert.equal(rewritten?.superseded, true);

// Existing refresh prompt authorizes demotion and forbids deletion.
const prompt = buildMemoryRefreshSystemPrompt();
assert.ok(prompt.includes('"demote"'));
assert.ok(prompt.includes('不要删除旧记忆'));

console.log('chatMaintenance.memoryDemote.test.ts: ok');
