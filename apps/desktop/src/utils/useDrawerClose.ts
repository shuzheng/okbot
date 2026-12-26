import { useCallback, useEffect, useRef, useState, type AnimationEvent } from 'react';
import { beginLayoutAnim } from './windowResizeGate';

/** Match `.form-drawer` slide duration (okbot-drawer-in / okbot-drawer-out). */
export const DRAWER_ANIM_MS = 200;

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Slide-out + delayed unmount for right form drawers.
 * Call `requestClose` instead of the parent's onClose; fire parent only after
 * the out animation ends (or immediately when reduced-motion).
 *
 * Parks frost/observers via `beginLayoutAnim` for the open and close slides so
 * rapid toggle does not stack backdrop-filter + ResizeObserver work with the
 * margin animation.
 */
export function useDrawerClose(onClosed: () => void) {
  const [closing, setClosing] = useState(false);
  const onClosedRef = useRef(onClosed);
  onClosedRef.current = onClosed;
  const finishedRef = useRef(false);
  const endAnimRef = useRef<(() => void) | null>(null);
  const closeFallbackRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearCloseFallback = useCallback(() => {
    if (closeFallbackRef.current != null) {
      clearTimeout(closeFallbackRef.current);
      closeFallbackRef.current = null;
    }
  }, []);

  const endAnim = useCallback(() => {
    endAnimRef.current?.();
    endAnimRef.current = null;
  }, []);

  const parkAnim = useCallback((ms: number) => {
    endAnim();
    if (prefersReducedMotion()) return;
    endAnimRef.current = beginLayoutAnim(ms);
  }, [endAnim]);

  // Open slide: park for the in-animation.
  useEffect(() => {
    parkAnim(DRAWER_ANIM_MS + 40);
    return () => {
      clearCloseFallback();
      endAnim();
    };
  }, [parkAnim, clearCloseFallback, endAnim]);

  const finish = useCallback(() => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    clearCloseFallback();
    endAnim();
    onClosedRef.current();
  }, [clearCloseFallback, endAnim]);

  const requestClose = useCallback(() => {
    if (closing || finishedRef.current) return;
    if (prefersReducedMotion()) {
      finish();
      return;
    }
    parkAnim(DRAWER_ANIM_MS + 40);
    setClosing(true);
    clearCloseFallback();
    // animationend can miss if the node unmounts mid-flight; timeout guarantees finish.
    closeFallbackRef.current = setTimeout(() => {
      closeFallbackRef.current = null;
      finish();
    }, DRAWER_ANIM_MS + 40);
  }, [closing, finish, parkAnim, clearCloseFallback]);

  const onDrawerAnimationEnd = useCallback(
    (e: AnimationEvent<HTMLElement>) => {
      if (!closing) return;
      // Ignore bubbled animations from children (emoji picker, etc.).
      if (e.target !== e.currentTarget) return;
      finish();
    },
    [closing, finish],
  );

  return { closing, requestClose, onDrawerAnimationEnd };
}
