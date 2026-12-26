import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FileStorage } from './FileStorage';

/** Conflict demotion: old memory becomes superseded candidate, stays on disk, never re-promoted by hits. */
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'okbot-mem-demote-'));
const storage = new FileStorage(root);
const bot = storage.createBot({ name: 'Demote' });
const old = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString();

storage.upsertMemory('bot', {
  id: 'mem_zh',
  bot_id: bot.id,
  memory: '用户偏好中文回复',
  expires: null,
  tier: 'durable',
  hits: 5,
  createdAt: old,
});
storage.upsertMemory('bot', {
  id: 'mem_pin',
  bot_id: bot.id,
  memory: '用户的名字是恕征',
  expires: null,
  tier: 'durable',
  pinned: true,
  hits: 3,
  createdAt: old,
});
storage.upsertMemory('global', {
  id: 'mem_g_zh',
  bot_id: bot.id,
  memory: '全局：用户偏好中文界面',
  expires: null,
  tier: 'durable',
  hits: 4,
  createdAt: old,
});

const demoted = storage.demoteMemoryToCandidate('bot', bot.id, 'mem_zh');
assert.equal(demoted?.tier, 'candidate');
assert.equal(demoted?.superseded, true);

// Later statement is stored as its own durable row.
storage.upsertMemory('bot', {
  id: 'mem_en',
  bot_id: bot.id,
  memory: '用户现在偏好英文回复',
  expires: null,
  tier: 'durable',
  hits: 0,
  createdAt: new Date().toISOString(),
});

// Reload from disk (lifecycle pass runs on read): still candidate despite hits=5.
let rows = storage.listBotMemories(bot.id);
const zh = rows.find((e) => e.id === 'mem_zh');
assert.ok(zh, 'demoted memory must not be physically deleted');
assert.equal(zh?.tier, 'candidate');
assert.equal(zh?.superseded, true);
assert.equal(zh?.hits, 5, 'hits kept for later lookup');
assert.equal(rows.find((e) => e.id === 'mem_en')?.tier, 'durable');
assert.equal(rows.length, 3, 'no physical delete');

// Raw file still contains the old row.
const rawBot = fs.readFileSync(path.join(storage.ownerDir(bot.id), 'memory.md'), 'utf8');
assert.ok(rawBot.includes('"id":"mem_zh"'));
assert.ok(rawBot.includes('"superseded":true'));

// Not injected by default.
const prompt = storage.formatMemoriesForPrompt(bot.id, { query: '中文回复', recordHits: true });
assert.ok(!prompt.includes('用户偏好中文回复'), 'superseded candidate must not be injected');
assert.ok(prompt.includes('用户现在偏好英文回复'));
// Soft hits from that recall must not promote it back.
rows = storage.listBotMemories(bot.id);
assert.equal(rows.find((e) => e.id === 'mem_zh')?.tier, 'candidate');

// Still findable via listing (candidate rows are kept).
assert.ok(storage.listBotMemories(bot.id).some((e) => e.id === 'mem_zh'));

// Pinned memory is never demoted automatically.
assert.equal(storage.demoteMemoryToCandidate('bot', bot.id, 'mem_pin'), null);
assert.equal(storage.listBotMemories(bot.id).find((e) => e.id === 'mem_pin')?.tier, 'durable');

// Global scope.
assert.equal(storage.demoteMemoryToCandidate('global', '', 'mem_g_zh')?.tier, 'candidate');
const g = storage.listGlobalMemories().find((e) => e.id === 'mem_g_zh');
assert.equal(g?.tier, 'candidate');
assert.equal(g?.superseded, true);

// Unrelated rewrite (hit bump path keeps the hold): upsert without mentioning superseded.
storage.upsertMemory('bot', { ...zh!, tier: 'candidate' });
assert.equal(storage.listBotMemories(bot.id).find((e) => e.id === 'mem_zh')?.superseded, true);

// Explicit promote restores it.
const promoted = storage.promoteMemory('bot', bot.id, 'mem_zh');
assert.equal(promoted?.tier, 'durable');
assert.equal(promoted?.superseded, undefined);

console.log('MemoryStore.demote.test.ts: ok');
