import assert from 'node:assert/strict';

/** Minimal document stub — desktop tests run in plain Node (no jsdom). */
function installDocumentStub() {
  const classes = new Set<string>();
  const classList = {
    add: (name: string) => {
      classes.add(name);
    },
    remove: (name: string) => {
      classes.delete(name);
    },
    contains: (name: string) => classes.has(name),
    toggle: (name: string, force?: boolean) => {
      const on = force ?? !classes.has(name);
      if (on) classes.add(name);
      else classes.delete(name);
      return on;
    },
  };
  const doc = {
    documentElement: { classList },
  };
  (globalThis as { document?: typeof doc }).document = doc;
  (globalThis as { window?: { addEventListener: Function; removeEventListener: Function } }).window = {
    addEventListener() {},
    removeEventListener() {},
  };
  return classes;
}

const classes = installDocumentStub();

const {
  beginLayoutAnim,
  installWindowResizeGate,
  isLayoutAnimating,
  isLayoutBusy,
  isWindowResizing,
  subscribeLayoutBusyGate,
} = await import('./windowResizeGate');

{
  installWindowResizeGate();
  const events: string[] = [];
  const unsub = subscribeLayoutBusyGate({
    onBusy: () => events.push('busy'),
    onSettle: () => events.push('settle'),
  });

  assert.equal(isLayoutBusy(), false);
  const end = beginLayoutAnim(30);
  assert.equal(isLayoutAnimating(), true);
  assert.equal(isLayoutBusy(), true);
  assert.equal(isWindowResizing(), false);
  assert.equal(classes.has('is-layout-animating'), true);
  assert.deepEqual(events, ['busy']);

  end();
  assert.equal(isLayoutAnimating(), false);
  assert.equal(isLayoutBusy(), false);
  assert.equal(classes.has('is-layout-animating'), false);
  assert.deepEqual(events, ['busy', 'settle']);

  unsub();
  console.log('ok beginLayoutAnim parks and settles');
}

{
  const end1 = beginLayoutAnim(1000);
  const end2 = beginLayoutAnim(1000);
  assert.equal(isLayoutAnimating(), true);
  end1();
  assert.equal(isLayoutAnimating(), true);
  assert.equal(classes.has('is-layout-animating'), true);
  end2();
  assert.equal(isLayoutAnimating(), false);
  assert.equal(classes.has('is-layout-animating'), false);
  console.log('ok beginLayoutAnim refcount');
}

{
  const end = beginLayoutAnim(1000);
  end();
  end();
  assert.equal(isLayoutAnimating(), false);
  console.log('ok beginLayoutAnim end idempotent');
}
