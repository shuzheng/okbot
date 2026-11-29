import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { type ContextUsageHistory, type ContextUsageSample, type ContextUsageEvent } from '@okbot/shared';
import { writeJson } from './fs';

export const CONTEXT_USAGE_MAX_EVENTS = 5000;
let lastOrder = 0;
export function createContextUsageEvent(sample: ContextUsageSample): ContextUsageEvent {
  lastOrder = Math.max(lastOrder + 1, Date.now() * 1000);
  return { ...sample, id: randomUUID(), order: lastOrder };
}
/** An atomic bounded snapshot; absent file means recording has not started. */
export function readContextUsage(file: string): ContextUsageHistory {
  if (!fs.existsSync(file)) return { events: [], truncated: false };
  const value = JSON.parse(fs.readFileSync(file, 'utf8')) as ContextUsageHistory;
  const finite = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0;
  if (!Array.isArray(value.events) || value.events.some((e) =>
    !e || !e.id || !Number.isFinite(Date.parse(e.at)) || !e.model || !finite(e.limit) || e.limit <= 0 ||
    (e.kind === 'request' ? !finite(e.tokens) || !['api', 'estimate'].includes(e.source) || !['ok', 'error'].includes(e.status)
      : e.kind !== 'compression' || !finite(e.before) || !finite(e.after) || e.source !== 'estimate' || !['ratio', 'newTopic', 'forced'].includes(e.reason)),
  )) throw new Error('invalid_context_usage');
  return { events: value.events, truncated: value.truncated === true };
}

export function appendContextUsage(file: string, sample: ContextUsageSample): void {
  const previous = readContextUsage(file);
  const events = [...previous.events, createContextUsageEvent(sample)];
  writeJson(file, { events: events.slice(-CONTEXT_USAGE_MAX_EVENTS), truncated: previous.truncated || events.length > CONTEXT_USAGE_MAX_EVENTS });
}
