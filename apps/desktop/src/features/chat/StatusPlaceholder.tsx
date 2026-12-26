/**
 * set_status next-reply placeholder row.
 * Appends an elapsed hint (" · N 分钟" / " · N min") once the current step has
 * been showing for at least 1 minute. The hint's timer lives in this component,
 * so it stops when the placeholder is cleared (unmounted) or the step changes.
 */
import { useEffect, useState } from 'react';
import { normalizeBotAvatarKind, type BotAvatarKind, type BotAvatarShape } from '@okbot/shared';
import type { UiLang } from '../../i18n';
import { FlatAvatar } from '../../components/ui/avatars';
import {
  displayAssistantStatus,
  formatStatusElapsedSuffix,
  msUntilNextStatusElapsedChange,
  statusElapsedWholeMinutes,
  type AssistantStatusPlaceholder,
} from './assistantStatusPlaceholder';

/**
 * Wake `onTick` just after each whole-minute boundary of `startedAt`.
 * Returns a stop function that cancels the pending timer (no further ticks).
 */
export function scheduleStatusElapsedTicks(
  startedAt: number,
  onTick: (now: number) => void,
): () => void {
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tick = () => {
    if (cancelled) return;
    const now = Date.now();
    onTick(now);
    timer = setTimeout(tick, msUntilNextStatusElapsedChange(startedAt, now));
  };
  tick();
  return () => {
    cancelled = true;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
}

export function useStatusElapsedMinutes(startedAt: number | undefined): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (typeof startedAt !== 'number') return;
    return scheduleStatusElapsedTicks(startedAt, setNow);
  }, [startedAt]);
  return statusElapsedWholeMinutes(startedAt, now);
}

/** Layout size (px) of the 3D busy avatar standing in for the three dots. */
export const STATUS_PLACEHOLDER_BOT_AVATAR_SIZE = 18;

/** The current session's assistant avatar (1:1 bot session only). */
export type StatusPlaceholderAvatar = {
  emoji?: string;
  color?: string;
  avatarKind?: BotAvatarKind;
  botAvatarType?: BotAvatarShape;
};

/**
 * True when the session assistant uses a 3D bot-avatar (the product default;
 * only an explicit `emoji` kind is not 3D). No avatar (e.g. squad collage)
 * → keep the three dots.
 */
export function statusPlaceholderUsesBotAvatar(
  avatar: StatusPlaceholderAvatar | null | undefined,
): boolean {
  return !!avatar && normalizeBotAvatarKind(avatar.avatarKind) === 'bot-avatar';
}

export function StatusPlaceholderRow({
  lang,
  placeholder,
  avatar,
}: {
  lang: UiLang;
  placeholder: AssistantStatusPlaceholder;
  /** Current session's assistant avatar; 3D bot-avatar → busy avatar instead of dots. */
  avatar?: StatusPlaceholderAvatar | null;
}) {
  const minutes = useStatusElapsedMinutes(placeholder.startedAt);
  const useBotAvatar = statusPlaceholderUsesBotAvatar(avatar);
  const suffix = formatStatusElapsedSuffix(lang, minutes);
  return (
    <div className="bubble-row assistant is-status-placeholder-row">
      <div
        className="status-placeholder"
        role="status"
        aria-live="polite"
      >
        {useBotAvatar && avatar ? (
          <span className="status-placeholder-bot-avatar" aria-hidden="true">
            <FlatAvatar
              emoji={avatar.emoji || '🤖'}
              color={avatar.color || ''}
              avatarKind="bot-avatar"
              botAvatarType={avatar.botAvatarType}
              busy
              size={STATUS_PLACEHOLDER_BOT_AVATAR_SIZE}
            />
          </span>
        ) : (
          <span className="status-placeholder-loader" aria-hidden="true">
            <span className="status-placeholder-dot" />
            <span className="status-placeholder-dot" />
            <span className="status-placeholder-dot" />
          </span>
        )}
        <span className="chat-turn-status-text">
          {displayAssistantStatus(lang, placeholder.status) + suffix}
        </span>
      </div>
    </div>
  );
}
