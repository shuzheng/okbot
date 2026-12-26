import assert from 'node:assert/strict';
import {
  SESSION_LIST_ENTER_DURATION_MS,
  SESSION_LIST_ENTER_MAX_INDEX,
  SESSION_LIST_ENTER_STAGGER_MS,
  buildSessionListEnterOrder,
  claimSessionListEntrance,
  finishSessionListEntrance,
  resetSessionListEntranceGateForTests,
  sessionEnterStyle,
  sessionListEnterWindowMs,
  sessionListEntranceRemainingMs,
} from './sessionListEntrance';

// --- visual order: pins → sections (header, rows) → hidden header → hidden rows
{
  const order = buildSessionListEnterOrder({
    pinnedIds: ['bot:p1', 'bot:p2'],
    sections: [
      { groupId: 'g1', showHeader: true, expanded: true, itemIds: ['bot:a'] },
      { groupId: 'g2', showHeader: true, expanded: false, itemIds: ['bot:collapsed'] },
      { groupId: '__ungrouped__', showHeader: true, expanded: true, itemIds: ['squad:s'] },
    ],
    hiddenIds: ['bot:h'],
    hiddenExpanded: false,
  });
  assert.deepEqual(
    [...order.entries()],
    [
      ['pin:bot:p1', 0],
      ['pin:bot:p2', 1],
      ['group:g1', 2],
      ['bot:a', 3],
      ['group:g2', 4], // collapsed rows skipped
      ['group:__ungrouped__', 5],
      ['squad:s', 6],
      ['group:__hidden__', 7], // collapsed hidden rows skipped
    ],
  );
}

// --- no custom groups: no headers, flat list
{
  const order = buildSessionListEnterOrder({
    pinnedIds: [],
    sections: [{ groupId: '__ungrouped__', showHeader: false, expanded: true, itemIds: ['bot:a', 'bot:b'] }],
    hiddenIds: ['bot:h'],
    hiddenExpanded: true,
  });
  assert.deepEqual(
    [...order.entries()],
    [
      ['bot:a', 0],
      ['bot:b', 1],
      ['group:__hidden__', 2],
      ['bot:h', 3],
    ],
  );
}

// --- window length caps the stagger
assert.equal(sessionListEnterWindowMs(0), SESSION_LIST_ENTER_DURATION_MS);
assert.equal(sessionListEnterWindowMs(1), SESSION_LIST_ENTER_DURATION_MS);
assert.equal(
  sessionListEnterWindowMs(4),
  3 * SESSION_LIST_ENTER_STAGGER_MS + SESSION_LIST_ENTER_DURATION_MS,
);
assert.equal(
  sessionListEnterWindowMs(200),
  SESSION_LIST_ENTER_MAX_INDEX * SESSION_LIST_ENTER_STAGGER_MS + SESSION_LIST_ENTER_DURATION_MS,
);

// --- style helper clamps index and preserves base style
{
  const order = new Map([['bot:x', 40]]);
  assert.deepEqual(sessionEnterStyle(null, 'bot:x'), undefined);
  assert.deepEqual(sessionEnterStyle(order, 'bot:missing'), undefined);
  assert.deepEqual(sessionEnterStyle(order, 'bot:x'), { '--session-enter-i': SESSION_LIST_ENTER_MAX_INDEX });
  const base = { position: 'absolute' as const };
  assert.deepEqual(sessionEnterStyle(order, 'bot:x', base), {
    position: 'absolute',
    '--session-enter-i': SESSION_LIST_ENTER_MAX_INDEX,
  });
}

// --- gate: waits for rows, plays once, never replays
{
  resetSessionListEntranceGateForTests();
  assert.equal(claimSessionListEntrance(false, false, 1000, 0), false, 'empty list: wait');
  assert.equal(claimSessionListEntrance(true, false, 1000, 100), true, 'first rows: play');
  assert.equal(claimSessionListEntrance(true, false, 1000, 300), true, 'still within window');
  assert.equal(sessionListEntranceRemainingMs(1000, 300), 800);
  finishSessionListEntrance();
  assert.equal(claimSessionListEntrance(true, false, 1000, 400), false, 'after finish: no replay');
  resetSessionListEntranceGateForTests();
}

// --- gate: remount after the window does not replay
{
  resetSessionListEntranceGateForTests();
  assert.equal(claimSessionListEntrance(true, false, 1000, 0), true);
  assert.equal(claimSessionListEntrance(true, false, 1000, 1500), false, 'window elapsed');
  resetSessionListEntranceGateForTests();
}

// --- gate: reduced motion skips and stays done
{
  resetSessionListEntranceGateForTests();
  assert.equal(claimSessionListEntrance(true, true, 1000, 0), false);
  assert.equal(claimSessionListEntrance(true, false, 1000, 10), false, 'no later replay');
  resetSessionListEntranceGateForTests();
}

console.log('sessionListEntrance.test.ts ok');
