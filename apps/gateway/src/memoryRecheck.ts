/**
 * Low-frequency offline memory recheck.
 *
 * Post-turn refreshMemories only sees the last few messages. This pass runs in
 * the background at most once per bot per day, only while that bot is idle, and
 * gives the model a longer stretch of earlier session.jsonl messages together
 * with current memory (global + bot). The model may correct wrong memories,
 * update stale ones, merge duplicates, and demote contradicted / duplicate rows
 * to superseded candidates. It never deletes and never posts chat messages.
 *
 * State: <botDir>/memory-recheck.json { lastCheckedAt, lastMessageId }.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  resolveModelConfig,
  type ChatMessage,
  type MemoryEntry,
  type ResolvedModelConfig,
} from '@okbot/shared';
import {
  buildModelSessionId,
  refreshMemories,
  type MemoryRefreshResult,
} from '@okbot/agent';
import type { FileStorage } from './storage/FileStorage';
import { ownerHasRuns, withOwnerMaintenanceLock, type AbortControllerMap } from './ipc/ownerRuns';
import { applyMemoryDemotions, upsertBotMemoriesFromEntries } from './ipc/chatMaintenance';
import { consolidateMemoriesForBot } from './storage/memoryConsolidate';

/** Each bot is rechecked at most once per 24h. */
export const MEMORY_RECHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** Background timer wakes every 30 min to look for due + idle bots. */
export const MEMORY_RECHECK_TICK_MS = 30 * 60 * 1000;
/** Bot counts as idle when its last message is at least 10 min old and no run is active. */
export const MEMORY_RECHECK_IDLE_MS = 10 * 60 * 1000;
/** Delay the first check after startup so launch is not competing with model calls. */
export const MEMORY_RECHECK_START_DELAY_MS = 2 * 60 * 1000;
/** Earlier-log window handed to the model (post-turn refresh sees ~2). */
export const MEMORY_RECHECK_MESSAGE_LIMIT = 80;
export const MEMORY_RECHECK_MAX_CHARS = 12_000;

export type MemoryRecheckState = {
  lastCheckedAt: string | null;
  lastMessageId: string | null;
};

export function memoryRecheckStatePath(storage: FileStorage, botId: string): string {
  return path.join(storage.ownerDir(botId), 'memory-recheck.json');
}

export function readMemoryRecheckState(storage: FileStorage, botId: string): MemoryRecheckState {
  try {
    const raw = JSON.parse(fs.readFileSync(memoryRecheckStatePath(storage, botId), 'utf8')) as Partial<MemoryRecheckState>;
    return {
      lastCheckedAt: typeof raw.lastCheckedAt === 'string' ? raw.lastCheckedAt : null,
      lastMessageId: typeof raw.lastMessageId === 'string' ? raw.lastMessageId : null,
    };
  } catch {
    return { lastCheckedAt: null, lastMessageId: null };
  }
}

export function writeMemoryRecheckState(storage: FileStorage, botId: string, state: MemoryRecheckState): void {
  const file = memoryRecheckStatePath(storage, botId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(state, null, 2) + '\n', 'utf8');
}

function dialogueMessages(messages: ChatMessage[]): ChatMessage[] {
  return messages.filter(
    (m) => (m.role === 'user' || m.role === 'assistant') && (m.content || '').trim(),
  );
}

export type MemoryRecheckDecision =
  | { due: true; lastMessageId: string; messages: ChatMessage[] }
  | { due: false; reason: 'busy' | 'no_messages' | 'not_idle' | 'too_soon' | 'no_new_messages' };

/** Pure scheduling decision: due only when idle, ≥24h since last check, and new chat since then. */
export function decideMemoryRecheck(input: {
  now: number;
  busy: boolean;
  state: MemoryRecheckState;
  messages: ChatMessage[];
  intervalMs?: number;
  idleMs?: number;
}): MemoryRecheckDecision {
  if (input.busy) return { due: false, reason: 'busy' };
  const msgs = dialogueMessages(input.messages);
  const last = msgs[msgs.length - 1];
  if (!last) return { due: false, reason: 'no_messages' };
  const lastTs = Date.parse(last.createdAt || '');
  const idleMs = input.idleMs ?? MEMORY_RECHECK_IDLE_MS;
  if (Number.isFinite(lastTs) && input.now - lastTs < idleMs) {
    return { due: false, reason: 'not_idle' };
  }
  const checkedTs = input.state.lastCheckedAt ? Date.parse(input.state.lastCheckedAt) : NaN;
  const intervalMs = input.intervalMs ?? MEMORY_RECHECK_INTERVAL_MS;
  if (Number.isFinite(checkedTs) && input.now - checkedTs < intervalMs) {
    return { due: false, reason: 'too_soon' };
  }
  if (input.state.lastMessageId && input.state.lastMessageId === last.id) {
    return { due: false, reason: 'no_new_messages' };
  }
  return { due: true, lastMessageId: last.id, messages: msgs };
}

function memorySignature(storage: FileStorage, botId: string): string {
  const row = (e: MemoryEntry) => [e.id, e.memory, e.tier ?? '', e.pinned ? 1 : 0, e.superseded ? 1 : 0].join('|');
  return JSON.stringify([
    storage.listGlobalMemories().map(row),
    storage.listBotMemories(botId).map(row),
  ]);
}

function capMessagesByChars(messages: ChatMessage[], maxChars: number): ChatMessage[] {
  let total = 0;
  const out: ChatMessage[] = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    total += (m.content || '').length;
    if (out.length && total > maxChars) break;
    out.push(m);
  }
  return out.reverse();
}

export type MemoryRecheckModelCall = (input: {
  botId: string;
  botName: string;
  model: ResolvedModelConfig;
  existingGlobal: MemoryEntry[];
  existingBot: MemoryEntry[];
  messages: ChatMessage[];
}) => Promise<MemoryRefreshResult>;

const defaultModelCall: MemoryRecheckModelCall = (input) =>
  refreshMemories({
    sessionId: buildModelSessionId(input.botId),
    model: input.model,
    botId: input.botId,
    botName: input.botName,
    existingGlobal: input.existingGlobal,
    existingBot: input.existingBot,
    recentMessages: input.messages,
    recentMessageLimit: Math.max(1, input.messages.length),
    mode: 'recheck',
  });

export type MemoryRecheckOutcome =
  | { ran: false; reason: string }
  | { ran: true; upserts: number; demoted: number };

/** Run one offline recheck for a bot if it is due and idle. Never throws. */
export async function runMemoryRecheckForBot(input: {
  storage: FileStorage;
  botId: string;
  abortControllers: AbortControllerMap;
  now?: number;
  callModel?: MemoryRecheckModelCall;
}): Promise<MemoryRecheckOutcome> {
  const { storage, botId } = input;
  const now = input.now ?? Date.now();
  try {
    const bot = storage.listBots().find((b) => b.id === botId);
    if (!bot) return { ran: false, reason: 'missing_bot' };
    const page = storage.getMessagesPage(botId, { limit: MEMORY_RECHECK_MESSAGE_LIMIT });
    const state = readMemoryRecheckState(storage, botId);
    const decision = decideMemoryRecheck({
      now,
      busy: ownerHasRuns(input.abortControllers, botId),
      state,
      messages: page.messages,
    });
    if (!decision.due) return { ran: false, reason: decision.reason };

    const settings = storage.getSettings();
    const model = resolveModelConfig(settings.model, {
      providerId: bot.providerId,
      modelId: bot.modelId,
    });
    const before = memorySignature(storage, botId);
    const messages = capMessagesByChars(decision.messages, MEMORY_RECHECK_MAX_CHARS).map((m) => ({
      ...m,
      content: m.createdAt ? '[' + m.createdAt + '] ' + (m.content || '') : m.content,
    }));
    const result = await (input.callModel ?? defaultModelCall)({
      botId,
      botName: bot.name,
      model,
      existingGlobal: storage.listGlobalMemories(),
      existingBot: storage.listBotMemories(botId),
      messages,
    });

    return await withOwnerMaintenanceLock(botId, async () => {
      if (!storage.listBots().some((b) => b.id === botId)) return { ran: false, reason: 'missing_bot' };
      // A turn started or memory changed while the model was thinking: drop this
      // result (do not record the check) and retry on a later tick.
      if (ownerHasRuns(input.abortControllers, botId)) return { ran: false, reason: 'busy' };
      if (memorySignature(storage, botId) !== before) return { ran: false, reason: 'memory_changed' };
      let upserts = 0;
      let demoted = 0;
      if (result.action === 'upsert') {
        upsertBotMemoriesFromEntries(storage, botId, result.entries);
        upserts = result.entries.length;
        demoted = applyMemoryDemotions(storage, botId, result.demote);
      }
      consolidateMemoriesForBot(storage, botId);
      writeMemoryRecheckState(storage, botId, {
        lastCheckedAt: new Date(now).toISOString(),
        lastMessageId: decision.lastMessageId,
      });
      return { ran: true, upserts, demoted };
    });
  } catch (err) {
    console.error('[okbot] memory recheck failed', botId, err);
    return { ran: false, reason: 'error' };
  }
}

/** Check every bot once; sequential so at most one background model call at a time. */
export async function runMemoryRecheckSweep(input: {
  storage: FileStorage;
  abortControllers: AbortControllerMap;
  now?: number;
  callModel?: MemoryRecheckModelCall;
  stopped?: () => boolean;
}): Promise<MemoryRecheckOutcome[]> {
  const out: MemoryRecheckOutcome[] = [];
  let bots: Array<{ id: string }> = [];
  try {
    bots = input.storage.listBots();
  } catch (err) {
    console.error('[okbot] memory recheck list bots failed', err);
    return out;
  }
  for (const bot of bots) {
    if (input.stopped?.()) break;
    out.push(
      await runMemoryRecheckForBot({
        storage: input.storage,
        botId: bot.id,
        abortControllers: input.abortControllers,
        now: input.now,
        callModel: input.callModel,
      }),
    );
  }
  return out;
}

export function startMemoryRecheckTicker(deps: {
  storage: FileStorage;
  abortControllers: AbortControllerMap;
  tickMs?: number;
  startDelayMs?: number;
  callModel?: MemoryRecheckModelCall;
}): () => void {
  let stopped = false;
  let running = false;
  const sweep = async () => {
    if (stopped || running) return;
    running = true;
    try {
      await runMemoryRecheckSweep({
        storage: deps.storage,
        abortControllers: deps.abortControllers,
        callModel: deps.callModel,
        stopped: () => stopped,
      });
    } finally {
      running = false;
    }
  };
  const startTimer = setTimeout(() => {
    void sweep();
  }, Math.max(0, deps.startDelayMs ?? MEMORY_RECHECK_START_DELAY_MS));
  startTimer.unref?.();
  const timer = setInterval(() => {
    void sweep();
  }, Math.max(60_000, deps.tickMs ?? MEMORY_RECHECK_TICK_MS));
  timer.unref?.();
  return () => {
    stopped = true;
    clearTimeout(startTimer);
    clearInterval(timer);
  };
}
