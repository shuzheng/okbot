import { useEffect, type RefObject } from 'react';
import { updateScrollFade } from '../utils/scrollFade';
import { isLayoutBusy, subscribeLayoutBusyGate } from '../utils/windowResizeGate';

export function useScrollFade(ref: RefObject<HTMLElement | null>, deps: unknown[] = []) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const sync = () => {
      // Mask-image toggles are expensive during live window resize / sidebar
      // width ease / drawer slide; defer to settle.
      if (isLayoutBusy()) return;
      updateScrollFade(el);
    };
    sync();
    el.addEventListener('scroll', sync, { passive: true });
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(sync) : null;
    const mo =
      typeof MutationObserver !== 'undefined'
        ? new MutationObserver(sync)
        : null;
    const observe = () => {
      ro?.observe(el);
      mo?.observe(el, { childList: true, subtree: true, characterData: true });
    };
    const disconnect = () => {
      ro?.disconnect();
      mo?.disconnect();
    };
    // While layout is busy, drop observers entirely so Chromium reflow does
    // not pay for N JS callbacks that only early-return.
    let watching = !isLayoutBusy();
    if (watching) observe();
    const unsub = subscribeLayoutBusyGate({
      onBusy: () => {
        if (!watching) return;
        watching = false;
        disconnect();
      },
      onSettle: () => {
        if (!watching) {
          watching = true;
          observe();
        }
        sync();
      },
    });
    return () => {
      el.removeEventListener('scroll', sync);
      disconnect();
      unsub();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}
