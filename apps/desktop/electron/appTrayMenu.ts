/** Pure tray menu template (no Electron runtime) for tests and appTray. */

import {
  normalizeBotAvatarKind,
  normalizeBotAvatarType,
  type BotAvatarKind,
  type BotAvatarShape,
} from '@okbot/shared';

export type TrayBotAvatar = {
  kind: 'bot';
  avatarKind: BotAvatarKind;
  emoji: string;
  color: string;
  botAvatarType?: BotAvatarShape;
};

export type TraySquadAvatar = {
  kind: 'squad';
  members: TrayBotAvatar[];
};

export type TrayAvatar = TrayBotAvatar | TraySquadAvatar;

export type TraySessionEntry = {
  id: string;
  kind: 'bot' | 'squad';
  name: string;
  emoji: string;
  avatar?: TrayAvatar;
};

export type AppTrayThemeMode = 'system' | 'light' | 'dark';

export type AppTrayLabels = {
  show: string;
  /** Section header above recent sessions (e.g. 最近会话). */
  recentSessions: string;
  /** Section header above pinned sessions (e.g. 置顶). */
  pinnedSessions: string;
  /** Theme submenu title (e.g. 主题). */
  theme: string;
  themeSystem: string;
  themeLight: string;
  themeDark: string;
  /** Translucent submenu title (e.g. 半透明). */
  translucent: string;
  translucentOn: string;
  translucentOff: string;
  settings: string;
  quit: string;
  tooltip: string;
};

export type AppTrayCallbacks = {
  showWindow: () => void;
  openSession: (entry: TraySessionEntry) => void;
  openSettings: () => void;
  quitApp: () => void;
  /** Persist + apply settings.theme (tray theme submenu). */
  setTheme: (theme: AppTrayThemeMode) => void;
  /** Current settings.theme for radio checkmarks. */
  theme: AppTrayThemeMode;
  /** Persist + apply settings.translucent (same path as Settings → 半透明). */
  setTranslucent: (translucent: boolean) => void;
  /** Current settings.translucent for checkmarks (default off). */
  translucent: boolean;
  labels: AppTrayLabels;
  pinned: TraySessionEntry[];
  recent: TraySessionEntry[];
};

export type TrayMenuRadioItem = {
  label: string;
  type: 'radio';
  checked: boolean;
  click: () => void;
};

export type TrayMenuTemplateItem =
  | {
      label: string;
      click: () => void;
      type?: undefined;
      enabled?: true;
      submenu?: undefined;
      checked?: undefined;
      iconSpec?: TrayAvatar;
      session?: TraySessionEntry;
    }
  | {
      label: string;
      enabled: false;
      type?: undefined;
      click?: undefined;
      submenu?: undefined;
      checked?: undefined;
      iconSpec?: undefined;
      session?: undefined;
    }
  | {
      type: 'separator';
      label?: undefined;
      click?: undefined;
      enabled?: undefined;
      submenu?: undefined;
      checked?: undefined;
      iconSpec?: undefined;
      session?: undefined;
    }
  | {
      label: string;
      submenu: TrayMenuRadioItem[];
      type?: undefined;
      click?: undefined;
      enabled?: undefined;
      checked?: undefined;
      iconSpec?: undefined;
      session?: undefined;
    };

const SQUAD_TRAY_EMOJI = '👥';
const BOT_TRAY_EMOJI_FALLBACK = '🤖';
const RECENT_LIMIT_DEFAULT = 10;

export function trayAvatarOf(entry: TraySessionEntry): TrayAvatar {
  if (entry.avatar) return entry.avatar;
  if (entry.kind === 'squad') return { kind: 'squad', members: [] };
  return {
    kind: 'bot',
    avatarKind: 'emoji',
    emoji: entry.emoji || '',
    color: '',
  };
}

/** Stable cache key for a rendered tray-menu avatar. */
export function trayAvatarCacheKey(avatar: TrayAvatar): string {
  if (avatar.kind === 'squad') {
    return `squad:${avatar.members.map((m) => trayAvatarCacheKey(m)).join('|')}`;
  }
  const type = avatar.avatarKind === 'bot-avatar' ? (avatar.botAvatarType || 'clover') : '';
  return `bot:${avatar.avatarKind}:${type}:${avatar.color}:${avatar.emoji}`;
}

function botAvatarFromRoster(input: {
  emoji?: string | null;
  color?: string | null;
  avatarKind?: string | null;
  botAvatarType?: string | null;
}): TrayBotAvatar {
  const avatarKind = normalizeBotAvatarKind(input.avatarKind);
  const colorRaw = (input.color || '').trim();
  const color = /^#[0-9A-Fa-f]{6}$/.test(colorRaw) ? colorRaw : '';
  const emoji = (input.emoji || '').trim();
  if (avatarKind === 'bot-avatar') {
    return {
      kind: 'bot',
      avatarKind: 'bot-avatar',
      emoji,
      color,
      botAvatarType: normalizeBotAvatarType(input.botAvatarType),
    };
  }
  return { kind: 'bot', avatarKind: 'emoji', emoji, color };
}

/**
 * Fallback glyph when a menu icon could not be rasterized.
 * Emoji-kind avatars keep their own emoji; 3D avatars have no text stand-in
 * (the menu icon is the avatar). Squads without members use 👥.
 */
export function trayDisplayEmoji(input: {
  kind: 'bot' | 'squad';
  emoji?: string | null;
  avatarKind?: string | null;
}): string {
  if (input.kind === 'squad') {
    const raw = (input.emoji || '').trim();
    return raw || SQUAD_TRAY_EMOJI;
  }
  if (normalizeBotAvatarKind(input.avatarKind) === 'bot-avatar') {
    return '';
  }
  const raw = (input.emoji || '').trim();
  return raw || BOT_TRAY_EMOJI_FALLBACK;
}

export function traySessionName(entry: TraySessionEntry): string {
  return (entry.name || '').trim() || entry.id;
}

/** Menu label when an icon is attached: the session name only. */
export function traySessionLabel(entry: TraySessionEntry): string {
  return traySessionName(entry);
}

/** Label used only when the native menu icon is missing. */
export function traySessionFallbackLabel(entry: TraySessionEntry): string {
  const name = traySessionName(entry);
  const avatar = trayAvatarOf(entry);
  if (avatar.kind === 'bot' && avatar.avatarKind === 'bot-avatar') {
    return name;
  }
  const emoji = trayDisplayEmoji({
    kind: entry.kind,
    emoji: avatar.kind === 'bot' ? avatar.emoji : '',
    avatarKind: avatar.kind === 'bot' ? avatar.avatarKind : undefined,
  });
  return emoji ? `${emoji} ${name}` : name;
}

/**
 * Pinned strip order (settings.pinnedOwnerIds), then top N recent by updatedAt
 * excluding pinned + hidden. Session rows carry an avatar spec so the tray can
 * paint the same custom/default head as the in-app list.
 */
export function collectTraySessions(input: {
  bots: Array<{
    id: string;
    name: string;
    emoji: string;
    updatedAt: string;
    color?: string;
    avatarKind?: string;
    botAvatarType?: string;
  }>;
  squads: Array<{
    id: string;
    name: string;
    updatedAt: string;
    emoji?: string;
    members?: Array<{ botId: string }>;
  }>;
  pinnedOwnerIds: string[];
  hiddenOwnerIds?: string[];
  recentLimit?: number;
}): { pinned: TraySessionEntry[]; recent: TraySessionEntry[] } {
  const hidden = new Set(input.hiddenOwnerIds || []);
  const botAvatarById = new Map<string, TrayBotAvatar>();
  const byId = new Map<string, TraySessionEntry & { updatedAt: string }>();
  for (const b of input.bots) {
    const avatar = botAvatarFromRoster(b);
    botAvatarById.set(b.id, avatar);
    byId.set(b.id, {
      id: b.id,
      kind: 'bot',
      name: b.name,
      emoji: avatar.avatarKind === 'emoji' ? avatar.emoji || BOT_TRAY_EMOJI_FALLBACK : '',
      avatar,
      updatedAt: b.updatedAt || '',
    });
  }
  for (const s of input.squads) {
    const members: TrayBotAvatar[] = [];
    for (const seat of s.members || []) {
      const botId = (seat.botId || '').trim();
      if (!botId) continue;
      const avatar = botAvatarById.get(botId);
      if (!avatar) continue;
      members.push(avatar);
      if (members.length >= 4) break;
    }
    const avatar: TraySquadAvatar = { kind: 'squad', members };
    byId.set(s.id, {
      id: s.id,
      kind: 'squad',
      name: s.name,
      emoji: SQUAD_TRAY_EMOJI,
      avatar,
      updatedAt: s.updatedAt || '',
    });
  }

  const pinned: TraySessionEntry[] = [];
  const pinnedIds = new Set<string>();
  for (const id of input.pinnedOwnerIds || []) {
    if (hidden.has(id)) continue;
    const row = byId.get(id);
    if (!row) continue;
    pinnedIds.add(id);
    pinned.push({
      id: row.id,
      kind: row.kind,
      name: row.name,
      emoji: row.emoji,
      avatar: row.avatar,
    });
  }

  const limit = Math.max(0, input.recentLimit ?? RECENT_LIMIT_DEFAULT);
  const recent = [...byId.values()]
    .filter((row) => !pinnedIds.has(row.id) && !hidden.has(row.id))
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
    .slice(0, limit)
    .map(({ id, kind, name, emoji, avatar }) => ({ id, kind, name, emoji, avatar }));

  return { pinned, recent };
}

export function buildTrayMenuTemplate(cb: AppTrayCallbacks): TrayMenuTemplateItem[] {
  const theme = cb.theme === 'light' || cb.theme === 'dark' ? cb.theme : 'system';
  const translucent = cb.translucent === true;
  const items: TrayMenuTemplateItem[] = [
    { label: cb.labels.show, click: () => cb.showWindow() },
    { type: 'separator' },
    {
      label: cb.labels.theme,
      submenu: [
        {
          label: cb.labels.themeSystem,
          type: 'radio',
          checked: theme === 'system',
          click: () => cb.setTheme('system'),
        },
        {
          label: cb.labels.themeLight,
          type: 'radio',
          checked: theme === 'light',
          click: () => cb.setTheme('light'),
        },
        {
          label: cb.labels.themeDark,
          type: 'radio',
          checked: theme === 'dark',
          click: () => cb.setTheme('dark'),
        },
      ],
    },
    {
      label: cb.labels.translucent,
      submenu: [
        {
          label: cb.labels.translucentOn,
          type: 'radio',
          checked: translucent,
          click: () => cb.setTranslucent(true),
        },
        {
          label: cb.labels.translucentOff,
          type: 'radio',
          checked: !translucent,
          click: () => cb.setTranslucent(false),
        },
      ],
    },
  ];

  const pushSession = (entry: TraySessionEntry) => {
    items.push({
      label: traySessionLabel(entry),
      click: () => cb.openSession(entry),
      iconSpec: trayAvatarOf(entry),
      session: entry,
    });
  };

  if (cb.pinned.length > 0) {
    items.push({ type: 'separator' });
    items.push({ label: cb.labels.pinnedSessions, enabled: false });
    for (const entry of cb.pinned) pushSession(entry);
  }

  if (cb.recent.length > 0) {
    items.push({ type: 'separator' });
    items.push({ label: cb.labels.recentSessions, enabled: false });
    for (const entry of cb.recent) pushSession(entry);
  }

  items.push({ type: 'separator' });
  items.push({ label: cb.labels.settings, click: () => cb.openSettings() });
  items.push({ type: 'separator' });
  items.push({ label: cb.labels.quit, click: () => cb.quitApp() });
  return items;
}
