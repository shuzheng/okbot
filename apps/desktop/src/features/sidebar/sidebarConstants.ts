export const SIDEBAR_DEFAULT = 250;
/**
 * Collapsed icon-rail width (Darwin).
 * Sized so macOS traffic lights (trafficLightPosition x:14 + 60px button
 * group of three 14×14 frames with 9px gaps) get equal 14px left/right
 * padding: 14 + 60 + 14 = 88. Keep in sync with --sidebar-icon.
 */
export const SIDEBAR_MIN = 88;
export const SIDEBAR_MAX = 400;
/**
 * Collapse threshold for expanded → icon rail.
 * Was 156 (traffic-lights inset ~68–78 + topbar icons ~68), then 128 so
 * expanded search/+ could sit closer to the traffic lights before snapping
 * to the rail. Raised to 185 so the rail kicks in earlier (more breathing
 * room for expanded chrome); drag hysteresis still uses NARROW + EXPAND_HYST.
 */
export const SIDEBAR_NARROW_AT = 185;
/** Drag hysteresis: from rail, only re-expand after passing NARROW + this. */
export const SIDEBAR_EXPAND_HYST = 28;
/** Splitter mouseup with |dx| ≤ this is treated as click (toggle), not drag. */
export const SPLITTER_CLICK_SLOP = 4;
export const MAIN_COLLAPSE_AT = 450;

/** Idle / snap / auto-collapse --sidebar-w duration (CSS + JS fallback). */
export const SIDEBAR_WIDTH_MS = 300;

/** Collapsed-rail avatar edge (px). Keep in sync with --rail-avatar. */
export const RAIL_AVATAR = 44;
/** Collapsed-rail session row height (px). Keep in sync with --rail-row-h. */
export const RAIL_ROW_H = 60;
/**
 * Bot-avatars (立体) canvas `size` for session-list rows (px). The list tile is
 * --rail-avatar (44px) and emoji glyphs are sized off that box, but the list
 * FlatAvatar passes no size, so inferBotAvatarSize falls back to the
 * pre-widen 36 and 立体 reads smaller than emoji. 39 (≈ +8%) nudges 立体 up;
 * paired with the session-list emoji 0.84em (≈ −5.5%) so painted weight
 * matches. Outer tile stays 44. Collapsed pins pass RAIL_AVATAR explicitly.
 */
export const SESSION_LIST_BOT_AVATAR = 39;
