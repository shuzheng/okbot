import assert from 'node:assert/strict';
import { waitForValue } from './waitForValue';

{
  let t = 0;
  const sleeps: number[] = [];
  const result = await waitForValue(() => 'ready', {
    timeoutMs: 1000,
    now: () => t,
    sleep: async (ms) => {
      sleeps.push(ms);
      t += ms;
    },
  });
  assert.equal(result, 'ready');
  assert.deepEqual(sleeps, []);
}

{
  let t = 0;
  let n = 0;
  const result = await waitForValue(() => (n >= 3 ? 'ok' : null), {
    timeoutMs: 1000,
    intervalMs: 50,
    now: () => t,
    sleep: async (ms) => {
      n += 1;
      t += ms;
    },
  });
  assert.equal(result, 'ok');
  assert.equal(n, 3);
}

{
  let t = 0;
  const result = await waitForValue(() => null, {
    timeoutMs: 120,
    intervalMs: 50,
    now: () => t,
    sleep: async (ms) => {
      t += ms;
    },
  });
  assert.equal(result, null);
  assert.equal(t, 120);
}

console.log('waitForValue.test.ts: ok');
