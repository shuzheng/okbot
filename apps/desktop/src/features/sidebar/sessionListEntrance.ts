import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';

/**
 * First-load session-list entrance ("snowfall"): rows appear top → bottom,
 * each starting slightly lower and semi-transparent, settling up into place.
 * Only transform + opacity are animated (compositor-only, no reflow).
 */
export const SESSION_LIST_ENTER_CLASS = 'session-list-enter';
export const SESSION_LIST_ENTER_ANIMATION = 'okbot-session-list-enter';
export const SESSION_LIST_ENTER_DURATION_MS = 280;
export const SESSION_LIST_ENTER_STAGGER_MS = 24;
/** Later rows share the last delay so long lists don't drag the entrance out. */
export const SESSION_LIST_ENTER_MAX_INDEX = 14;

export function sessionListEnterWindowMs(rowCount: number): number {
  const last = Math.min(Math.max(rowCount - 1, 0), SESSION_LIST_ENTER_MAX_INDEX);
  return last * SESSION_LIST_ENTER_STAGGER_MS + SESSION_LIST_ENTER_DURATION_MS;
}

/**
 * Process-wide gate: the entrance plays at most once per renderer lifetime,
 * the first time the session list has rows (normally right after bootstrap).
 * Later refreshes, selection changes, sidebar collapse/expand and gateway
 * reconnect roster reloads never replay it. Module state also survives the
 * React StrictMode simulated remount.
 */
let gate: 'waiting' | 'playing' | 'done' = 'waiting';
let startedAt = 0;

export function resetSessionListEntranceGateForTests(): void {
  gate = 'waiting';
}

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Returns true when the entrance should be (still) playing. */
export function claimSessionListEntrance(
  hasRows: boolean,
  reducedMotion: boolean,
  windowMs: number,
  now = Date.now(),
): boolean {
  if (gate === 'done') return false;
  if (gate === 'playing') {
    // Sidebar remounted after the entrance window (e.g. timer was cleared on unmount).
    if (now - startedAt >= windowMs) {
      gate = 'done';
      return false;
    }
    return true;
  }
  if (!hasRows) return false;
  if (reducedMotion) {
    gate = 'done';
    return false;
  }
  gate = 'playing';
  startedAt = now;
  return true;
}

export function sessionListEntranceRemainingMs(windowMs: number, now = Date.now()): number {
  if (gate !== 'playing') return 0;
  return Math.max(0, windowMs - (now - startedAt));
}

/** Pin-strip FLIP: skip its own scale "enter" pop while the snowfall is playing. */
export function isSessionListEntrancePlaying(): boolean {
  return gate === 'playing';
}

export function finishSessionListEntrance(): void {
  gate = 'done';
}

export type SessionListEnterSection = {
  groupId: string;
  showHeader: boolean;
  expanded: boolean;
  itemIds: string[];
};

/**
 * Visual top → bottom order of entrance targets.
 * Keys: `pin:<id>` for pin-strip items, `<id>` for list rows,
 * `group:<groupId>` for group headers (`group:__hidden__` for 已隐藏).
 * Rows inside a collapsed group fold are skipped so they don't add gaps.
 */
export function buildSessionListEnterOrder(input: {
  pinnedIds: string[];
  sections: SessionListEnterSection[];
  hiddenIds: string[];
  hiddenExpanded: boolean;
}): Map<string, number> {
  const order = new Map<string, number>();
  const push = (key: string) => {
    if (!order.has(key)) order.set(key, order.size);
  };
  for (const id of input.pinnedIds) push(`pin:${id}`);
  for (const section of input.sections) {
    if (section.showHeader) push(`group:${section.groupId}`);
    if (section.expanded) for (const id of section.itemIds) push(id);
  }
  if (input.hiddenIds.length > 0) {
    push('group:__hidden__');
    if (input.hiddenExpanded) for (const id of input.hiddenIds) push(id);
  }
  return order;
}

export function sessionEnterStyle(
  order: Map<string, number> | null,
  key: string,
  base?: CSSProperties,
): CSSProperties | undefined {
  if (!order) return base;
  const i = order.get(key);
  if (i == null) return base;
  return { ...base, '--session-enter-i': Math.min(i, SESSION_LIST_ENTER_MAX_INDEX) } as CSSProperties;
}

/**
 * Skip our entrance CSS animation when FLIP code cancels running animations on
 * the same node (list FLIP / pin-strip FLIP both call getAnimations().cancel()).
 */
export function isSessionListEnterAnimation(anim: Animation): boolean {
  return (
    typeof CSSAnimation !== 'undefined' &&
    anim instanceof CSSAnimation &&
    anim.animationName === SESSION_LIST_ENTER_ANIMATION
  );
}

export function cancelNonEntranceAnimations(node: HTMLElement): void {
  for (const anim of node.getAnimations()) {
    if (isSessionListEnterAnimation(anim)) continue;
    anim.cancel();
  }
}

export function useSessionListEntrance(hasRows: boolean, rowCount: number): boolean {
  const [playing, setPlaying] = useState(false);
  const rowCountRef = useRef(rowCount);
  rowCountRef.current = rowCount;

  useLayoutEffect(() => {
    const windowMs = sessionListEnterWindowMs(rowCountRef.current) + 80;
    const play = claimSessionListEntrance(hasRows, prefersReducedMotion(), windowMs);
    setPlaying(play);
    if (!play) return;
    const id = window.setTimeout(() => {
      finishSessionListEntrance();
      setPlaying(false);
    }, sessionListEntranceRemainingMs(windowMs));
    return () => window.clearTimeout(id);
  }, [hasRows]);

  return playing;
}
