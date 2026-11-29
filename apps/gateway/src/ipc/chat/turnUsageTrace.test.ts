/**
 * Turn-end usage / trace belong on one visible bubble: the live final, or
 * the last sealed send_message row when that final is empty.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ChatMessage, MessageTrace, TokenUsage } from '@okbot/shared';
import { FileStorage } from '../../storage/FileStorage';
import {
  dropLeftoverFinalAfterSendMessage,
  persistTurnUsageTrace,
  resolveTurnUsageTraceCarrier,
  type LiveAssistantState,
} from './turnContext';

function liveOf(partial: Partial<ChatMessage> & Pick<ChatMessage, 'id' | 'content'>): LiveAssistantState {
  const msg: ChatMessage = {
    role: 'assistant',
    createdAt: '2026-11-24T11:30:00.000Z',
    ...partial,
  };
  return { assistantId: msg.id, assistantMsg: msg };
}

const usage: TokenUsage = { input: 100, output: 20, cache: 5 };
const trace: MessageTrace = {
  turnId: 'turn-1',
  startedAt: '2026-11-24T11:29:00.000Z',
  endedAt: '2026-11-24T11:30:00.000Z',
  status: 'done',
  spans: [],
};

function sealed(id: string, content: string, createdAt = '2026-11-24T11:32:24.675Z'): ChatMessage {
  return { id, role: 'assistant', content, createdAt };
}

// carrier: live final with content wins (output_text fallback)
{
  const live = liveOf({ id: 'msg-live', content: '最终回复' });
  const last = sealed('msg-send', '先说一句');
  const c = resolveTurnUsageTraceCarrier(live, last);
  assert.equal(c.fromSealed, false);
  assert.equal(c.message.id, 'msg-live');
}

// carrier: empty live after send_message → last sealed
{
  const live = liveOf({ id: 'msg-empty', content: '' });
  dropLeftoverFinalAfterSendMessage(live, true);
  const last = sealed('msg-send', '现在是 19:30');
  const c = resolveTurnUsageTraceCarrier(live, last);
  assert.equal(c.fromSealed, true);
  assert.equal(c.message.id, 'msg-send');
  assert.equal(c.message.content, '现在是 19:30');
}

// carrier: empty live and no sealed → live (empty / card-only path)
{
  const live = liveOf({ id: 'msg-empty', content: '' });
  const c = resolveTurnUsageTraceCarrier(live, null);
  assert.equal(c.fromSealed, false);
  assert.equal(c.message.id, 'msg-empty');
}

// persist: single send_message — last (only) bubble gets usage/trace; live not upserted
{
  const upserts: ChatMessage[] = [];
  const patches: Array<{ id: string; patch: Partial<ChatMessage> }> = [];
  const emits: ChatMessage[] = [];
  const first = sealed('msg-send', '现在是 19:30');
  const storage = {
    upsertAssistantMessage: async (_id: string, msg: ChatMessage) => {
      upserts.push({ ...msg });
    },
    patchMessage: (_id: string, messageId: string, patch: Partial<ChatMessage>) => {
      patches.push({ id: messageId, patch: { ...patch } });
      return { ...first, ...patch };
    },
  };
  const live = liveOf({ id: 'msg-rotated', content: '已发送。' });
  dropLeftoverFinalAfterSendMessage(live, true);
  const done = await persistTurnUsageTrace({
    live,
    lastSealed: first,
    usage,
    trace,
    host: {
      ownerId: 'bot-1',
      runId: 'run-1',
      storage,
      emit: (event) => {
        emits.push({ ...event.message });
      },
    },
  });
  assert.equal(done.messageId, 'msg-send', 'done event must use the sealed bubble id');
  assert.equal(done.content, '现在是 19:30');
  assert.equal(upserts.length, 0, 'must not upsert the empty rotated live row');
  assert.equal(patches.length, 1);
  assert.equal(patches[0]!.id, 'msg-send');
  assert.deepEqual(patches[0]!.patch.usage, usage);
  assert.deepEqual(patches[0]!.patch.trace, trace);
  assert.equal('content' in patches[0]!.patch, false, 'must not rewrite sealed body');
  assert.equal('createdAt' in patches[0]!.patch, false, 'must not rewrite sealed timestamp');
  assert.equal('id' in patches[0]!.patch, false);
  assert.equal(emits.length, 1);
  assert.equal(emits[0]!.id, 'msg-send');
  assert.deepEqual(emits[0]!.usage, usage);
}

// persist: two send_message calls — only the last carries turn totals
{
  const patches: Array<{ id: string; patch: Partial<ChatMessage> }> = [];
  const first = sealed('msg-wait', '正在核对小雪与大雪的交节时刻，稍等。', '2026-11-24T11:32:24.675Z');
  const last = sealed('msg-table', '当前节气是小雪。', '2026-11-24T11:33:18.606Z');
  const storage = {
    upsertAssistantMessage: async () => {
      throw new Error('must not upsert live');
    },
    patchMessage: (_id: string, messageId: string, patch: Partial<ChatMessage>) => {
      patches.push({ id: messageId, patch: { ...patch } });
      if (messageId !== last.id) throw new Error(`patched unexpected id ${messageId}`);
      return { ...last, ...patch };
    },
  };
  const live = liveOf({ id: 'msg-rotated', content: '' });
  const done = await persistTurnUsageTrace({
    live,
    lastSealed: last,
    usage,
    trace,
    host: { ownerId: 'bot-1', runId: 'run-2', storage, emit: () => {} },
  });
  assert.equal(done.messageId, 'msg-table');
  assert.equal(done.content, '当前节气是小雪。');
  assert.equal(patches.length, 1);
  assert.equal(patches[0]!.id, 'msg-table');
  assert.equal(first.usage, undefined, 'earlier send_message stays without usage');
}

// persist: output_text fallback (no send_message) upserts live with usage/trace
{
  const upserts: ChatMessage[] = [];
  const patches: Array<unknown> = [];
  const storage = {
    upsertAssistantMessage: async (_id: string, msg: ChatMessage) => {
      upserts.push({ ...msg });
    },
    patchMessage: () => {
      patches.push(1);
      return null;
    },
  };
  const live = liveOf({ id: 'msg-final', content: '我是小Q。' });
  const done = await persistTurnUsageTrace({
    live,
    lastSealed: null,
    usage,
    trace,
    host: { ownerId: 'bot-1', runId: 'run-3', storage, emit: () => {} },
  });
  assert.equal(done.messageId, 'msg-final');
  assert.equal(done.content, '我是小Q。');
  assert.equal(patches.length, 0);
  assert.equal(upserts.length, 1);
  assert.equal(upserts[0]!.id, 'msg-final');
  assert.deepEqual(upserts[0]!.usage, usage);
  assert.deepEqual(upserts[0]!.trace, trace);
}

// persist: leftover final after send_message is dropped; empty live is not upserted
{
  const upserts: ChatMessage[] = [];
  const last = sealed('msg-send', '正式回答');
  const storage = {
    upsertAssistantMessage: async (_id: string, msg: ChatMessage) => {
      upserts.push({ ...msg });
    },
    patchMessage: (_id: string, messageId: string, patch: Partial<ChatMessage>) => {
      return { ...last, ...patch };
    },
  };
  const live = liveOf({ id: 'msg-rotated', content: '已发送。' });
  dropLeftoverFinalAfterSendMessage(live, true);
  assert.equal(live.assistantMsg.content, '');
  const done = await persistTurnUsageTrace({
    live,
    lastSealed: last,
    usage,
    trace,
    host: { ownerId: 'bot-1', runId: 'run-4', storage, emit: () => {} },
  });
  assert.equal(done.messageId, 'msg-send');
  assert.equal(upserts.length, 0);
}

// persist: abort with send_message already sealed patches trace, not usage
{
  const patches: Array<{ patch: Partial<ChatMessage> }> = [];
  const last = sealed('msg-send', '先查一下');
  const storage = {
    upsertAssistantMessage: async () => {
      throw new Error('must not upsert live');
    },
    patchMessage: (_id: string, _messageId: string, patch: Partial<ChatMessage>) => {
      patches.push({ patch: { ...patch } });
      return { ...last, ...patch };
    },
  };
  const live = liveOf({ id: 'msg-rotated', content: '' });
  const abortTrace: MessageTrace = { ...trace, status: 'aborted' };
  const done = await persistTurnUsageTrace({
    live,
    lastSealed: last,
    trace: abortTrace,
    choice: { question: '选一个', options: ['A'] },
    noteCard: { resourceId: 'note-1', title: 'n' },
    aborted: true,
    host: { ownerId: 'bot-1', runId: 'run-5', storage, emit: () => {} },
  });
  assert.equal(done.messageId, 'msg-send');
  assert.equal(patches.length, 1);
  assert.deepEqual(patches[0]!.patch.trace, abortTrace);
  assert.equal('usage' in patches[0]!.patch, false);
  assert.equal('choice' in patches[0]!.patch, false);
  assert.equal('noteCard' in patches[0]!.patch, false);
}

// FileStorage: patch last send_message in place; reload still has usage/trace
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'okbot-turn-usage-'));
  const storage = new FileStorage(root);
  const bot = storage.createBot({ name: 'Q' });
  const first = sealed('msg-wait', '正在核对小雪与大雪的交节时刻，稍等。', '2026-11-24T11:32:24.675Z');
  const last = sealed('msg-table', '当前节气是小雪。', '2026-11-24T11:33:18.606Z');
  await storage.upsertAssistantMessage(bot.id, first, { allowRebind: false, runId: 'run-x' });
  await storage.upsertAssistantMessage(bot.id, last, { allowRebind: false, runId: 'run-x' });
  const live = liveOf({ id: 'msg-rotated', content: '' });
  const done = await persistTurnUsageTrace({
    live,
    lastSealed: last,
    usage,
    trace,
    host: {
      ownerId: bot.id,
      runId: 'run-x',
      storage,
      emit: () => {},
    },
  });
  assert.equal(done.messageId, 'msg-table');
  const page = storage.getMessages(bot.id);
  const wait = page.find((m) => m.id === 'msg-wait');
  const table = page.find((m) => m.id === 'msg-table');
  assert.ok(wait && table);
  assert.equal(wait.content, first.content);
  assert.equal(wait.createdAt, first.createdAt);
  assert.equal(wait.usage, undefined, 'first bubble must not be double-counted');
  assert.equal(wait.trace, undefined);
  assert.equal(table.content, last.content);
  assert.equal(table.createdAt, last.createdAt);
  assert.deepEqual(table.usage, usage);
  assert.equal(table.trace?.turnId, 'turn-1');
  assert.equal(table.id, 'msg-table');
  fs.rmSync(root, { recursive: true, force: true });
}

console.log('turnUsageTrace.test.ts: ok');
