import { Tray, Menu, BrowserWindow, app, nativeImage, type MenuItemConstructorOptions } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listTrayIconCandidates, trayResourcesDir } from './appTrayPaths';
import {
  buildTrayMenuTemplate,
  traySessionFallbackLabel,
  type AppTrayCallbacks,
  type TrayMenuTemplateItem,
} from './appTrayMenu';
import {
  collectTemplateAvatars,
  fillMissingTrayAvatarIcons,
  peekTrayAvatarIcon,
} from './trayAvatarIcon';

export type { AppTrayLabels, AppTrayCallbacks } from './appTrayMenu';
export { buildTrayMenuTemplate, collectTraySessions } from './appTrayMenu';
export { listTrayIconCandidates, pickTrayIconPath, trayResourcesDir } from './appTrayPaths';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let tray: Tray | null = null;
/** Latest callbacks; click/right-click handlers read this so a refresh can update items. */
let trayMenuCallbacks: AppTrayCallbacks | null = null;
let trayMenuEventsBound = false;
let trayMenuPopupInFlight: Promise<void> | null = null;

function resolveTrayIcon(): Electron.NativeImage {
  const resourcesDir = trayResourcesDir(__dirname);
  const candidates = listTrayIconCandidates(resourcesDir);
  for (const p of candidates) {
    if (!fs.existsSync(p)) continue;
    const img = nativeImage.createFromPath(p);
    if (img.isEmpty()) continue;
    const base = path.basename(p);
    if (process.platform === 'darwin') {
      const isTemplateAsset = base.startsWith('trayTemplate');
      // @2x template is already 32px; 16px template stays as-is. Colored fallbacks resize to ~18pt.
      const resized = isTemplateAsset
        ? img
        : img.resize({ width: 18, height: 18 });
      if (resized.isEmpty()) continue;
      // Only mark true template assets — setTemplateImage on a colored PNG washes it out.
      if (isTemplateAsset) resized.setTemplateImage(true);
      return resized;
    }
    const resized = img.resize({ width: 16, height: 16 });
    if (resized.isEmpty()) continue;
    return resized;
  }
  return nativeImage.createEmpty();
}

function toElectronMenuItem(item: TrayMenuTemplateItem): MenuItemConstructorOptions {
  if (item.type === 'separator') {
    return { type: 'separator' };
  }
  if (item.submenu) {
    return { label: item.label, submenu: item.submenu };
  }
  if (item.enabled === false) {
    return { label: item.label, enabled: false };
  }
  const icon = item.iconSpec ? peekTrayAvatarIcon(item.iconSpec) : undefined;
  const hasIcon = Boolean(icon && !icon.isEmpty());
  return {
    label: hasIcon || !item.session ? item.label : traySessionFallbackLabel(item.session),
    // Colored avatars must not be template images (peekTrayAvatarIcon already
    // calls setTemplateImage(false); passing the NativeImage is enough).
    ...(hasIcon ? { icon } : {}),
    click: item.click,
  };
}

function buildTrayMenu(cb: AppTrayCallbacks): Menu {
  return Menu.buildFromTemplate(buildTrayMenuTemplate(cb).map(toElectronMenuItem));
}

function scheduleFillTrayAvatarIcons(cb: AppTrayCallbacks): void {
  const avatars = collectTemplateAvatars(cb.pinned, cb.recent);
  if (avatars.length === 0) return;
  // Pre-warm only. Do not setContextMenu here: on macOS/Windows a prebuilt
  // context menu opens immediately on click, before this fill can finish, so
  // the first popup would have empty icons.
  void fillMissingTrayAvatarIcons(avatars).catch((err) => {
    console.error('[okbot] tray avatar prewarm failed', err);
  });
}

/**
 * Open the tray menu only after avatar icons are in the cache (or fill gave up).
 * Avoids the first-open flash of nameless/icon-less session rows.
 */
function popupTrayContextMenu(): void {
  if (trayMenuPopupInFlight) return;
  const run = (async () => {
    const cb = trayMenuCallbacks;
    if (!cb || !tray || tray.isDestroyed()) return;
    try {
      await fillMissingTrayAvatarIcons(collectTemplateAvatars(cb.pinned, cb.recent));
    } catch (err) {
      console.error('[okbot] tray avatar fill before menu failed', err);
    }
    const live = trayMenuCallbacks;
    if (!live || !tray || tray.isDestroyed()) return;
    try {
      tray.popUpContextMenu(buildTrayMenu(live));
    } catch (err) {
      console.error('[okbot] tray menu popup failed', err);
    }
  })();
  trayMenuPopupInFlight = run;
  void run.finally(() => {
    if (trayMenuPopupInFlight === run) trayMenuPopupInFlight = null;
  });
}

function bindTrayMenuEvents(target: Tray): void {
  if (trayMenuEventsBound) return;
  trayMenuEventsBound = true;
  target.on('double-click', () => trayMenuCallbacks?.showWindow());
  // Do not use setContextMenu — Electron would show that snapshot immediately
  // on click (macOS / Windows) or right-click (Linux), racing the icon fill.
  if (process.platform === 'win32') {
    target.on('click', () => trayMenuCallbacks?.showWindow());
    target.on('right-click', () => popupTrayContextMenu());
  } else {
    target.on('click', () => popupTrayContextMenu());
    target.on('right-click', () => popupTrayContextMenu());
  }
}

/** Create or refresh the system tray / macOS menu bar icon. Returns false if unsupported. */
export function ensureAppTray(cb: AppTrayCallbacks): boolean {
  try {
    trayMenuCallbacks = cb;
    if (tray && !tray.isDestroyed()) {
      tray.setToolTip(cb.labels.tooltip);
      scheduleFillTrayAvatarIcons(cb);
      return true;
    }
    const icon = resolveTrayIcon();
    if (icon.isEmpty()) {
      console.error('[okbot] tray icon empty; refusing to create tray');
      return false;
    }
    tray = new Tray(icon);
    tray.setToolTip(cb.labels.tooltip);
    bindTrayMenuEvents(tray);
    scheduleFillTrayAvatarIcons(cb);
    return true;
  } catch (err) {
    console.error('[okbot] tray create failed', err);
    try {
      tray?.destroy();
    } catch {
      /* ignore */
    }
    tray = null;
    trayMenuEventsBound = false;
    trayMenuPopupInFlight = null;
    return false;
  }
}

export function destroyAppTray(): void {
  if (tray && !tray.isDestroyed()) {
    try {
      tray.destroy();
    } catch (err) {
      console.error('[okbot] tray destroy failed', err);
    }
  }
  tray = null;
  trayMenuCallbacks = null;
  trayMenuEventsBound = false;
  trayMenuPopupInFlight = null;
}

export function hideWindowToTray(win: BrowserWindow, cb: AppTrayCallbacks): boolean {
  if (!ensureAppTray(cb)) return false;
  if (!win.isDestroyed()) win.hide();
  if (process.platform === 'darwin') {
    try {
      app.dock?.hide();
    } catch {
      /* ignore */
    }
  }
  return true;
}

export function focusOrShowWindows(createIfEmpty: () => void): void {
  const wins = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed());
  if (wins.length === 0) {
    createIfEmpty();
    return;
  }
  // Focus a single window. Looping show+focus across all windows on tray /
  // second-instance caused brief mouse lag when OkBot regained foreground.
  const w = BrowserWindow.getFocusedWindow() ?? wins[0]!;
  if (w.isMinimized()) w.restore();
  if (!w.isVisible()) w.show();
  if (!w.isFocused()) w.focus();
  if (process.platform === 'darwin') {
    try {
      app.dock?.show();
    } catch {
      /* ignore */
    }
  }
}
