/**
 * Shared layout-busy gate for the renderer.
 *
 * Two sources park expensive per-frame work without a React re-render:
 *
 * 1) Live Electron window-edge drag → `html.is-window-resizing`
 *    (also freezes `--sidebar-w` transition; see app.css).
 * 2) Intentional layout animations → `html.is-layout-animating`
 *    - sidebar `--sidebar-w` ease (click toggle / snap / auto-collapse)
 *    - right form-drawer margin slide (assistant / squad edit)
 *    Parks frost / scroll-fade masks / observers only; keeps the width and
 *    drawer animations themselves running.
 *
 * `isLayoutBusy()` is true for either. Consumers skip per-frame JS while busy
 * and flush once on settle (when BOTH sources are idle). Sidebar
 * auto-collapse still uses `.is-sidebar-auto-animating` to re-enable the
 * `--sidebar-w` transition under `is-window-resizing`.
 *
 * Call `installWindowResizeGate()` once from main.tsx so the class toggles
 * even before chat effects subscribe.
 */

const WINDOW_SETTLE_MS = 120;

let windowResizing = false;
let windowSettleTimer: ReturnType<typeof setTimeout> | null = null;
let windowListening = 0;

let layoutAnimCount = 0;
const layoutAnimEnds = new Set<() => void>();

const settleListeners = new Set<() => void>();
const busyStartListeners = new Set<() => void>();

function isBusy(): boolean {
  return windowResizing || layoutAnimCount > 0;
}

function notifyBusyStart() {
  for (const fn of [...busyStartListeners]) {
    try {
      fn();
    } catch {
      /* ignore listener errors */
    }
  }
}

function notifySettle() {
  for (const fn of [...settleListeners]) {
    try {
      fn();
    } catch {
      /* ignore listener errors */
    }
  }
}

function maybeSettle() {
  if (isBusy()) return;
  notifySettle();
}

function onWindowResize() {
  if (!windowResizing) {
    const wasBusy = isBusy();
    windowResizing = true;
    document.documentElement.classList.add('is-window-resizing');
    if (!wasBusy) notifyBusyStart();
  }
  if (windowSettleTimer != null) clearTimeout(windowSettleTimer);
  windowSettleTimer = setTimeout(() => {
    windowSettleTimer = null;
    if (!windowResizing) return;
    windowResizing = false;
    document.documentElement.classList.remove('is-window-resizing');
    maybeSettle();
  }, WINDOW_SETTLE_MS);
}

/** True only while the OS window edge is being dragged. */
export function isWindowResizing(): boolean {
  return windowResizing;
}

/** True while a sidebar/drawer layout animation has parked frost/observers. */
export function isLayoutAnimating(): boolean {
  return layoutAnimCount > 0;
}

/** True while window-resize OR a layout animation is in flight. */
export function isLayoutBusy(): boolean {
  return isBusy();
}

/**
 * Park frost / observers for an intentional layout animation (~sidebar width
 * or form-drawer slide). Refcounted; returns an idempotent `end()` that also
 * runs on a timeout fallback of `durationMs`.
 */
export function beginLayoutAnim(durationMs: number): () => void {
  if (typeof document === 'undefined') return () => {};
  const ms = Math.max(0, Number(durationMs) || 0);
  const wasBusy = isBusy();
  layoutAnimCount += 1;
  document.documentElement.classList.add('is-layout-animating');
  if (!wasBusy) notifyBusyStart();

  let done = false;
  const end = () => {
    if (done) return;
    done = true;
    if (timer != null) clearTimeout(timer);
    layoutAnimEnds.delete(end);
    layoutAnimCount = Math.max(0, layoutAnimCount - 1);
    if (layoutAnimCount === 0) {
      document.documentElement.classList.remove('is-layout-animating');
    }
    maybeSettle();
  };
  layoutAnimEnds.add(end);
  const timer = ms > 0 ? setTimeout(end, ms) : null;
  if (ms <= 0) end();
  return end;
}

type LayoutBusyHandlers = {
  /** Fired when the UI enters busy (0 → busy). */
  onBusy?: () => void;
  /** Fired when both window-resize and layout anim are idle again. */
  onSettle?: () => void;
};

/**
 * Subscribe to layout-busy start/settle. Starts the shared window listener on
 * first subscriber; tears it down when the last one unsubscribes.
 */
export function subscribeLayoutBusyGate(handlers: LayoutBusyHandlers): () => void {
  const onBusy = handlers.onBusy;
  const onSettle = handlers.onSettle;
  if (onBusy) busyStartListeners.add(onBusy);
  if (onSettle) settleListeners.add(onSettle);
  if (windowListening === 0) {
    window.addEventListener('resize', onWindowResize);
  }
  windowListening += 1;
  return () => {
    if (onBusy) busyStartListeners.delete(onBusy);
    if (onSettle) settleListeners.delete(onSettle);
    windowListening -= 1;
    if (windowListening <= 0) {
      windowListening = 0;
      window.removeEventListener('resize', onWindowResize);
      if (windowSettleTimer != null) {
        clearTimeout(windowSettleTimer);
        windowSettleTimer = null;
      }
      if (windowResizing) {
        windowResizing = false;
        document.documentElement.classList.remove('is-window-resizing');
      }
      for (const end of [...layoutAnimEnds]) end();
      layoutAnimEnds.clear();
      layoutAnimCount = 0;
      document.documentElement.classList.remove('is-layout-animating');
    }
  };
}

/**
 * Back-compat: settle-only subscription used by older call sites.
 * Prefer `subscribeLayoutBusyGate` for new code (needs onBusy to drop observers).
 */
export function subscribeWindowResizeGate(onSettle: () => void): () => void {
  return subscribeLayoutBusyGate({ onSettle });
}

/** Keep the gate listening for the page lifetime (no React dependency). */
let bootUnsub: (() => void) | null = null;
export function installWindowResizeGate(): void {
  if (typeof window === 'undefined') return;
  if (bootUnsub) return;
  bootUnsub = subscribeLayoutBusyGate({});
}
