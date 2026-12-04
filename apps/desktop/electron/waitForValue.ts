/** Poll until `pick` returns a value or `timeoutMs` elapses. */

export async function waitForValue<T>(
  pick: () => T | null | undefined,
  options: {
    timeoutMs: number;
    intervalMs?: number;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
  },
): Promise<T | null> {
  const intervalMs = Math.max(1, options.intervalMs ?? 50);
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const deadline = now() + Math.max(0, options.timeoutMs);
  for (;;) {
    const value = pick();
    if (value != null) return value;
    const remaining = deadline - now();
    if (remaining <= 0) return null;
    await sleep(Math.min(intervalMs, remaining));
  }
}
