/**
 * Rasterize in-app session avatars to PNG data URLs for the tray menu.
 * 3D heads reuse bot-avatars <BotAvatar> with the same still pose as FlatAvatar.
 */
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { createElement } from 'react';
import {
  BotAvatar,
  BOT_AVATAR_OVERSCAN,
  BOT_AVATAR_RISE,
  type BotAvatarType,
} from 'bot-avatars';
import { normalizeBotAvatarType } from '@okbot/shared';
import type { TrayAvatar, TrayBotAvatar } from '../electron/appTrayMenu';

/** In-app session-avatar box and corner radius (see --rail-avatar / 10px). */
const SOURCE_BOX_PX = 36;
const SOURCE_RADIUS_PX = 10;
const EMOJI_FONT_RATIO = 0.889;
const SQUAD_GAP_AT_36 = 1;

declare global {
  interface Window {
    __okbotRenderTrayAvatars?: (
      specs: TrayAvatar[],
      cssSize: number,
      dpr: number,
    ) => Promise<(string | null)[]>;
  }
}

function waitPaint(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => resolve());
    });
  });
}

function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function hexColor(raw: string | undefined): string | undefined {
  return raw && /^#[0-9A-Fa-f]{6}$/.test(raw) ? raw : undefined;
}

function makeCanvas(css: number, dpr: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(css * dpr));
  canvas.height = Math.max(1, Math.round(css * dpr));
  const ctx = canvas.getContext('2d');
  if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return canvas;
}

function canvasContext(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  return canvas.getContext('2d');
}

function downscale(src: HTMLCanvasElement, cssSize: number, dpr: number): HTMLCanvasElement {
  const destPx = Math.max(1, Math.round(cssSize * dpr));
  if (src.width === destPx && src.height === destPx) return src;
  const out = document.createElement('canvas');
  out.width = destPx;
  out.height = destPx;
  const ctx = out.getContext('2d');
  if (!ctx) return src;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, destPx, destPx);
  return out;
}

function cellBotSize(n: number, hostHintPx: number): number {
  if (n <= 1) return Math.max(14, Math.round(hostHintPx * 0.92));
  if (n === 2) return Math.max(12, Math.round(hostHintPx * 0.48));
  return Math.max(10, Math.round(hostHintPx * 0.42));
}

async function rasterizeBotAvatar(spec: TrayBotAvatar, box: number, dpr: number): Promise<HTMLCanvasElement | null> {
  const overscan = BOT_AVATAR_OVERSCAN;
  const rise = BOT_AVATAR_RISE;
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;left:-10000px;top:0;width:${box}px;height:${box}px;overflow:hidden;pointer-events:none;`;
  document.body.appendChild(host);
  const root = createRoot(host);
  const shape = normalizeBotAvatarType(spec.botAvatarType) as BotAvatarType;
  const hex = hexColor(spec.color);
  try {
    flushSync(() => {
      root.render(
        createElement(BotAvatar, {
          type: shape,
          state: 'default',
          size: box,
          shading: 'plastic',
          ...(hex ? { color: hex } : {}),
          interactive: false,
          paused: true,
          pose: { yaw: 0 },
        }),
      );
    });
    let src: HTMLCanvasElement | null = null;
    for (let i = 0; i < 4; i++) {
      await waitPaint();
      src = host.querySelector('canvas');
      if (src && src.width >= 1 && src.height >= 1) break;
      src = null;
    }
    if (!src) return null;
    const out = makeCanvas(box, dpr);
    const ctx = canvasContext(out);
    if (!ctx) return null;
    // Derive the canvas's own dpr from its bitmap size (BotAvatar caps at 2).
    const srcDpr = src.width / (box * overscan);
    const xs = (overscan - 1) / 2;
    const sx = xs * box * srcDpr;
    const sy = (xs + rise) * box * srcDpr;
    const sw = box * srcDpr;
    roundedRectPath(ctx, 0, 0, box, box, (SOURCE_RADIUS_PX / SOURCE_BOX_PX) * box);
    ctx.clip();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(src, sx, sy, sw, sw, 0, 0, out.width, out.height);
    return out;
  } finally {
    root.unmount();
    host.remove();
  }
}

function rasterizeEmojiAvatar(spec: TrayBotAvatar, box: number, dpr: number): HTMLCanvasElement | null {
  const out = makeCanvas(box, dpr);
  const ctx = canvasContext(out);
  if (!ctx) return null;
  const radius = (SOURCE_RADIUS_PX / SOURCE_BOX_PX) * box;
  const fill = hexColor(spec.color);
  roundedRectPath(ctx, 0, 0, box, box, radius);
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fill();
  }
  const emoji = (spec.emoji || '').trim();
  if (!emoji) return out;
  ctx.clip();
  ctx.font = `${box * EMOJI_FONT_RATIO}px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(emoji, box / 2, box / 2);
  return out;
}

async function rasterizeBot(spec: TrayBotAvatar, box: number, dpr: number): Promise<HTMLCanvasElement | null> {
  if (spec.avatarKind === 'bot-avatar') {
    return rasterizeBotAvatar(spec, box, dpr);
  }
  return rasterizeEmojiAvatar(spec, box, dpr);
}

async function rasterizeSquad(members: TrayBotAvatar[], box: number, dpr: number): Promise<HTMLCanvasElement | null> {
  const out = makeCanvas(box, dpr);
  const ctx = canvasContext(out);
  if (!ctx) return null;
  const radius = (SOURCE_RADIUS_PX / SOURCE_BOX_PX) * box;
  roundedRectPath(ctx, 0, 0, box, box, radius);
  ctx.clip();
  const cells = members.slice(0, 4);
  const n = Math.max(1, cells.length);
  if (n <= 1) {
    const only = cells[0];
    if (!only) return out;
    const tile = await rasterizeBot(only, box, dpr);
    if (tile) ctx.drawImage(tile, 0, 0, tile.width, tile.height, 0, 0, box, box);
    return out;
  }
  ctx.fillStyle = 'rgba(127,127,127,0.35)';
  ctx.fill();
  const cols = 2;
  const rows = n <= 2 ? 1 : 2;
  const gap = Math.max(1, (SQUAD_GAP_AT_36 / SOURCE_BOX_PX) * box);
  const cellW = (box - gap * (cols - 1)) / cols;
  const cellH = (box - gap * (rows - 1)) / rows;
  for (let i = 0; i < cells.length; i++) {
    const col = n === 2 ? i : i % 2;
    const row = n === 2 ? 0 : Math.floor(i / 2);
    const x = col * (cellW + gap);
    const y = row * (cellH + gap);
    const member = cells[i]!;
    if (member.avatarKind === 'bot-avatar') {
      const botSize = Math.min(cellW, cellH, cellBotSize(n, box));
      const tile = await rasterizeBotAvatar(member, botSize, dpr);
      if (!tile) continue;
      const dx = x + (cellW - botSize) / 2;
      const dy = y + (cellH - botSize) / 2;
      ctx.drawImage(tile, 0, 0, tile.width, tile.height, dx, dy, botSize, botSize);
    } else {
      const side = Math.min(cellW, cellH);
      const tile = rasterizeEmojiAvatar(member, side, dpr);
      if (!tile) continue;
      const dx = x + (cellW - side) / 2;
      const dy = y + (cellH - side) / 2;
      ctx.drawImage(tile, 0, 0, tile.width, tile.height, dx, dy, side, side);
    }
  }
  return out;
}

export async function renderTrayAvatarDataUrl(
  spec: TrayAvatar,
  cssSize: number,
  dpr: number,
): Promise<string | null> {
  const sourceDpr = Math.max(dpr, 2);
  const canvas =
    spec.kind === 'squad'
      ? await rasterizeSquad(spec.members, SOURCE_BOX_PX, sourceDpr)
      : await rasterizeBot(spec, SOURCE_BOX_PX, sourceDpr);
  if (!canvas) return null;
  const sized = downscale(canvas, cssSize, dpr);
  try {
    return sized.toDataURL('image/png');
  } catch {
    return null;
  }
}

export async function renderTrayAvatars(
  specs: TrayAvatar[],
  cssSize: number,
  dpr: number,
): Promise<(string | null)[]> {
  const out: (string | null)[] = [];
  for (const spec of specs) {
    try {
      out.push(await renderTrayAvatarDataUrl(spec, cssSize, dpr));
    } catch {
      out.push(null);
    }
  }
  return out;
}

export function installTrayAvatarRenderer(): void {
  window.__okbotRenderTrayAvatars = renderTrayAvatars;
}
