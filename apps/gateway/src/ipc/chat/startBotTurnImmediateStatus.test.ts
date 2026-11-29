/**
 * Host emits the generic set_status placeholder on send, before topic detect,
 * compression, and the model run. Later model set_status updates the same slot.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RuntimeEvent } from '@okbot/shared';
import type { RunAgentChatInput, RunChatResult } from '@okbot/agent';
import { FileStorage } from '../../storage/FileStorage';
import { resetMaintenanceCountersForTests } from '../../storage/maintenanceSchedule';
import { resetOwnerRunQueuesForTests } from '../ownerRuns';
import { resetSoftSteerStateForTests } from '../softSteerGate';
import { startBotTurn, type StartBotTurnDeps } from './startBotTurn';
import {
  IMMEDIATE_ASSISTANT_STATUS_EN,
  IMMEDIATE_ASSISTANT_STATUS_ZH,
  type ChatStartPayload,
} from './turnContext';
import type { IpcContext } from '../context';

resetOwnerRunQueuesForTests();
resetSoftSteerStateForTests();

type StatusEvent = Extract<RuntimeEvent, { type: 'assistant_status' }>;

function isStatus(event: RuntimeEvent): event is StatusEvent {
  return event.type === 'assistant_status';
}

function nonemptyStatus(events: RuntimeEvent[]): StatusEvent[] {
  return events.filter(isStatus).filter((e) => (e.status || '').trim());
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

function stubCompress(
  order: string[],
  events?: RuntimeEvent[],
  expectedImmediate?: string,
): Pick<
  StartBotTurnDeps,
  'resolveTopicCompressForce' | 'ensureSessionCompressed'
> {
  const resolveTopic: NonNullable<StartBotTurnDeps['resolveTopicCompressForce']> = async () => {
    if (events && expectedImmediate) {
      const already = nonemptyStatus(events).some((e) => e.status === expectedImmediate);
      assert.equal(already, true, 'placeholder must be emitted before topic detect');
    }
    order.push('resolveTopicCompressForce');
    return undefined;
  };
  const ensure: NonNullable<StartBotTurnDeps['ensureSessionCompressed']> = async () => {
    if (events && expectedImmediate) {
      const already = nonemptyStatus(events).some((e) => e.status === expectedImmediate);
      assert.equal(already, true, 'placeholder must be emitted before compression');
    }
    order.push('ensureSessionCompressed');
    return {
      sessionSummary: '',
      summaryState: null,
      didCompress: false,
      omitRecordIds: [],
    };
  };
  return {
    resolveTopicCompressForce: resolveTopic,
    ensureSessionCompressed: ensure,
  };
}

function stubRun(
  order: string[],
  onRun?: (input: RunAgentChatInput) => void,
): NonNullable<StartBotTurnDeps['runAgentChat']> {
  return async (input) => {
    order.push('runAgentChat');
    onRun?.(input);
    return { content: '' } satisfies RunChatResult;
  };
}

async function withBot(
  fn: (opts: { storage: FileStorage; botId: string; events: RuntimeEvent[] }) => Promise<void>,
): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'okbot-immediate-status-'));
  const storage = new FileStorage(root);
  const bot = storage.createBot({ name: 'T' });
  storage.finishBotOnboarding(bot.id);
  const events: RuntimeEvent[] = [];
  const origError = console.error;
  console.error = (...args: unknown[]) => {
    const first = String(args[0] ?? '');
    if (first.includes('SOUL.md/skills/memory refresh failed')) return;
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

const composerPayload = (botId: string, extra: Partial<ChatStartPayload> = {}): ChatStartPayload => ({
  botId,
  text: '现在几点了',
  origin: 'composer',
  ...extra,
});

// On send: generic placeholder is emitted before topic detect / compress / model
{
  await withBot(async ({ storage, botId, events }) => {
    const order: string[] = [];
    let modelStatus: ReturnType<NonNullable<RunAgentChatInput['setAssistantStatus']>> | undefined;
    const ctx = makeCtx(storage, events);
    const result = await startBotTurn(ctx, composerPayload(botId), '现在几点了', {
      ...stubCompress(order, events, IMMEDIATE_ASSISTANT_STATUS_ZH),
      runAgentChat: stubRun(order, (input) => {
        modelStatus = input.setAssistantStatus?.('正在查看记忆');
      }),
    });
    assert.equal(result.superseded, undefined);

    const firstNonempty = nonemptyStatus(events)[0];
    assert.ok(firstNonempty, 'host must emit a placeholder on send');
    assert.equal(firstNonempty.status, IMMEDIATE_ASSISTANT_STATUS_ZH);
    assert.equal(firstNonempty.messageId, events.find((e) => e.type === 'turn_started')?.assistantMessageId);

    const firstStatusAt = events.findIndex((e) => isStatus(e) && (e.status || '').trim());
    const turnStartedAt = events.findIndex((e) => e.type === 'turn_started');
    const userAt = events.findIndex((e) => e.type === 'user_message');
    assert.ok(turnStartedAt >= 0 && turnStartedAt < firstStatusAt);
    assert.ok(userAt >= 0 && userAt < firstStatusAt);
    assert.deepEqual(order, [
      'resolveTopicCompressForce',
      'ensureSessionCompressed',
      'runAgentChat',
    ]);
    // The host status event is recorded before those hooks run.
    const statusBeforeHooks = events
      .slice(0, firstStatusAt + 1)
      .some((e) => isStatus(e) && e.status === IMMEDIATE_ASSISTANT_STATUS_ZH);
    assert.equal(statusBeforeHooks, true);
    assert.equal(order[0], 'resolveTopicCompressForce');

    // Later model set_status updates the same placeholder, not a second bubble
    assert.equal(modelStatus, 'ok');
    const statuses = nonemptyStatus(events);
    assert.equal(statuses.length, 2);
    assert.equal(statuses[0]!.messageId, statuses[1]!.messageId);
    assert.equal(statuses[0]!.runId, statuses[1]!.runId);
    assert.equal(statuses[1]!.status, '正在查看记忆');
  });
}

// Soft-steer replacement also shows the immediate placeholder
{
  await withBot(async ({ storage, botId, events }) => {
    const order: string[] = [];
    const ctx = makeCtx(storage, events);
    await startBotTurn(
      ctx,
      composerPayload(botId, { softSteered: true, text: '改成查天气' }),
      '改成查天气',
      {
        ...stubCompress(order),
        runAgentChat: stubRun(order),
      },
    );
    const first = nonemptyStatus(events)[0];
    assert.ok(first);
    assert.equal(first.status, IMMEDIATE_ASSISTANT_STATUS_ZH);
    assert.deepEqual(order[0], 'resolveTopicCompressForce');
    const firstStatusAt = events.findIndex((e) => isStatus(e) && (e.status || '').trim());
    assert.ok(firstStatusAt >= 0);
  });
}

// English UI language (getUiSettings) uses the English generic copy
{
  await withBot(async ({ storage, botId, events }) => {
    const order: string[] = [];
    const ctx = makeCtx(storage, events);
    ctx.getUiSettings = () => ({ ...storage.getSettings(), language: 'en' });
    await startBotTurn(ctx, composerPayload(botId), '现在几点了', {
      ...stubCompress(order),
      runAgentChat: stubRun(order),
    });
    assert.equal(nonemptyStatus(events)[0]!.status, IMMEDIATE_ASSISTANT_STATUS_EN);
  });
}

// set_status disabled: no host placeholder
{
  await withBot(async ({ storage, botId, events }) => {
    const settings = storage.getSettings();
    storage.saveSettings({
      ...settings,
      tools: {
        ...settings.tools,
        set_status: { ...settings.tools.set_status, enabled: false },
      },
    });
    const order: string[] = [];
    const ctx = makeCtx(storage, events);
    await startBotTurn(ctx, composerPayload(botId), '现在几点了', {
      ...stubCompress(order),
      runAgentChat: stubRun(order),
    });
    assert.deepEqual(nonemptyStatus(events), []);
    assert.equal(order.includes('runAgentChat'), true);
  });
}

// Quiet origins do not newly flash a host placeholder
{
  await withBot(async ({ storage, botId, events }) => {
    const order: string[] = [];
    const ctx = makeCtx(storage, events);
    await startBotTurn(
      ctx,
      { botId, text: '继续未完成任务', origin: 'auto_continue' },
      '继续未完成任务',
      {
        ...stubCompress(order),
        runAgentChat: stubRun(order),
      },
    );
    assert.deepEqual(nonemptyStatus(events), []);
    assert.equal(events.some((e) => e.type === 'user_message'), false);
    assert.equal(order.includes('runAgentChat'), true);
  });
}

console.log('startBotTurnImmediateStatus.test.ts: ok');
