export { SessionSidebar } from './SessionSidebar';
export type { SessionSidebarProps, DockTipTarget } from './SessionSidebar';
export {
  SIDEBAR_DEFAULT,
  SIDEBAR_MIN,
  SIDEBAR_MAX,
  SIDEBAR_NARROW_AT,
  SIDEBAR_EXPAND_HYST,
  SPLITTER_CLICK_SLOP,
  MAIN_COLLAPSE_AT,
  SIDEBAR_WIDTH_MS,
  RAIL_AVATAR,
  RAIL_ROW_H,
} from './sidebarConstants';
export {
  loadSidebarWidth,
  loadLastSelection,
  saveLastSelection,
  loadImmersiveChat,
  saveImmersiveChat,
} from './sidebarPersistence';
export { useSessionListFlip } from './useSessionListFlip';
export { usePinStripFlip, sessionPinId } from './usePinStripFlip';
export { useSessionDigitShortcuts } from './useSessionDigitShortcuts';
export type { SessionDigitShortcutMap } from './useSessionDigitShortcuts';
export {
  computeSessionShortcutOrder,
  sessionShortcutSlots,
  sessionShortcutHintLabel,
} from './sessionShortcutOrder';
