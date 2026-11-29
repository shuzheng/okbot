/** Context occupancy, never cumulative billing totals. No prompts or credentials. */
export type ContextRequestSample = {
  kind: 'request'; at: string; model: string; limit: number;
  tokens: number; source: 'api' | 'estimate'; status: 'ok' | 'error';
};
export type ContextCompressionSample = {
  kind: 'compression'; at: string; model: string; limit: number;
  before: number; after: number; source: 'estimate'; reason: 'ratio' | 'newTopic' | 'forced';
};
export type ContextUsageSample = ContextRequestSample | ContextCompressionSample;
export type ContextUsageEvent = ContextUsageSample & { id: string; order?: number };
export type ContextUsageHistory = { events: ContextUsageEvent[]; truncated: boolean };
export type ContextUsagePoint = {
  at: string; tokens: number; limit: number; model: string; source: 'api' | 'estimate';
  eventId: string; phase: 'request' | 'before' | 'after'; reason?: ContextCompressionSample['reason'];
};

/** Stable equal-time order. A compression is an indivisible before/after pair. */
export function contextUsagePoints(events: ContextUsageEvent[]): ContextUsagePoint[] {
  return events.map((event, index) => ({ event, index }))
    .sort((a, b) => Date.parse(a.event.at) - Date.parse(b.event.at) || (a.event.order ?? a.index) - (b.event.order ?? b.index))
    .flatMap(({ event: e }): ContextUsagePoint[] => {
      const base = { at: e.at, limit: e.limit, model: e.model, source: e.source, eventId: e.id };
      return e.kind === 'request'
        ? [{ ...base, tokens: e.tokens, phase: 'request' }]
        : [
          { ...base, tokens: e.before, phase: 'before', reason: e.reason },
          { ...base, tokens: e.after, phase: 'after', reason: e.reason },
        ];
    });
}
