import { contextUsagePoints, type ContextUsageEvent } from '@okbot/shared';

export function buildContextUsageChart(events: ContextUsageEvent[], width = 900) {
  const points = contextUsagePoints(events);
  const left = 70, right = width - 60, top = 32, bottom = 300;
  if (!points.length) return null;
  const times = points.map((p) => Date.parse(p.at));
  const start = Math.min(...times), end = Math.max(...times);
  const maximumLimit = Math.max(...points.map((p) => p.limit));
  const yMax = Math.max(maximumLimit, ...points.map((p) => p.tokens)) * 1.08;
  const positioned = points.map((p, i) => ({ ...p,
    x: end === start ? (left + right) / 2 : left + (times[i] - start) / (end - start) * (right - left),
    y: bottom - p.tokens / yMax * (bottom - top),
    limitY: bottom - p.limit / yMax * (bottom - top),
  }));
  // Do not coalesce same-time points: before -> after is the actual vertical sawtooth.
  const path = positioned.map((p, i) => `${i ? 'L' : 'M'}${p.x},${p.y}`).join(' ');
  const limitPath = positioned.map((p, i) => i
    ? `H${p.x}V${p.limitY}` : `M${left},${p.limitY}H${p.x}`).join(' ') + ` H${right}`;
  return { points: positioned, path, limitPath, yMax, maximumLimit, left, right, top, bottom };
}

export function assistantDiagnosticMenuIds(enabled: boolean) {
  return enabled ? ['token-usage', 'turn-trace', 'context-compression'] as const : [];
}

export function contextHistoryState(loading: boolean, error: string | null, count: number) {
  return loading ? 'loading' : error ? 'error' : count ? 'ready' : 'empty';
}
