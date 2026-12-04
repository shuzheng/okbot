/** Rasterize session avatars for native tray menu icons (Electron main). */

import { BrowserWindow, nativeImage, type NativeImage } from 'electron';
import {
  trayAvatarCacheKey,
  type TrayAvatar,
} from './appTrayMenu';
import { waitForValue } from './waitForValue';

/** Logical menu-icon size in CSS px (menu items are typically 16pt). */
export const TRAY_MENU_ICON_SIZE_PX = 16;
/** Provide a @2x representation so macOS/Windows menus stay sharp. */
export const TRAY_MENU_ICON_DPR = 2;
/** How long to wait for a loaded renderer before giving up on rasterizing. */
export const TRAY_AVATAR_RENDERER_WAIT_MS = 5000;

const iconCache = new Map<string, NativeImage>();
let fillInFlight: Promise<boolean> | null = null;

function isUsableRendererWindow(win: BrowserWindow): boolean {
  if (win.isDestroyed()) return false;
  const wc = win.webContents;
  if (wc.isDestroyed() || wc.isCrashed()) return false;
  if (wc.isLoadingMainFrame()) return false;
  return true;
}

function pickLoadedRendererWindow(): BrowserWindow | null {
  const focused = BrowserWindow.getFocusedWindow();
  if (focused && isUsableRendererWindow(focused)) return focused;
  for (const win of BrowserWindow.getAllWindows()) {
    if (isUsableRendererWindow(win)) return win;
  }
  return null;
}

/**
 * Turn a PNG data URL (already sized to cssSize × dpr device pixels) into a
 * menu icon. Never mark these as template images — colored avatars would be
 * flattened to a monochrome macOS template otherwise.
 */
export function nativeImageFromAvatarDataUrl(
  dataUrl: string,
  cssSize = TRAY_MENU_ICON_SIZE_PX,
  dpr = TRAY_MENU_ICON_DPR,
): NativeImage {
  const raw = nativeImage.createFromDataURL(dataUrl);
  if (raw.isEmpty()) return raw;
  const size = raw.getSize();
  const destPx = Math.max(1, Math.round(cssSize * dpr));
  const bitmap =
    size.width === destPx && size.height === destPx
      ? raw
      : raw.resize({ width: destPx, height: destPx, quality: 'best' });
  if (bitmap.isEmpty()) return bitmap;
  const img = nativeImage.createFromBuffer(bitmap.toPNG(), {
    width: cssSize,
    height: cssSize,
    scaleFactor: dpr,
  });
  if (!img.isEmpty()) img.setTemplateImage(false);
  return img;
}

export function peekTrayAvatarIcon(avatar: TrayAvatar): NativeImage | undefined {
  return iconCache.get(trayAvatarCacheKey(avatar));
}

async function renderAvatarsInRenderer(
  win: BrowserWindow,
  avatars: TrayAvatar[],
): Promise<unknown> {
  const payload = JSON.stringify(avatars);
  const css = TRAY_MENU_ICON_SIZE_PX;
  const dpr = TRAY_MENU_ICON_DPR;
  return win.webContents.executeJavaScript(
    `(async () => {
      const deadline = Date.now() + 4000;
      while (typeof window.__okbotRenderTrayAvatars !== 'function') {
        if (Date.now() > deadline) return null;
        await new Promise((r) => setTimeout(r, 25));
      }
      return window.__okbotRenderTrayAvatars(${payload}, ${css}, ${dpr});
    })()`,
    true,
  );
}

/**
 * Rasterize any as-yet-uncached avatars in the already-loaded renderer
 * (reuses BotAvatar / in-app crop). Returns true when at least one new icon
 * was stored, so the caller can rebuild the tray menu.
 */
export async function fillMissingTrayAvatarIcons(avatars: TrayAvatar[]): Promise<boolean> {
  const missing: TrayAvatar[] = [];
  const seen = new Set<string>();
  for (const avatar of avatars) {
    const key = trayAvatarCacheKey(avatar);
    if (iconCache.has(key) || seen.has(key)) continue;
    seen.add(key);
    missing.push(avatar);
  }
  if (missing.length === 0) return false;
  if (fillInFlight) {
    await fillInFlight;
    if (missing.every((avatar) => iconCache.has(trayAvatarCacheKey(avatar)))) {
      return true;
    }
    return fillMissingTrayAvatarIcons(avatars);
  }
  const run = (async () => {
    try {
      const win =
        pickLoadedRendererWindow() ??
        (await waitForValue(pickLoadedRendererWindow, { timeoutMs: TRAY_AVATAR_RENDERER_WAIT_MS }));
      if (!win || win.isDestroyed()) return false;
      const result = await renderAvatarsInRenderer(win, missing);
      if (!Array.isArray(result)) return false;
      let added = false;
      for (let i = 0; i < missing.length; i++) {
        const url = result[i];
        if (typeof url !== 'string' || !url.startsWith('data:image/')) continue;
        const img = nativeImageFromAvatarDataUrl(url);
        if (img.isEmpty()) continue;
        iconCache.set(trayAvatarCacheKey(missing[i]!), img);
        added = true;
      }
      return added;
    } catch (err) {
      console.error('[okbot] tray avatar render failed', err);
      return false;
    }
  })();
  fillInFlight = run;
  try {
    return await run;
  } finally {
    if (fillInFlight === run) fillInFlight = null;
  }
}

export function collectTemplateAvatars(
  pinned: { avatar?: TrayAvatar }[],
  recent: { avatar?: TrayAvatar }[],
): TrayAvatar[] {
  const out: TrayAvatar[] = [];
  for (const row of [...pinned, ...recent]) {
    if (row.avatar) out.push(row.avatar);
  }
  return out;
}
