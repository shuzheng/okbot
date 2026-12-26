/**
 * When a synchronous compression (newTopic / forced / ratio) runs before the main
 * model, the host shows "正在压缩上下文" on the same placeholder as set_status, then
 * restores the generic "正在处理" placeholder once compression finishes.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RuntimeEvent } from '@okbot/shared';
import type { RunChatResult } from '@okbot/agent';
import { FileStorage } from '../../storage/FileStorage';
import { resetMaintenanceCountersForTests } from '../../storage/maintenanceSchedule';
import { resetOwnerRunQueuesForTests } from '../ownerRuns';
import { resetSoftSteerStateForTests } from '../softSteerGate';
import { startBotTurn, type StartBotTurnDeps } from './startBotTurn';
import {
  COMPRESSING_ASSISTANT_STATUS_EN,
  COMPRESSING_ASSISTANT_STATUS_ZH,
  IMMEDIATE_ASSISTANT_STATUS_EN,
  IMMEDIATE_ASSISTANT_STATUS_ZH,
  type ChatStartPayload,
} from './turnContext';
import type { IpcContext } from '../context';

resetOwnerRunQueuesForTests();
resetSoftSteerStateForTests();

type StatusEvent = Extract<RuntimeEvent, { type: 'assistant_status' }>;

function statuses(events: RuntimeEvent[]): string[] {
  return events
    .filter((e): e is StatusEvent => e.type === 'assistant_status')
    .map((e) => e.status);
}

function nonempty(events: RuntimeEvent[]): string[] {
  return statuses(events).filter((s) => (s || '').trim());
}

function makeCtx(storage: FileStorage, events: RuntimeEvent[]): IpcContext {
  return {
    storage,
    abortControllers: new Map(),
    pendingToolApprovals: new Map(),
    hardwareAccelerationActive: false,
    sendRuntimeEvent: (event) => {
      events.push(event);
    },
    snapshotActiveRuns: () => ({ busyBotIds: [], pendingToolRequests: [] }),
    rejectPendingApprovalsForBot: () => undefined,
    applyTheme: () => undefined,
    applyWindowTranslucent: () => undefined,
  } as IpcContext;
}

type CompressMode = 'compress' | 'noop' | 'fail';

function deps(mode: CompressMode, events: RuntimeEvent[], order: string[]): StartBotTurnDeps {
  return {
    resolveTopicCompressForce: async () => (mode === 'noop' ? undefined : 'newTopic'),
    ensureSessionCompressed: async (input) => {
      order.push('ensureSessionCompressed');
      if (mode !== 'noop') input.onCompressStart?.({ force: 'newTopic' });
      if (mode === 'fail') throw new Error('compress boom');
      return { sessionSummary: '', summaryState: null, didCompress: mode !== 'noop', omitRecordIds: [] };
    },
    runAgentChat: async () => {
      order.push('runAgentChat');
      order.push(`statusAtModel:${statuses(events).at(-1) ?? ''}`);
      return { content: '' } satisfies RunChatResult;
    },
  };
}

async function withBot(
  fn: (opts: { storage: FileStorage; botId: string; events: RuntimeEvent[] }) => Promise<void>,
): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'okbot-compressing-status-'));
  const storage = new FileStorage(root);
  const bot = storage.createBot({ name: 'T' });
  storage.finishBotOnboarding(bot.id);
  const events: RuntimeEvent[] = [];
  const origError = console.error;
  console.error = (...args: unknown[]) => {
    const first = String(args[0] ?? '');
    if (first.includes('SOUL.md/skills/memory refresh failed') || first.includes('chatStart failed')) return;
    origError.apply(console, args);
  };
  try {
    await fn({ storage, botId: bot.id, events });
  } finally {
    console.error = origError;
    resetOwnerRunQueuesForTests();
    resetSoftSteerStateForTests();
    resetMaintenanceCountersForTests();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const composerPayload = (botId: string): ChatStartPayload => ({
  botId,
  text: '现在几点了',
  origin: 'composer',
});

// newTopic compression: 正在处理 -> 正在压缩上下文 -> 正在处理 (before model)
{
  await withBot(async ({ storage, botId, events }) => {
    const order: string[] = [];
    await startBotTurn(makeCtx(storage, events), composerPayload(botId), '现在几点了', deps('compress', events, order));
    const s = statuses(events);
    assert.deepEqual(s.slice(0, 3), [
      IMMEDIATE_ASSISTANT_STATUS_ZH,
      COMPRESSING_ASSISTANT_STATUS_ZH,
      IMMEDIATE_ASSISTANT_STATUS_ZH,
    ]);
    assert.ok(order.includes(`statusAtModel:${IMMEDIATE_ASSISTANT_STATUS_ZH}`), order.join(','));
    // Turn end clears the placeholder.
    assert.equal(s.at(-1), '');
    const ids = new Set(events.filter((e) => e.type === 'assistant_status').map((e) => (e as StatusEvent).messageId));
    assert.equal(ids.size, 1, 'same placeholder slot');
  });
}

// English UI language
{
  await withBot(async ({ storage, botId, events }) => {
    const order: string[] = [];
    const ctx = makeCtx(storage, events);
    ctx.getUiSettings = () => ({ ...storage.getSettings(), language: 'en' });
    await startBotTurn(ctx, composerPayload(botId), '现在几点了', deps('compress', events, order));
    assert.deepEqual(statuses(events).slice(0, 3), [
      IMMEDIATE_ASSISTANT_STATUS_EN,
      COMPRESSING_ASSISTANT_STATUS_EN,
      IMMEDIATE_ASSISTANT_STATUS_EN,
    ]);
  });
}

// No-op compression: no compressing status
{
  await withBot(async ({ storage, botId, events }) => {
    const order: string[] = [];
    await startBotTurn(makeCtx(storage, events), composerPayload(botId), '现在几点了', deps('noop', events, order));
    assert.equal(statuses(events).includes(COMPRESSING_ASSISTANT_STATUS_ZH), false);
  });
}

// Compression fails: compressing shown, then cleared by turn end (never left hanging)
{
  await withBot(async ({ storage, botId, events }) => {
    const order: string[] = [];
    await assert.rejects(
      startBotTurn(makeCtx(storage, events), composerPayload(botId), '现在几点了', deps('fail', events, order)),
    );
    const s = statuses(events);
    assert.equal(s.includes(COMPRESSING_ASSISTANT_STATUS_ZH), true);
    assert.equal(s.at(-1), '', 'placeholder cleared at turn end');
  });
}

// set_status disabled: no host compressing status
{
  await withBot(async ({ storage, botId, events }) => {
    const settings = storage.getSettings();
    storage.saveSettings({
      ...settings,
      tools: { ...settings.tools, set_status: { ...settings.tools.set_status, enabled: false } },
    });
    const order: string[] = [];
    await startBotTurn(makeCtx(storage, events), composerPayload(botId), '现在几点了', deps('compress', events, order));
    assert.deepEqual(nonempty(events), []);
  });
}

// Quiet origin: no host compressing status
{
  await withBot(async ({ storage, botId, events }) => {
    const order: string[] = [];
    await startBotTurn(
      makeCtx(storage, events),
      { botId, text: '继续未完成任务', origin: 'auto_continue' },
      '继续未完成任务',
      deps('compress', events, order),
    );
    assert.deepEqual(nonempty(events), []);
  });
}

console.log('startBotTurnCompressingStatus.test.ts: ok');
