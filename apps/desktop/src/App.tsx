import { ContextCompressionModal } from './features/chat/ContextCompressionModal';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { ThinkingOrb, type OrbState } from 'thinking-orbs';
import { resolveUiLang, t } from './i18n';
import { FlatAvatar, SquadAvatar, type SquadAvatarMember } from './components/ui/avatars';
import {
  CopyIcon,
  CloseIcon,
  CheckIcon,
  EditIcon,
  TrashIcon,
  DefaultAssistantIcon,
  PinIcon,
  UnpinIcon,
  MarkAsReadIcon,
  MarkAsUnreadIcon,
  EyeIcon,
  EyeOffIcon,
  CopyRequestUrlIcon,
  FolderIcon,
  FolderPlusIcon,
  ArrowUpIcon,
  ArrowDownIcon,
  ChevronRightIcon,
} from './components/ui/icons';
import { AboutModal } from './features/about';
import { isGatewayClient, isPureWebUi } from './utils/gatewayClient';
import { UpdateAvailableModal, WhatsNewModal } from './features/updates';
import { AssistantMarketplacePage, BotFormModal, NewBotDialog, type NewBotDraft } from './features/bots';
import { QuickStartPanel } from './features/onboarding';
import {
  ChatComposer,
  ChatGatewaySwitcher,
  ChatTranscript,
  ChatWatermark,
  TurnTraceModal,
  type AttachKind,
  type ComposerAttachment,
} from './features/chat';
import { MemberPillEvolutionWave } from './features/chat/MemberPillEvolutionWave';
import { retainVisibleEvolutionWave } from './features/chat/memberEvolutionWave';
import { GlobalSearchModal, type GlobalSearchSelect } from './features/search';
import { SettingsModal, type SettingsTab } from './features/settings';
import {
  SessionSidebar,
  loadSidebarWidth,
  loadLastSelection,
  saveLastSelection,
  loadImmersiveChat,
  saveImmersiveChat,
  useSessionListFlip,
  useSessionDigitShortcuts,
  SIDEBAR_DEFAULT,
  SIDEBAR_MIN,
  SIDEBAR_MAX,
  SIDEBAR_NARROW_AT,
  SIDEBAR_EXPAND_HYST,
  SPLITTER_CLICK_SLOP,
  MAIN_COLLAPSE_AT,
  SIDEBAR_WIDTH_MS,
} from './features/sidebar';
import { SquadWizardModal } from './features/squads';
import { WindowControls } from './features/window';
import { QuickTip } from './components/ui/QuickTip';
import { useScrollFade } from './hooks/useScrollFade';
import { usePhoneLayout, useVisualViewportAppHeight, prefersCoarsePointer } from './hooks/usePhoneLayout';
import {
  useAttachments,
  useChatEvents,
  useParallelTasks,
  useSessions,
} from './features/chat/hooks';
import type { AssistantStatusPlaceholder } from './features/chat/assistantStatusPlaceholder';
import { countAssistantRepliesAfter } from './features/chat/unreadCounts';
import { applyTheme, subscribeSystemTheme, resolvedOrbTheme } from './utils/theme';
import { mergeSettingsPatch } from './utils/settingsPatch';
import { updateScrollFade } from './utils/scrollFade';
import { lastUserQueryText } from './utils/memoryListMeta';
import { reconcileById } from './utils/reconcileRoster';
import {
  beginLayoutAnim,
  isLayoutBusy,
  subscribeLayoutBusyGate,
} from './utils/windowResizeGate';
import {
  blobToWhisperAudio,
  openMicStream as openMicStreamHelper,
  pickRecorderMimeType,
  transcribeWithLocalWhisper,
} from './voice';
import { formatSystemError } from './utils/formatSystemError';
import { appendVoiceTranscript } from './utils/appendVoiceTranscript';
import { joinMenuSections } from './utils/joinMenuSections';
import { showSystemNotification, truncateNotifyBody, windowIsFocused } from './utils/systemNotify';
import { applyOptimisticSendFailure, rememberReconciledLocalId } from './utils/optimisticSend';
import {
  formatMessageWithAttachments,
  resolveMessageAttachments,
} from './utils/messageAttachments';
import { isAbortLikeError, isMcpToolName ,
  type TaskRecord,
} from '@okbot/shared';
import { toast, ToastHost, requestConfirm, ConfirmHost } from './components/ui';
import type {
  Selection,
  SessionItem,
  SquadWizardState,
  MenuState,
  RenameTarget,
  BotFormValues,
  ToolCard,
  TurnPhase,
} from './types';
import type { DockTipTarget } from './features/sidebar';
import {
  upsertParallelTask,
  type ParallelTask,
} from './features/chat/ParallelTasksStrip';
import {
  EMOJI_PRESETS,
  MESSAGE_PAGE_SIZE,
  TOOL_IDS,
  DEFAULT_TOOL_PREFERENCES,
  DEFAULT_CONTEXT_COMPRESSION,
  DEFAULT_SECURITY,
  SQUAD_CAPTAIN_SPEAKER_ID,
  normalizeContextCompression,
  normalizeModelSettings,
  normalizeSecuritySettings,
  resolveModelConfig,
  formatContextWindowBadge,
  randomBotAvatarType,
  type BotAvatarShape,
  createId,
  createOwnerGroupId,
  UNGROUPED_OWNER_GROUP_ID,
  DEFAULT_NEW_OWNER_GROUP_NAME,
  allocateUniqueOwnerGroupName,
  normalizeOwnerGroupOrder,
  plainTextFromMarkdown,
  clipQuotePreview,
  stripThinkContent,
  type ApiFormat,
  type AppSettings,
  type CatalogModel,
  type SecurityBlockMode,
  type LanguageCode,
  type Bot,
  type BotSkill,
  type ChatMessage,
  type MessageTrace,
  type ScheduledJobInfo,
  type Squad,
  type SquadMember,
  type UpdaterStatus,
  type LocalizedChangelogNotes,
} from '@okbot/shared';
import {
  filterSchedulesForOwner,
  mergeOwnerScopedSkills,
  type MentionEntityRef,
} from './utils/entityMentions';


export function App() {
  const {
    bots,
    setBots,
    squads,
    setSquads,
    selection,
    setSelection,
    selectSession,
    markSessionUnread,
    clearUnreadForSelection,
    sessionHasUnread,
    sessions,
    sessionInteractedAt,
    avatarMotionNow,
    touchSessionInteraction,
  } = useSessions();

  const {
    parallelTasksByOwner,
    setParallelTasksByOwner,
    sendsInFlightRef,
  } = useParallelTasks();

  const [openTasksByOwner, setOpenTasksByOwner] = useState<Record<string, TaskRecord[]>>({});
  const [mentionSchedules, setMentionSchedules] = useState<ScheduledJobInfo[]>([]);
  const [mentionSkills, setMentionSkills] = useState<BotSkill[]>([]);

  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [dataDir, setDataDir] = useState('');
  const [hwAccelActive, setHwAccelActive] = useState(true);
  const [searchOpen, setSearchOpen] = useState(false);
  const [squadWizard, setSquadWizard] = useState<SquadWizardState | null>(null);
  const [settingsFocus, setSettingsFocus] = useState<{ tab: SettingsTab; sectionId: string } | null>(null);
  const [aboutOpen, setAboutOpen] = useState(false);
  /** process.platform from main — used to gate Windows frameless chrome only. */
  const [platform, setPlatform] = useState<string | null>(null);
  const [contextCompressionOwner, setContextCompressionOwner] = useState<string | null>(null);
  const [turnTraceView, setTurnTraceView] = useState<null | {
    messageId: string;
    trace?: MessageTrace;
  }>(null);
  const [updaterStatus, setUpdaterStatus] = useState<UpdaterStatus | null>(null);
  const [whatsNewNotes, setWhatsNewNotes] = useState<LocalizedChangelogNotes | null>(null);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [updaterModalBusy, setUpdaterModalBusy] = useState(false);
  /** Boot notices fired after `lang` is known (not on the first empty-deps frame). */
  const [bootToast, setBootToast] = useState<null | 'restoreMcp' | 'installFailed' | 'installNoSpace'>(null);
  const [highlightMessageId, setHighlightMessageId] = useState<string | null>(null);
  const pendingMessageFocusRef = useRef<{ botId: string; messageId: string } | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const memoryQuery = useMemo(() => lastUserQueryText(messages), [messages]);
  const [toolCardsByBot, setToolCardsByBot] = useState<Record<string, ToolCard[]>>({});
  const [statusPlaceholderByBot, setStatusPlaceholderByBot] = useState<
    Record<string, AssistantStatusPlaceholder>
  >({});
  const [promptContextView, setPromptContextView] = useState<null | {
    messageId: string;
    text: string;
    loading: boolean;
  }>(null);
  const [promptContextCopied, setPromptContextCopied] = useState(false);
  const [hasMoreOlder, setHasMoreOlder] = useState(false);
  const [olderBeforeMessageId, setOlderBeforeMessageId] = useState<string | null>(null);
  /** Owner id whose history is currently reflected in `messages` (null = none loaded). */
  const [historyOwnerId, setHistoryOwnerId] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const loadingOlderRef = useRef(false);
  const [draft, setDraft] = useState('');
  const draftRef = useRef('');
  /** Per-session composer text; survives session switches until send/clear. */
  const draftsByOwnerRef = useRef<Record<string, string>>({});
  /**
   * Sidebar subtitle drafts for *inactive* sessions (same map as the ref).
   * Updated on session switch / clear-send — not on every keystroke — so typing
   * in the active composer does not re-render the whole session list.
   */
  const [draftPreviewsByOwner, setDraftPreviewsByOwner] = useState<Record<string, string>>({});
  /** Owner id that `draft` / `draftRef` currently mirror (for map writes). */
  const draftOwnerRef = useRef<string | null>(null);
  const [quoteDraft, setQuoteDraft] = useState<{ messageId: string; preview: string } | null>(null);
  const quoteDraftRef = useRef<{ messageId: string; preview: string } | null>(null);
  /** Per-bot in-flight flag (streaming OR awaiting tool approval). */
  const [busyByBot, setBusyByBot] = useState<Record<string, boolean>>({});
  /** Count of renderer chatStart awaits per owner — keeps BorderBeam up while any parallel turn wraps up. */
  /** Unfinished parallel turns per owner (task strip when length > 1). */
  /** local_* ids already replaced by a persisted user_message. Failure must not re-append them. */
  const reconciledLocalIdsRef = useRef<Set<string>>(new Set());
  /** In-flight optimistic sends, including ones whose chat is not on screen. */
  const pendingOptimisticRef = useRef<Array<{ ownerId: string; localId: string }>>([]);
  /** Fine-grained turn status while busy (member pill + chat events). */
  /** Distinct thinking-orbs state per turn phase (libraries.dev/orbs). */
  const TURN_PHASE_ORB_STATE: Record<TurnPhase, OrbState> = {
    thinking: 'breathing',
    replying: 'composing',
    awaiting_approval: 'shaping',
    running_tool: 'working',
    running_shell: 'weaving',
    wrapping_up: 'solving',
  };
  const [turnPhaseByBot, setTurnPhaseByBot] = useState<Record<string, TurnPhase>>({});
  const [evolutionWaveNonceByOwner, setEvolutionWaveNonceByOwner] = useState<Record<string, number>>({});
  const evolutionWaveConsumedRef = useRef<Record<string, number>>({});
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsOpenRef = useRef(false);
  settingsOpenRef.current = settingsOpen;
  const openSettingsFreshRef = useRef<
    (focus?: { tab: SettingsTab; sectionId: string } | null) => Promise<void>
  >(async () => {});
  const [profileBot, setProfileBot] = useState<Bot | null>(null);
  /** 新建助手 dialog seed (random emoji / shape); null = closed. */
  const [newBotDraft, setNewBotDraft] = useState<{ emoji: string; botAvatarType: BotAvatarShape } | null>(null);
  const [createMenu, setCreateMenu] = useState(false);
  const [galleryOpen, setGalleryOpen] = useState(false);
  const [galleryTab, setGalleryTab] = useState<'assistants' | 'connectors'>('assistants');
  const [createMenuPos, setCreateMenuPos] = useState<{ top: number; left: number } | null>(null);
  const [listening, setListening] = useState(false);
  const [micStream, setMicStream] = useState<MediaStream | null>(null);
  const listeningRef = useRef(false);
  const electronAppPathRef = useRef<string>('');
  const [menu, setMenu] = useState<MenuState>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [renameTarget, setRenameTarget] = useState<RenameTarget>(null);
  const [renameValue, setRenameValue] = useState('');
  const skipRenameCommitRef = useRef(false);
  const [error, setError] = useState('');
  const [sidebarWidth, setSidebarWidth] = useState(loadSidebarWidth);
  /** Icon-rail chrome (`.narrow` + SessionSidebar). Deferred on collapse until
   *  `--sidebar-w` finishes so avatars stay left-aligned mid-animation. */
  const [railLayout, setRailLayout] = useState(() => loadSidebarWidth() <= SIDEBAR_NARROW_AT);
  const railLayoutRef = useRef(railLayout);
  const railLayoutTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const railLayoutOnEndRef = useRef<((ev: TransitionEvent) => void) | null>(null);
  const [immersiveChat, setImmersiveChat] = useState(loadImmersiveChat);
  const phoneLayout = usePhoneLayout();
  const [phoneNavOpen, setPhoneNavOpen] = useState(false);
  useVisualViewportAppHeight();

  // Phone / touch composer focus: Safari pans the layout viewport even with
  // overflow:hidden. Snap scroll back so --vv-* pinning stays aligned.
  useEffect(() => {
    if (!phoneLayout && !prefersCoarsePointer()) return;
    const onFocusIn = (e: FocusEvent) => {
      const t = e.target;
      if (!(t instanceof HTMLElement)) return;
      if (!t.closest('.composer')) return;
      window.scrollTo(0, 0);
      requestAnimationFrame(() => window.scrollTo(0, 0));
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, [phoneLayout]);

  const immersiveChatRef = useRef(immersiveChat);
  immersiveChatRef.current = immersiveChat;
  const [resizing, setResizing] = useState(false);
  /** Mid-drag MIN↔expanded snap: drop is-resizing so CSS transition can run, keep listeners. */
  const [snapAnimating, setSnapAnimating] = useState(false);
  const [dockScales, setDockScales] = useState<Record<string, number>>({});
  const [dockTip, setDockTip] = useState<null | {
    id: string;
    name: string;
    preview: string;
    top: number;
    left: number;
  } & (
    | {
        kind: 'bot';
        emoji: string;
        color: string;
        avatarKind?: import('@okbot/shared').BotAvatarKind;
        botAvatarType?: import('@okbot/shared').BotAvatarShape;
      }
    | { kind: 'squad'; members: SquadAvatarMember[] }
  )>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const messagesBoxRef = useRef<HTMLDivElement>(null);
  const sessionListRef = useRef<HTMLDivElement>(null);
  const createMenuRef = useRef<HTMLDivElement>(null);
  const newBtnRef = useRef<HTMLButtonElement>(null);
  const newBtnFooterRef = useRef<HTMLButtonElement>(null);
  const sidebarRef = useRef<HTMLElement | null>(null);
  const sidebarWidthRef = useRef(sidebarWidth);
  // During live splitter drag, onMove owns the ref (CSS-only updates). Syncing
  // from React state here would snap it back on incidental re-renders (stream).
  if (!resizing) {
    sidebarWidthRef.current = sidebarWidth;
  }
  /** Root .app node — write --sidebar-w here during live drag without React. */
  const appRef = useRef<HTMLDivElement | null>(null);
  const scrollSessionKeyRef = useRef<string>('');
  /** Shared 1:1 + squad: auto-follow only while the user stays near the bottom. */
  const stickToBottomRef = useRef(true);
  /** True while we programmatically pin scroll — ignore those scroll events for stick release. */
  const pinningScrollRef = useRef(false);
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);
  /** Assistant replies arrived while scrolled up — shown on jump-to-bottom button. */
  const [unreadBelowFoldCount, setUnreadBelowFoldCount] = useState(0);
  /** Last message id when the user left the bottom (anchor for below-fold count). */
  const belowFoldAnchorIdRef = useRef<string | null>(null);
  /** Distance ≤ this ⇒ at true bottom (subpixel / layout slack only). */
  const AT_BOTTOM_SLACK_PX = 16;
  /** Show jump button when scrolled up past this (tight hysteresis vs slack). */
  const JUMP_BUTTON_PX = 24;
  const composerRef = useRef<HTMLElement>(null);
  /** Bumped on session switch so ComposerEditable places caret at end. */
  const [composerSeekEndToken, setComposerSeekEndToken] = useState(0);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaChunksRef = useRef<Blob[]>([]);
  const voiceBusyRef = useRef(false);
  /** Session that owned the composer when the current voice recording started. */
  const voiceDraftOwnerRef = useRef<string | null>(null);
  const startingVoiceRef = useRef(false);
  const [voiceStatusLabel, setVoiceStatusLabel] = useState('');
  const streamingPreviewRef = useRef<Record<string, string>>({});
  const lastDockYRef = useRef<number | null>(null);
  /** Pending show delay for collapsed-sidebar dock tip (avatar + name + desc). */
  const dockTipTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** True while the tip card is visible — skip re-delay when sliding across sessions. */
  const dockTipVisibleRef = useRef(false);
  /** After leave-avatar hide, briefly skip show-delay when entering a neighboring avatar. */
  const dockTipScanUntilRef = useRef(0);
  const DOCK_TIP_SHOW_DELAY_MS = 500;
  /** Neighbor-avatar hop window after immediate leave-hide (not for tip-card hover). */
  const DOCK_TIP_SCAN_MS = 200;

  function clearDockTipTimer() {
    if (dockTipTimerRef.current != null) {
      clearTimeout(dockTipTimerRef.current);
      dockTipTimerRef.current = null;
    }
  }

  function hideDockTip() {
    clearDockTipTimer();
    dockTipVisibleRef.current = false;
    setDockTip(null);
  }

  /** Leave avatar / rail: hide tip immediately (do not keep open while moving toward the card). */
  function scheduleHideDockTip() {
    if (dockTipVisibleRef.current) {
      dockTipScanUntilRef.current = Date.now() + DOCK_TIP_SCAN_MS;
    }
    hideDockTip();
  }
  const updateDraft = useCallback((value: string) => {
    draftRef.current = value;
    const owner = draftOwnerRef.current;
    if (owner) {
      if (value) draftsByOwnerRef.current[owner] = value;
      else delete draftsByOwnerRef.current[owner];
      // Drop list 「草稿」 when composer is cleared/sent (active row never shows it).
      if (!value) {
        setDraftPreviewsByOwner((prev) => {
          if (!(owner in prev)) return prev;
          const next = { ...prev };
          delete next[owner];
          return next;
        });
      }
    }
    setDraft(value);
  }, []);

  const updateQuoteDraft = useCallback((value: { messageId: string; preview: string } | null) => {
    quoteDraftRef.current = value;
    setQuoteDraft(value);
  }, []);

  const dragRef = useRef<{
    startX: number;
    startW: number;
    fromNarrow: boolean;
    pinnedCollapsed: boolean;
    /** After mid-drag threshold snap: next meaningful move re-enters live tracking. */
    resumeLive?: boolean;
    /** performance.now() until which snapAnimating must stay on so --sidebar-w ease is not killed by is-resizing. */
    snapUntil?: number;
  } | null>(null);

  const narrow = railLayout;
  const lang = resolveUiLang(settings?.language);

  const {
    attachments,
    attachmentsRef,
    updateAttachments,
    clearAttachments,
    onPickAttach,
    onRemoveAttachment,
    onPasteFiles,
    fileDragOver,
    onChatDragEnter,
    onChatDragLeave,
    onChatDragOver,
    onChatDrop,
  } = useAttachments({
    lang,
    listening,
    ownerId: selection?.id ?? null,
  });


  useEffect(() => {
    if (!narrow) {
      setDockScales({});
      hideDockTip();
    }
  }, [narrow]);

  useEffect(() => {
    if (settings?.sidebarDockMagnify === false) {
      lastDockYRef.current = null;
      setDockScales({});
    }
  }, [settings?.sidebarDockMagnify]);

  useEffect(
    () => () => {
      clearDockTipTimer();
    },
    [],
  );

  const selectedBot = useMemo(
    () => (selection?.kind === 'bot' ? bots.find((b) => b.id === selection.id) ?? null : null),
    [bots, selection],
  );

  async function copyTextToClipboard(text: string) {
    if (typeof window.okbot.copyText === 'function') {
      await window.okbot.copyText(text);
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      /* fall through */
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.top = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, ta.value.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    if (!ok) throw new Error('复制失败');
  }



  const selectedSquad = useMemo(
    () => (selection?.kind === 'squad' ? squads.find((g) => g.id === selection.id) ?? null : null),
    [squads, selection],
  );

  // Composer `@` catalog: bots + squads + schedules + skills.
  // Schedules/skills are current-session-owner only (never cross-member).
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const jobs = await window.okbot.listScheduledJobs();
        if (!cancelled) setMentionSchedules(Array.isArray(jobs) ? jobs : []);
      } catch {
        if (!cancelled) setMentionSchedules([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selection?.id, selection?.kind]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        // Current member / squad only — never other members' skills, never globals.
        const memberIds: string[] =
          selection?.kind === 'bot'
            ? [selection.id]
            : selection?.kind === 'squad'
              ? (squads.find((s) => s.id === selection.id)?.members.map((m) => m.botId) ?? [])
              : [];
        if (!memberIds.length) {
          if (!cancelled) setMentionSkills([]);
          return;
        }
        const locals = await Promise.all(memberIds.map((id) => window.okbot.listBotSkills(id)));
        if (!cancelled) setMentionSkills(mergeOwnerScopedSkills(locals));
      } catch {
        if (!cancelled) setMentionSkills([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selection?.id, selection?.kind, squads]);

  const mentionCatalog = useMemo<MentionEntityRef[]>(() => {
    const items: MentionEntityRef[] = [];
    for (const b of bots) {
      items.push({
        kind: 'bot',
        id: b.id,
        label: b.name,
        emoji: b.emoji,
        color: b.color,
        avatarKind: b.avatarKind,
        botAvatarType: b.botAvatarType,
        subtitle: b.description || undefined,
      });
    }
    for (const s of squads) {
      items.push({
        kind: 'squad',
        id: s.id,
        label: s.name,
        emoji: '👥',
        subtitle: s.description || undefined,
      });
    }
    // Automations: only the open session owner (bot or squad), never cross-member.
    const ownerId = selection?.kind === 'bot' || selection?.kind === 'squad' ? selection.id : null;
    for (const j of filterSchedulesForOwner(mentionSchedules, ownerId)) {
      items.push({
        kind: 'schedule',
        id: j.id,
        label: (j.title || '').trim() || j.scheduleLabel || j.id,
        emoji: '⏰',
        subtitle: j.scheduleLabel || undefined,
      });
    }
    for (const sk of mentionSkills) {
      items.push({
        kind: 'skill',
        id: sk.slug,
        label: (sk.name || '').trim() || sk.slug,
        emoji: '🧩',
        subtitle: sk.description || undefined,
      });
    }
    return items;
  }, [bots, squads, mentionSchedules, mentionSkills, selection?.id, selection?.kind]);


  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  /** Distinguishes two loads of the same owner (A→B→A). */
  const historyLoadGenRef = useRef(0);

  /** Copy a ready SSE curl for a bot/squad local HTTP API endpoint (selection or explicit). */
  async function copyGatewayHttpRequestUrl(target?: { kind: 'bot' | 'squad'; id: string }) {
    const sel = target ?? (
      selectionRef.current?.kind === 'bot' || selectionRef.current?.kind === 'squad'
        ? { kind: selectionRef.current.kind, id: selectionRef.current.id }
        : null
    );
    const kind = sel?.kind ?? null;
    const id = sel?.id ?? '';
    if (!kind || !id) return;

    const api = settings?.gatewayHttpApi;
    const port = api?.port ?? 18765;

    const pathKind = kind === 'squad' ? 'squads' : 'bots';
    const url = `http://127.0.0.1:${port}/v1/${pathKind}/${id}/messages`;
    const sampleText = lang === 'en' ? 'Hello' : '你好';
    const body = JSON.stringify({ text: sampleText });
    // Shell-safe one-liner via JSON.stringify quoting; matches GUIDE §6.1 SSE shape.
    const curl = [
      'curl -N -X POST',
      JSON.stringify(url),
      '-H',
      '"Authorization: Bearer $OKBOT_TOKEN"',
      '-H',
      JSON.stringify('Accept: text/event-stream'),
      '-H',
      JSON.stringify('Content-Type: application/json'),
      '-d',
      JSON.stringify(body),
    ].join(' ');

    try {
      await copyTextToClipboard(curl);
      toast.success(t(lang, 'copyRequestUrlCopied'));
    } catch (err) {
      toast.error(formatSystemError(err));
    }
  }

  async function openPromptContext(messageId: string) {
    const sel = selectionRef.current;
    const ownerId = sel?.kind === 'bot' || sel?.kind === 'squad' ? sel.id : null;
    if (!ownerId) return;
    setPromptContextCopied(false);
    setPromptContextView({ messageId, text: '', loading: true });
    try {
      const res = await window.okbot.getPromptContext(ownerId, messageId);
      setPromptContextView({
        messageId,
        text: res?.text ?? '',
        loading: false,
      });
    } catch (err) {
      setPromptContextView({
        messageId,
        text: err instanceof Error ? err.message : String(err),
        loading: false,
      });
    }
  }
  const squadsRef = useRef(squads);
  squadsRef.current = squads;

  /** Unfocused window: system notification for a finished reply or a waiting approval. */
  const notifyUnfocusedRef = useRef<
    (
      ownerId: string,
      kind: 'reply' | 'approval',
      toolName?: string,
      eventId?: string,
      replyBody?: string,
    ) => void
  >(() => {});
  notifyUnfocusedRef.current = (ownerId, kind, toolName, eventId, replyBody) => {
    if (!ownerId || settings?.notifications === false || windowIsFocused()) return;
    const isSquad = ownerId.startsWith('squad_');
    const name = isSquad
      ? squads.find((s) => s.id === ownerId)?.name
      : bots.find((b) => b.id === ownerId)?.name;
    // Include the event id so two replies of the same kind within 5s both notify.
    const idPart = (eventId || '').trim().slice(0, 64);
    const replyText = kind === 'reply' ? truncateNotifyBody(replyBody || '') : '';
    showSystemNotification({
      title: name || 'OkBot',
      body:
        kind === 'reply'
          ? replyText
          : t(lang, 'notifyApprovalWaiting', { tool: toolName || '' }),
      tag: idPart ? `${ownerId}:${kind}:${idPart}` : `${ownerId}:${kind}`,
      onClick: () => {
        // windowFocus restores/shows; skip redundant window.focus() which stacked
        // with steal-focus and contributed to mouse stutter on wake.
        void window.okbot.windowFocus?.();
        selectSession({ kind: isSquad ? 'squad' : 'bot', id: ownerId });
      },
    });
  };

  // Back in the window: the open chat is read (defer so focus itself stays light).
  useEffect(() => {
    let timer: number | null = null;
    const onFocus = () => {
      if (timer != null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        const sel = selectionRef.current;
        if (sel?.kind !== 'bot' && sel?.kind !== 'squad') return;
        const owner =
          sel.kind === 'squad' ? squads.find((s) => s.id === sel.id) : bots.find((b) => b.id === sel.id);
        if (owner?.hasUnreadReply) markSessionUnread(sel.id, false);
      }, 80);
    };
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      if (timer != null) window.clearTimeout(timer);
    };
  }, [bots, squads]);

  const selectedBotId = selectedBot?.id;
  const chatOwnerId = selectedBot?.id ?? selectedSquad?.id ?? null;

  useEffect(() => {
    clearAttachments();
  }, [chatOwnerId, clearAttachments]);

  /** Active bot/squad resolved model → collapsible `<think>` (default off). */
  const showThinking = useMemo(() => {
    const modelSettings = normalizeModelSettings(settings?.model);
    const override = selectedBot
      ? { providerId: selectedBot.providerId, modelId: selectedBot.modelId }
      : selectedSquad
        ? { providerId: selectedSquad.providerId, modelId: selectedSquad.modelId }
        : null;
    return resolveModelConfig(modelSettings, override).showThinking;
  }, [settings?.model, selectedBot, selectedSquad]);

  /** Provider display name / model name (or id) for the round-usage popover. */
  const usageModelRef = useMemo(() => {
    const modelSettings = normalizeModelSettings(settings?.model);
    const override = selectedBot
      ? { providerId: selectedBot.providerId, modelId: selectedBot.modelId }
      : selectedSquad
        ? { providerId: selectedSquad.providerId, modelId: selectedSquad.modelId }
        : null;
    const providers = modelSettings.providers || [];
    const oPid = (override?.providerId || '').trim();
    const oMid = (override?.modelId || '').trim();
    let provider = oPid ? providers.find((p) => p.id === oPid) || null : null;
    let modelId = oMid;
    if (provider && modelId) {
      const enabled = provider.models.filter((m) => m.enabled);
      const pool = enabled.length ? enabled : provider.models;
      if (!pool.some((m) => m.id === modelId)) {
        modelId = pool[0]?.id || '';
      }
    } else {
      provider =
        providers.find((p) => p.id === modelSettings.defaultProviderId) ||
        providers[0] ||
        null;
      if (provider) {
        const enabled = provider.models.filter((m) => m.enabled);
        const pool = enabled.length ? enabled : provider.models;
        modelId =
          (modelSettings.defaultModelId &&
            pool.find((m) => m.id === modelSettings.defaultModelId)?.id) ||
          pool[0]?.id ||
          '';
      } else {
        modelId = '';
      }
    }
    if (!provider?.id || !modelId) return '';
    const providerLabel = provider.name.trim() || provider.id;
    const catalog = provider.models.find((m) => m.id === modelId);
    const modelLabel = (catalog?.name || '').trim() || modelId;
    return `${providerLabel}/${modelLabel}`;
  }, [settings?.model, selectedBot, selectedSquad]);

  const messagesLoading = chatOwnerId !== null && historyOwnerId !== chatOwnerId;
  const busy = chatOwnerId ? !!busyByBot[chatOwnerId] : false;
  const toolCards = chatOwnerId ? toolCardsByBot[chatOwnerId] ?? [] : [];
  const turnPhase: TurnPhase = chatOwnerId
    ? turnPhaseByBot[chatOwnerId] ?? 'thinking'
    : 'thinking';
  const turnStatusText =
    turnPhase === 'awaiting_approval'
      ? t(lang, 'toolWaiting')
      : turnPhase === 'running_tool'
        ? t(lang, 'statusRunningTool')
        : turnPhase === 'running_shell'
          ? t(lang, 'statusRunningShell')
          : turnPhase === 'replying'
            ? t(lang, 'statusReplying')
            : turnPhase === 'wrapping_up'
              ? t(lang, 'statusWrappingUp')
              : t(lang, 'thinking');
  const botIsWorking = useCallback(
    (botId: string) =>
      !!busyByBot[botId] || (toolCardsByBot[botId] ?? []).some((c) => c.status === 'pending'),
    [busyByBot, toolCardsByBot],
  );

  // Include group membership so 移至 / 创建分组 triggers the same FLIP path as 隐藏/显示.
  const sessionOrderKey = [
    ...(settings?.pinnedOwnerIds ?? []),
    ...(settings?.hiddenOwnerIds ?? []),
    ...(settings?.ownerGroups ?? []).map((g) => g.id),
    ...(settings?.ownerGroupOrder ?? []),
    ...Object.entries(settings?.ownerGroupMembership ?? {})
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([ownerId, groupId]) => `${ownerId}>${groupId}`),
    ...sessions.map((s) => (s.kind === 'bot' ? `bot:${s.bot.id}` : `squad:${s.squad.id}`)),
  ].join('|');
  useSessionListFlip(sessionListRef, sessionOrderKey);


  const refreshBootstrap = useCallback(async () => {
    const boot = await window.okbot.getBootstrap();
    setBots(boot.bots);
    setSquads(boot.squads);
    setSettings(boot.settings);
    setDataDir(boot.dataDir);
    setHwAccelActive(boot.hardwareAccelerationActive !== false);
    applyTheme(boot.settings.theme);
    document.documentElement.lang = resolveUiLang(boot.settings.language) === 'en' ? 'en' : 'zh-CN';
    // Restore in-flight tool approvals / busy flags after window remount (main still holds them).
    const nextBusy: Record<string, boolean> = {};
    for (const id of boot.busyBotIds ?? []) nextBusy[id] = true;
    const nextCards: Record<string, ToolCard[]> = {};
    for (const req of boot.pendingToolRequests ?? []) {
      nextBusy[req.botId] = true;
      const list = nextCards[req.botId] ?? [];
      if (!list.some((c) => c.requestId === req.requestId)) {
        list.push({
          requestId: req.requestId,
          messageId: req.messageId,
          toolName: req.toolName,
          arguments: req.arguments,
          status: 'pending',
        });
        nextCards[req.botId] = list;
      }
    }
    setBusyByBot(nextBusy);
    setToolCardsByBot(nextCards);
    const nextPhase: Record<string, TurnPhase> = {};
    for (const id of Object.keys(nextBusy)) nextPhase[id] = 'thinking';
    for (const botId of Object.keys(nextCards)) {
      if ((nextCards[botId] ?? []).some((c) => c.status === 'pending')) {
        nextPhase[botId] = 'awaiting_approval';
      }
    }
    setTurnPhaseByBot(nextPhase);

    if (boot.settingsLoadWarning) {
      toast.error(boot.settingsLoadWarning, { duration: 12000 });
    }
    if (boot.restoreMcpTurnedOff) setBootToast('restoreMcp');

    // Re-open the last session after cold start / window remount.
    const last = loadLastSelection();
    if (last?.kind === 'bot' && boot.bots.some((b: Bot) => b.id === last.id)) {
      selectSession(last);
    } else if (last?.kind === 'squad' && boot.squads.some((g: Squad) => g.id === last.id)) {
      selectSession(last);
    }
  }, []);

  useEffect(() => {
    void refreshBootstrap();
  }, [refreshBootstrap]);

  // Hot client-gateway switch: reload roster/settings without app relaunch.
  // Close settings first so a dirty modal cannot flush the old gateway payload
  // into the new one (SettingsModal also discards pending on this event).
  useEffect(() => {
    const onReconnect = () => {
      setSettingsOpen(false);
      setSelection(null);
      setMessages([]);
      void refreshBootstrap();
    };
    window.addEventListener('okbot:gateway-reconnected', onReconnect);
    return () => window.removeEventListener('okbot:gateway-reconnected', onReconnect);
  }, [refreshBootstrap, setSelection]);

  useEffect(() => {
    // Debounce: splitter drag used to hit localStorage every mousemove.
    const t = window.setTimeout(() => {
      try {
        localStorage.setItem('okbot.sidebarWidth', String(sidebarWidth));
      } catch {
        /* ignore */
      }
    }, 180);
    return () => window.clearTimeout(t);
  }, [sidebarWidth]);

  useEffect(() => {
    saveImmersiveChat(immersiveChat);
  }, [immersiveChat]);

  useEffect(() => {
    if (!phoneLayout || immersiveChat) setPhoneNavOpen(false);
  }, [phoneLayout, immersiveChat]);

  useEffect(() => {
    if (!phoneNavOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      setPhoneNavOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [phoneNavOpen]);

  useEffect(() => {
    if (!selection) return;
    saveLastSelection(selection);
  }, [selection]);

  // Last expanded width; distinguish manual collapse vs auto-collapse.
  const lastExpandedWidthRef = useRef(
    sidebarWidth > SIDEBAR_NARROW_AT
      ? Math.min(SIDEBAR_MAX, sidebarWidth)
      : SIDEBAR_DEFAULT,
  );
  const manualCollapsedRef = useRef(sidebarWidth <= SIDEBAR_NARROW_AT);
  const autoCollapsedRef = useRef(false);
  /** How the sidebar last entered rail mode — drives splitter click restore. */
  const collapseReasonRef = useRef<'click' | 'drag' | null>(
    sidebarWidth <= SIDEBAR_NARROW_AT ? 'drag' : null,
  );
  /** Width to restore when expanding after a click-collapse. */
  const clickRestoreWidthRef = useRef(
    sidebarWidth > SIDEBAR_NARROW_AT
      ? Math.min(SIDEBAR_MAX, sidebarWidth)
      : SIDEBAR_DEFAULT,
  );

  const maxSidebarForWindow = useCallback((winW = window.innerWidth) => {
    // Keep main pane >= MAIN_COLLAPSE_AT; if impossible, stay at icon rail.
    return Math.max(SIDEBAR_MIN, winW - MAIN_COLLAPSE_AT - 5);
  }, []);

  const clearRailLayoutTimer = useCallback(() => {
    if (railLayoutTimerRef.current != null) {
      clearTimeout(railLayoutTimerRef.current);
      railLayoutTimerRef.current = null;
    }
    const onEnd = railLayoutOnEndRef.current;
    if (onEnd) {
      appRef.current?.removeEventListener('transitionend', onEnd);
      railLayoutOnEndRef.current = null;
    }
  }, []);

  /** Apply / clear icon-rail layout (`.narrow` + React `railLayout`) in one turn. */
  const applyRailLayout = useCallback((want: boolean) => {
    clearRailLayoutTimer();
    railLayoutRef.current = want;
    const el = appRef.current;
    if (el && !el.classList.contains('phone-layout')) {
      el.classList.toggle('narrow', want);
    }
    setRailLayout(want);
  }, [clearRailLayoutTimer]);

  /** Write --sidebar-w on the shell without waiting for React.
   *  By default also syncs `.narrow` to the width band (live splitter drag).
   *  Pass `syncRail: false` while a collapse width animation is in flight so
   *  session/pin avatars stay left-aligned until `--sidebar-w` settles. */
  const writeSidebarWidthCss = useCallback((px: number, syncRail = true) => {
    const el = appRef.current;
    if (!el) return;
    // Immersive drives --sidebar-w to 0 via the inline style; do not let a
    // live drag / auto-collapse write the persisted width back mid-hide.
    if (immersiveChatRef.current) {
      el.style.setProperty('--sidebar-w', '0px');
      return;
    }
    el.style.setProperty('--sidebar-w', `${px}px`);
    // Pin avatar footprint tracks the width band immediately (not deferred
    // railLayout). Otherwise 置顶 stays 56px until transitionend then jumps to rail size.
    el.style.setProperty(
      '--pin-avatar',
      px <= SIDEBAR_NARROW_AT ? 'var(--rail-avatar)' : '56px',
    );
    if (!syncRail || el.classList.contains('phone-layout')) return;
    const wantNarrow = px <= SIDEBAR_NARROW_AT;
    el.classList.toggle('narrow', wantNarrow);
    if (railLayoutRef.current !== wantNarrow) {
      railLayoutRef.current = wantNarrow;
      setRailLayout(wantNarrow);
    }
  }, []);

  /** After collapse width eases to the rail, flip chrome to centered icon layout.
   *  Expand flips immediately (caller); collapse waits so avatar X stays put. */
  const scheduleRailLayoutAfterCollapse = useCallback((el: HTMLElement | null) => {
    clearRailLayoutTimer();
    const apply = () => {
      clearRailLayoutTimer();
      applyRailLayout(true);
    };
    const onEnd = (ev: TransitionEvent) => {
      if (ev.target !== el) return;
      if (ev.propertyName && ev.propertyName !== '--sidebar-w') return;
      apply();
    };
    railLayoutOnEndRef.current = onEnd;
    el?.addEventListener('transitionend', onEnd);
    railLayoutTimerRef.current = setTimeout(apply, SIDEBAR_WIDTH_MS + 80);
  }, [applyRailLayout, clearRailLayoutTimer]);

  /** Set width; CSS transition on --sidebar-w handles smooth collapse/expand when idle.
   *  Caller must not have `.is-resizing` / `html.is-window-resizing` (those set transition:none).
   *  Collapse: keep expanded row layout (avatar left) until width transition ends. */
  const animateSidebarWidth = useCallback((target: number) => {
    const clamped = Math.min(SIDEBAR_MAX, maxSidebarForWindow(), target);
    const prev = sidebarWidthRef.current;
    if (Math.abs(clamped - prev) < 0.5) return;
    const el = appRef.current;
    // If a live-drag class lingered, drop it and force a style pass so the
    // subsequent --sidebar-w write actually runs the cubic-bezier transition.
    if (el?.classList.contains('is-resizing')) {
      el.classList.remove('is-resizing');
      void el.offsetWidth;
    }
    const collapsing = prev > SIDEBAR_NARROW_AT && clamped <= SIDEBAR_NARROW_AT;
    const expanding = prev <= SIDEBAR_NARROW_AT && clamped > SIDEBAR_NARROW_AT;
    if (expanding) {
      applyRailLayout(false);
    }
    // Park frost + ResizeObservers for the --sidebar-w ease (same idea as
    // window-resize gate; keeps the width transition itself running).
    const endAnim = beginLayoutAnim(SIDEBAR_WIDTH_MS + 80);
    const onEnd = (ev: TransitionEvent) => {
      if (ev.target !== el) return;
      if (ev.propertyName && ev.propertyName !== '--sidebar-w') return;
      el?.removeEventListener('transitionend', onEnd);
      endAnim();
    };
    el?.addEventListener('transitionend', onEnd);
    sidebarWidthRef.current = clamped;
    writeSidebarWidthCss(clamped, !collapsing);
    setSidebarWidth(clamped);
    if (collapsing) {
      scheduleRailLayoutAfterCollapse(el);
    }
  }, [maxSidebarForWindow, writeSidebarWidthCss, applyRailLayout, scheduleRailLayoutAfterCollapse]);

  const readSidebarRenderedWidth = useCallback(() => {
    const el = sidebarRef.current;
    if (el) {
      const w = el.getBoundingClientRect().width;
      if (Number.isFinite(w) && w > 0) return w;
    }
    return sidebarWidthRef.current;
  }, []);

  useEffect(() => () => clearRailLayoutTimer(), [clearRailLayoutTimer]);

  useEffect(() => {
    if (sidebarWidth > SIDEBAR_NARROW_AT && !autoCollapsedRef.current) {
      lastExpandedWidthRef.current = Math.min(SIDEBAR_MAX, sidebarWidth);
    }
  }, [sidebarWidth]);

  // Auto-collapse only while expanded (or already auto-collapsed). Never expand after manual collapse.
  useEffect(() => {
    let raf = 0;
    let autoAnimClearTimer: ReturnType<typeof setTimeout> | null = null;
    const clearAutoAnimClass = () => {
      if (autoAnimClearTimer != null) {
        clearTimeout(autoAnimClearTimer);
        autoAnimClearTimer = null;
      }
      appRef.current?.classList.remove('is-sidebar-auto-animating');
    };
    /** Window-resize auto collapse/expand: same ~0.3s ease as click/drag snaps.
     *  `html.is-window-resizing .app` sets transition:none — override with
     *  `.is-sidebar-auto-animating` for this one-shot width change only. */
    const animateAutoSidebarWidth = (target: number) => {
      const clamped = Math.min(SIDEBAR_MAX, maxSidebarForWindow(), target);
      const prev = sidebarWidthRef.current;
      if (Math.abs(clamped - prev) < 0.5) return;
      const el = appRef.current;
      clearAutoAnimClass();
      if (el) {
        el.classList.add('is-sidebar-auto-animating');
        void el.offsetWidth;
      }
      // Keep observers/frost parked through the width ease even after the
      // window-resize settle (~120ms) fires mid-animation.
      beginLayoutAnim(SIDEBAR_WIDTH_MS + 80);
      const collapsing = prev > SIDEBAR_NARROW_AT && clamped <= SIDEBAR_NARROW_AT;
      const expanding = prev <= SIDEBAR_NARROW_AT && clamped > SIDEBAR_NARROW_AT;
      if (expanding) {
        applyRailLayout(false);
      }
      sidebarWidthRef.current = clamped;
      writeSidebarWidthCss(clamped, !collapsing);
      const crossedNarrow =
        (prev <= SIDEBAR_NARROW_AT) !== (clamped <= SIDEBAR_NARROW_AT);
      if (crossedNarrow) {
        flushSync(() => {
          setSidebarWidth(clamped);
        });
      } else {
        setSidebarWidth(clamped);
      }
      if (collapsing) {
        scheduleRailLayoutAfterCollapse(el);
      }
      const onEnd = (ev: TransitionEvent) => {
        if (ev.target !== el) return;
        if (ev.propertyName && ev.propertyName !== '--sidebar-w') return;
        el?.removeEventListener('transitionend', onEnd);
        clearAutoAnimClass();
      };
      el?.addEventListener('transitionend', onEnd);
      autoAnimClearTimer = setTimeout(() => {
        el?.removeEventListener('transitionend', onEnd);
        clearAutoAnimClass();
      }, SIDEBAR_WIDTH_MS + 80);
    };
    const check = () => {
      if (immersiveChatRef.current) return;
      if (manualCollapsedRef.current) return;
      const winW = window.innerWidth;
      const expanded = Math.max(lastExpandedWidthRef.current, SIDEBAR_NARROW_AT + 1);
      const shouldCollapse = winW - expanded - 5 < MAIN_COLLAPSE_AT;
      if (shouldCollapse) {
        autoCollapsedRef.current = true;
        // Only animate when leaving expanded — avoid work every resize frame
        // while already on the icon rail.
        if (sidebarWidthRef.current > SIDEBAR_MIN + 0.5) {
          animateAutoSidebarWidth(SIDEBAR_MIN);
        }
        return;
      }
      if (autoCollapsedRef.current) {
        autoCollapsedRef.current = false;
        animateAutoSidebarWidth(expanded);
      }
    };
    const onResize = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(check);
    };
    check();
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      cancelAnimationFrame(raf);
      clearAutoAnimClass();
    };
  }, [maxSidebarForWindow, writeSidebarWidthCss, applyRailLayout, scheduleRailLayoutAfterCollapse]);

  const tryExpandSidebar = useCallback(() => {
    const target = Math.min(
      SIDEBAR_MAX,
      Math.max(lastExpandedWidthRef.current, SIDEBAR_DEFAULT),
      maxSidebarForWindow(),
    );
    if (target <= SIDEBAR_NARROW_AT) return false; // main too narrow to expand
    manualCollapsedRef.current = false;
    autoCollapsedRef.current = false;
    collapseReasonRef.current = null;
    animateSidebarWidth(target);
    return true;
  }, [animateSidebarWidth, maxSidebarForWindow]);

  useEffect(() => {
    // Desktop-only. Gateway pages have no traffic lights; a throw here unmounts the tree.
    void window.okbot.setTrafficLightPosition?.({ x: 14, y: 14 });
  }, []);

  useEffect(() => {
    let cancelled = false;
    void window.okbot.getAppInfo().then((info) => {
      if (cancelled) return;
      setPlatform(info.platform);
      document.documentElement.dataset.platform = info.platform;
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    document.documentElement.dataset.translucent =
      settings?.translucent === true ? 'true' : 'false';
  }, [settings?.translucent]);

  // `system` theme: keep concrete data-theme in sync with OS (matchMedia + main nativeTheme).
  useEffect(() => {
    if (!settings || settings.theme !== 'system') return;
    applyTheme('system');
    const unsubMedia = subscribeSystemTheme(() => applyTheme('system'));
    const unsubIpc = window.okbot.onNativeThemeUpdated(() => applyTheme('system'));
    return () => {
      unsubMedia();
      unsubIpc();
    };
  }, [settings?.theme]);

  // Main may persist closeAction / theme (tray) without going through saveSettings IPC.
  // Gateway WebUI/attach also push via httpOkbot onSettingsChanged (settings_changed SSE).
  useEffect(() => {
    const unsub = window.okbot.onSettingsChanged((next) => {
      // Keep client chrome (theme/translucent) in sync even while Settings is open.
      applyTheme(next.theme);
      document.documentElement.dataset.translucent =
        next.translucent === true ? 'true' : 'false';
      // Skip replacing full App settings while the modal holds unsaved drafts,
      // but still patch tray-writable client chrome so Settings drafts cannot
      // autosave a stale theme over a menu-bar theme change.
      if (settingsOpenRef.current) {
        setSettings((prev) =>
          prev
            ? {
                ...prev,
                theme: next.theme,
                translucent: next.translucent,
                closeAction: next.closeAction,
              }
            : next,
        );
        return;
      }
      setSettings(next);
    });
    return unsub;
  }, []);

  useEffect(() => {
    // Desktop Electron (owner + attach). Pure browser WebUI has no auto-updater.
    if (isPureWebUi()) return;
    let cancelled = false;
    const getStatus = window.okbot.updaterGetStatus;
    if (typeof getStatus === 'function') {
      void getStatus().then((s) => {
        if (cancelled) return;
        setUpdaterStatus(s);
        if (s?.lastInstallFailed) {
          setBootToast(s.lastInstallFailed === 'no_space' ? 'installNoSpace' : 'installFailed');
        }
        const phase = s?.phase;
        const showUpdate =
          !!s?.availableVersion &&
          (phase === 'available' || phase === 'downloading' || phase === 'downloaded') &&
          (s.forceUpdate === true || s.updatePromptDismissed !== true);
        if (showUpdate) setUpdateModalOpen(true);
      });
    }
    const onEvent = window.okbot.onUpdaterEvent;
    const off =
      typeof onEvent === 'function'
        ? onEvent((s) => {
            setUpdaterStatus(s);
            const phase = s?.phase;
            const showUpdate =
              !!s?.availableVersion &&
              (phase === 'available' || phase === 'downloading' || phase === 'downloaded') &&
              (s.forceUpdate === true || s.updatePromptDismissed !== true);
            if (showUpdate) setUpdateModalOpen(true);
            else if (s?.updatePromptDismissed) setUpdateModalOpen(false);
          })
        : undefined;
    return () => {
      cancelled = true;
      off?.();
    };
  }, []);

  // First open after upgrading: What's New from bundled current-version changelog.
  // Skip on pure browser WebUI — no Electron updater / bundled changelog host.
  useEffect(() => {
    if (isPureWebUi()) return;
    let cancelled = false;
    const getWhatsNew = window.okbot.updaterGetWhatsNew;
    if (typeof getWhatsNew !== 'function') return;
    void getWhatsNew(lang).then((notes) => {
      if (cancelled) return;
      setWhatsNewNotes(notes);
    });
    return () => {
      cancelled = true;
    };
  }, [lang]);

  // Resolve toast text at show time so the first-frame language is not locked in.
  useEffect(() => {
    if (!bootToast) return;
    if (bootToast === 'restoreMcp') toast.info(t(lang, 'restoreMcpTurnedOff'), { duration: 12000 });
    else if (bootToast === 'installNoSpace') toast.error(t(lang, 'updateQuitInstallNoSpace'), { duration: 12000 });
    else toast.error(t(lang, 'updateQuitInstallFailed'), { duration: 12000 });
    setBootToast(null);
  }, [bootToast, lang]);

  useChatEvents({
    lang,
    selectionRef,
    streamingPreviewRef,
    pendingOptimisticRef,
    reconciledLocalIdsRef,
    sendsInFlightRef,
    notifyUnfocusedRef,
    markSessionUnread,
    setBots,
    setSquads,
    setSettings,
    settingsOpenRef,
    setSelection,
    setMessages,
    setToolCardsByBot,
    setBusyByBot,
    setTurnPhaseByBot,
    setParallelTasksByOwner,
    setOpenTasksByOwner,
    setStatusPlaceholderByBot,
    setEvolutionWaveNonceByOwner,
  });

  useEffect(() => {
    const ownerId =
      selection?.kind === 'bot' || selection?.kind === 'squad' ? selection.id : undefined;
    setEvolutionWaveNonceByOwner((prev) => retainVisibleEvolutionWave(prev, ownerId));
  }, [selection?.id]);


  const pinMessagesToBottom = useCallback(() => {
    const box = messagesBoxRef.current;
    if (!box) {
      bottomRef.current?.scrollIntoView({ behavior: 'auto' });
      return;
    }
    pinningScrollRef.current = true;
    const apply = () => {
      box.scrollTop = box.scrollHeight;
    };
    apply();
    requestAnimationFrame(() => {
      apply();
      requestAnimationFrame(() => {
        apply();
        // Late markdown/image/layout growth: one more snap if still sticky.
        if (stickToBottomRef.current) apply();
        pinningScrollRef.current = false;
        updateScrollFade(box);
      });
    });
  }, []);

  useEffect(() => {
    const key =
      selection?.kind === 'bot'
        ? `bot:${selection.id}`
        : selection?.kind === 'squad'
          ? `squad:${selection.id}`
          : '';
    const switched = scrollSessionKeyRef.current !== key;
    scrollSessionKeyRef.current = key;
    if (switched) {
      stickToBottomRef.current = true;
      setShowJumpToBottom(false);
      belowFoldAnchorIdRef.current = null;
      setUnreadBelowFoldCount(0);
      pinMessagesToBottom();
      return;
    }
    // Shared for 1:1 and squad: follow only while pinned near bottom.
    // Re-pin on messages / busy / turnPhase / toolCards / open-tasks so new
    // assistant bubbles, wrapping_up chrome, task chrome, and turn-end layout
    // settle still stick when allowed.
    if (!stickToBottomRef.current) return;
    pinMessagesToBottom();
    // Markdown/images/fonts and open-tasks/composer height can settle after paint.
    const timers = [50, 150, 320].map((ms) =>
      window.setTimeout(() => {
        if (stickToBottomRef.current) pinMessagesToBottom();
      }, ms),
    );
    return () => {
      for (const t of timers) window.clearTimeout(t);
    };
  }, [
    messages,
    busy,
    turnPhase,
    selection,
    toolCards,
    openTasksByOwner,
    chatOwnerId,
    pinMessagesToBottom,
  ]);

  // Below-fold unread: count new assistant replies after the leave-bottom anchor.
  useEffect(() => {
    if (stickToBottomRef.current) {
      belowFoldAnchorIdRef.current = null;
      setUnreadBelowFoldCount(0);
      return;
    }
    if (!belowFoldAnchorIdRef.current && messages.length) {
      belowFoldAnchorIdRef.current = messages[messages.length - 1]!.id;
    }
    setUnreadBelowFoldCount(
      countAssistantRepliesAfter(messages, belowFoldAnchorIdRef.current),
    );
  }, [messages, showJumpToBottom, selection]);

  useEffect(() => {
    const el = messagesBoxRef.current;
    if (!el) return;

    const distanceFromBottom = () => el.scrollHeight - el.scrollTop - el.clientHeight;

    const syncStickFromUserScroll = () => {
      // Ignore scroll events caused by our own pin (avoids false "scrolled away").
      if (pinningScrollRef.current) return;
      const distance = distanceFromBottom();
      const nearBottom = distance <= AT_BOTTOM_SLACK_PX;
      stickToBottomRef.current = nearBottom;
      const canScroll = el.scrollHeight > el.clientHeight + 1;
      // Hide jump only when truly near bottom; show once past tight hysteresis.
      setShowJumpToBottom(canScroll && distance > JUMP_BUTTON_PX);
      if (nearBottom) {
        belowFoldAnchorIdRef.current = null;
        setUnreadBelowFoldCount(0);
      }
    };

    let pinRaf: number | null = null;
    let resizePinRaf: number | null = null;
    const pinIfSticky = () => {
      // During live window resize: skip RO/MO thrash (observers disconnected
      // below). Stick-to-bottom still gets a cheap per-frame scrollTop pin via
      // onWinResize so the transcript does not drift then snap on settle.
      if (isLayoutBusy()) return;
      if (!stickToBottomRef.current) {
        // Content grew while user is reading history — refresh jump affordance.
        const distance = distanceFromBottom();
        const canScroll = el.scrollHeight > el.clientHeight + 1;
        setShowJumpToBottom(canScroll && distance > JUMP_BUTTON_PX);
        return;
      }
      // Coalesce RO/MO storms during streaming into one pin per frame.
      if (pinRaf != null) return;
      pinRaf = requestAnimationFrame(() => {
        pinRaf = null;
        if (!stickToBottomRef.current || isLayoutBusy()) return;
        pinningScrollRef.current = true;
        const apply = () => {
          el.scrollTop = el.scrollHeight;
        };
        apply();
        requestAnimationFrame(() => {
          apply();
          requestAnimationFrame(() => {
            if (stickToBottomRef.current) apply();
            pinningScrollRef.current = false;
            setShowJumpToBottom(false);
            belowFoldAnchorIdRef.current = null;
            setUnreadBelowFoldCount(0);
            updateScrollFade(el);
          });
        });
      });
    };

    el.addEventListener('scroll', syncStickFromUserScroll, { passive: true });

    // Observe the scrollport + a single growing content wrapper — NOT every
    // bubble. Per-child RO fired N times on each window-resize frame and was
    // the main resize jank source (scrollHeight reads + nested scrollTop writes).
    const content =
      el.querySelector('.messages-content') ?? el.firstElementChild ?? el;
    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            pinIfSticky();
          })
        : null;
    const mo =
      typeof MutationObserver !== 'undefined'
        ? new MutationObserver(() => {
            pinIfSticky();
          })
        : null;
    const observePin = () => {
      ro?.observe(el);
      if (content instanceof Element && content !== el) ro?.observe(content);
      // childList only — characterData storms during streaming are covered by
      // the content-wrapper ResizeObserver when height grows.
      mo?.observe(el, { childList: true, subtree: true });
    };
    const disconnectPin = () => {
      ro?.disconnect();
      mo?.disconnect();
    };
    let pinWatching = !isLayoutBusy();
    if (pinWatching) observePin();

    const unsubBusy = subscribeLayoutBusyGate({
      onBusy: () => {
        // Drop RO/MO for window-resize / sidebar-width / drawer slides; keep a
        // light stick-to-bottom pin so height changes do not leave a gap then
        // snap when the gate settles.
        if (pinWatching) {
          pinWatching = false;
          disconnectPin();
        }
      },
      onSettle: () => {
        if (resizePinRaf != null) {
          cancelAnimationFrame(resizePinRaf);
          resizePinRaf = null;
        }
        if (!pinWatching) {
          pinWatching = true;
          observePin();
        }
        pinIfSticky();
        updateScrollFade(el);
      },
    });
    const onWinResize = () => {
      if (!isLayoutBusy()) return;
      if (!stickToBottomRef.current) return;
      if (resizePinRaf != null) return;
      resizePinRaf = requestAnimationFrame(() => {
        resizePinRaf = null;
        if (!stickToBottomRef.current || !isLayoutBusy()) return;
        pinningScrollRef.current = true;
        el.scrollTop = el.scrollHeight;
        pinningScrollRef.current = false;
      });
    };
    window.addEventListener('resize', onWinResize);

    syncStickFromUserScroll();
    return () => {
      el.removeEventListener('scroll', syncStickFromUserScroll);
      window.removeEventListener('resize', onWinResize);
      if (pinRaf != null) cancelAnimationFrame(pinRaf);
      if (resizePinRaf != null) cancelAnimationFrame(resizePinRaf);
      disconnectPin();
      unsubBusy();
    };
  }, [chatOwnerId, AT_BOTTOM_SLACK_PX, JUMP_BUTTON_PX]);

  useScrollFade(messagesBoxRef, [chatOwnerId]);

  useEffect(() => {
    if (!chatOwnerId) return;
    if (newBotDraft || profileBot) return;
    // Phone: auto-focusing the composer after a session tap opens the keyboard
    // and lets iOS Safari pan the visual viewport (black gap under the UI).
    if (phoneLayout || prefersCoarsePointer()) return;
    const id = window.requestAnimationFrame(() => {
      composerRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(id);
  }, [chatOwnerId, newBotDraft, profileBot, phoneLayout]);

  // Load open multi-task queue for the active chat (UI above composer).
  useEffect(() => {
    const owner = chatOwnerId;
    if (!owner || typeof window.okbot.getTasks !== 'function') {
      return;
    }
    let cancelled = false;
    window.okbot
      .getTasks(owner)
      .then((tasks) => {
        if (cancelled) return;
        setOpenTasksByOwner((prev) => ({ ...prev, [owner]: tasks || [] }));
      })
      .catch((err) => {
        console.error('[okbot] getTasks failed', err);
      });
    return () => {
      cancelled = true;
    };
  }, [chatOwnerId]);

  // Restore per-session draft (and clear quote) when switching chats.
  // After the controlled value commits, place caret at end so typing continues.
  // Also pin textarea scroll to bottom so a tall draft's caret end stays visible
  // after max-height / is-multiline layout settles (nested rAF).
  useEffect(() => {
    const next = chatOwnerId ? (draftsByOwnerRef.current[chatOwnerId] ?? '') : '';
    draftOwnerRef.current = chatOwnerId;
    draftRef.current = next;
    setDraft(next);
    updateQuoteDraft(null);
    // Snapshot drafts for inactive-session list previews (active row uses last reply).
    setDraftPreviewsByOwner({ ...draftsByOwnerRef.current });
    if (!chatOwnerId) return;
    let cancelled = false;
    setComposerSeekEndToken((n) => n + 1);
    const id = window.requestAnimationFrame(() => {
      const el = composerRef.current;
      if (!el || cancelled) return;
      el.scrollTop = el.scrollHeight;
      // Second frame: ChatComposer useLayoutEffect may still flip is-multiline / height.
      window.requestAnimationFrame(() => {
        if (cancelled) return;
        const ta = composerRef.current;
        if (!ta) return;
        ta.scrollTop = ta.scrollHeight;
      });
    });
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(id);
    };
  }, [chatOwnerId, updateQuoteDraft]);

  useScrollFade(sessionListRef, [bots, squads]);

  
  // Keep session context menus inside the window (flip/clamp near edges).
  useLayoutEffect(() => {
    if (!menu) return;
    const el = menuRef.current;
    if (!el) return;
    const pad = 8;
    const { width, height } = el.getBoundingClientRect();
    const maxX = Math.max(pad, window.innerWidth - width - pad);
    const maxY = Math.max(pad, window.innerHeight - height - pad);
    const x = Math.min(Math.max(pad, menu.x), maxX);
    const y = Math.min(Math.max(pad, menu.y), maxY);
    if (x !== menu.x || y !== menu.y) {
      setMenu({ ...menu, x, y });
    }
  }, [menu]);

  // Clamp 「移至」 secondary menus inside the window (flip left / shift vertically).
  useLayoutEffect(() => {
    if (!menu) return;
    const root = menuRef.current;
    if (!root) return;
    const pad = 8;
    const wraps = root.querySelectorAll<HTMLElement>('.menu-item-submenu');
    const cleanups: Array<() => void> = [];
    wraps.forEach((wrap) => {
      const sub = wrap.querySelector<HTMLElement>('.menu-submenu');
      if (!sub) return;
      const place = () => {
        const trigger = wrap.getBoundingClientRect();
        // Measure while forced visible (CSS also shows on :hover).
        const prevVis = sub.style.visibility;
        const prevDisp = sub.style.display;
        sub.style.visibility = 'hidden';
        sub.style.display = 'block';
        const sw = sub.offsetWidth || 160;
        const sh = sub.offsetHeight || 120;
        sub.style.visibility = prevVis;
        sub.style.display = prevDisp;
        let left = trigger.right - 4;
        let top = trigger.top - 4;
        if (left + sw > window.innerWidth - pad) {
          left = trigger.left - sw + 4;
        }
        left = Math.min(Math.max(pad, left), Math.max(pad, window.innerWidth - sw - pad));
        if (top + sh > window.innerHeight - pad) {
          top = window.innerHeight - sh - pad;
        }
        top = Math.min(Math.max(pad, top), Math.max(pad, window.innerHeight - sh - pad));
        sub.style.left = `${left}px`;
        sub.style.top = `${top}px`;
      };
      const onEnter = () => place();
      wrap.addEventListener('mouseenter', onEnter);
      wrap.addEventListener('focusin', onEnter);
      cleanups.push(() => {
        wrap.removeEventListener('mouseenter', onEnter);
        wrap.removeEventListener('focusin', onEnter);
      });
    });
    return () => cleanups.forEach((fn) => fn());
  }, [menu]);

  // Dismiss session context menu on any outside pointerdown (capture), including
  // sidebar + / search / chrome that stopPropagation on click — otherwise the
  // create menu can open while the right-click menu stays visible.
  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (e: PointerEvent) => {
      const el = e.target as Node | null;
      if (!el) return;
      if (menuRef.current?.contains(el)) return;
      setMenu(null);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [menu]);

  useEffect(() => {
    if (!createMenu) return;
    const onPointerDown = (e: PointerEvent) => {
      const el = e.target as Node | null;
      if (!el) return;
      if (createMenuRef.current?.contains(el)) return;
      if (newBtnRef.current?.contains(el)) return;
      if (newBtnFooterRef.current?.contains(el)) return;
      setCreateMenu(false);
      setCreateMenuPos(null);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [createMenu]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'k') return;
      e.preventDefault();
      setSearchOpen(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const { hintsVisible, hintByOwnerId } = useSessionDigitShortcuts({
    enabled: !!settings,
    platform,
    sessions,
    pinnedOwnerIds: settings?.pinnedOwnerIds ?? [],
    hiddenOwnerIds: settings?.hiddenOwnerIds ?? [],
    ownerGroups: settings?.ownerGroups ?? [],
    ownerGroupOrder: settings?.ownerGroupOrder ?? [],
    ownerGroupMembership: settings?.ownerGroupMembership ?? {},
    onSelect: (sel) => {
      selectSession(sel);
      setImmersiveChat(false);
      hideDockTip();
      if (phoneLayout) setPhoneNavOpen(false);
    },
  });

  const shortcutHintByOwnerId = useMemo(() => {
    if (!hintsVisible) return undefined;
    const out: Record<string, string> = {};
    for (const [id, slot] of Object.entries(hintByOwnerId)) {
      out[id] = slot.label;
    }
    return out;
  }, [hintsVisible, hintByOwnerId]);

  const selectSessionRef = useRef(selectSession);
  selectSessionRef.current = selectSession;

  useEffect(() => {
    return window.okbot.onShellNavigate((payload) => {
      if (payload.action === 'settings') {
        setImmersiveChat(false);
        const tab = typeof payload.tab === 'string' ? payload.tab : '';
        const sectionId = typeof payload.sectionId === 'string' ? payload.sectionId : '';
        if (tab || sectionId) {
          void openSettingsFreshRef.current({
            tab: (tab || 'general') as SettingsTab,
            sectionId,
          });
        } else {
          void openSettingsFreshRef.current(null);
        }
        return;
      }
      if (payload.action === 'openSession') {
        setSettingsOpen(false);
        setImmersiveChat(false);
        const id = (payload.id || '').trim();
        if (!id) return;
        const kind = payload.kind === 'squad' ? 'squad' : 'bot';
        selectSessionRef.current({ kind, id });
        return;
      }
      if (payload.action === 'sessions') {
        setSettingsOpen(false);
        setImmersiveChat(false);
        // Expand sidebar if collapsed to rail.
        if (sidebarWidthRef.current <= SIDEBAR_NARROW_AT) {
          const restore = lastExpandedWidthRef.current || SIDEBAR_DEFAULT;
          const w = Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, restore));
          sidebarWidthRef.current = w;
          writeSidebarWidthCss(w, true);
          setSidebarWidth(w);
          applyRailLayout(false);
          manualCollapsedRef.current = false;
          autoCollapsedRef.current = false;
        }
        // Focus session list for keyboard users.
        requestAnimationFrame(() => {
          sessionListRef.current?.focus?.();
          sidebarRef.current?.scrollIntoView?.({ block: 'nearest' });
        });
      }
    });
  }, []);

  const handleGlobalSearchSelect = useCallback(
    (target: GlobalSearchSelect) => {
      if (target.kind === 'bot') {
        selectSession({ kind: 'bot', id: target.id });
        setHighlightMessageId(null);
        pendingMessageFocusRef.current = null;
        return;
      }
      if (target.kind === 'squad') {
        selectSession({ kind: 'squad', id: target.id });
        setHighlightMessageId(null);
        pendingMessageFocusRef.current = null;
        return;
      }
      if (target.kind === 'settings') {
        void openSettingsFreshRef.current({ tab: target.tab, sectionId: target.sectionId });
        return;
      }
      // message
      const sameOwner =
        (selectionRef.current?.kind === 'bot' || selectionRef.current?.kind === 'squad') &&
        selectionRef.current.id === target.botId;
      pendingMessageFocusRef.current = { botId: target.botId, messageId: target.messageId };
      setHighlightMessageId(null);
      if (sameOwner) {
        // Same session: load effect will not re-run — focus directly.
        void (async () => {
          const owner = target.botId;
          const gen = ++historyLoadGenRef.current;
          try {
            // Prefer page API so older history remains loadable (getMessages is capped).
            const page = await window.okbot.getMessagesPage(owner, {
              limit: MESSAGE_PAGE_SIZE,
            });
            if (gen !== historyLoadGenRef.current) return;
            if (selectionRef.current?.id !== owner) return;
            let msgs = page.messages || [];
            let hasMore = page.hasMore === true;
            let beforeId = page.nextBeforeMessageId ?? null;
            // Walk older pages until the target is present, history ends, or page cap.
            const maxJumpPages = 30;
            let jumpPages = 0;
            let foundTarget =
              !target.messageId || msgs.some((m: ChatMessage) => m.id === target.messageId);
            while (!foundTarget && hasMore && beforeId && jumpPages < maxJumpPages) {
              jumpPages += 1;
              const older = await window.okbot.getMessagesPage(owner, {
                limit: MESSAGE_PAGE_SIZE,
                beforeMessageId: beforeId,
              });
              if (gen !== historyLoadGenRef.current) return;
              if (selectionRef.current?.id !== owner) return;
              msgs = [...(older.messages || []), ...msgs];
              hasMore = older.hasMore === true;
              beforeId = older.nextBeforeMessageId ?? null;
              foundTarget = msgs.some((m: ChatMessage) => m.id === target.messageId);
            }
            setMessages(msgs);
            setHasMoreOlder(hasMore);
            setOlderBeforeMessageId(beforeId);
            pendingMessageFocusRef.current = null;
            if (foundTarget && target.messageId) {
              setHighlightMessageId(target.messageId);
            } else if (target.messageId) {
              toast.info(t(lang, 'jumpMessageTooOld'), { duration: 8000 });
            }
          } catch (err) {
            toast.error(formatSystemError(err));
          }
        })();
        return;
      }
      selectSession({ kind: target.ownerKind, id: target.botId });
    },
    [],
  );

  useEffect(() => {
    return () => {
      listeningRef.current = false;
      const recorder = mediaRecorderRef.current;
      mediaRecorderRef.current = null;
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          /* ignore */
        }
      }
      mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    };
  }, []);


  useEffect(() => {
    const gen = ++historyLoadGenRef.current;
    async function load() {
      const owner = chatOwnerId;
      if (!owner) {
        setMessages([]);
        setHasMoreOlder(false);
        setOlderBeforeMessageId(null);
        setHistoryOwnerId(null);
        return;
      }
      // Clear transcript immediately; keep `historyOwnerId` on the previous
      // owner so `messagesLoading` stays true until this fetch settles.
      setMessages([]);
      setHasMoreOlder(false);
      setOlderBeforeMessageId(null);
      const pending = pendingMessageFocusRef.current;
      const wantId =
        pending && pending.botId === owner ? pending.messageId : null;

      try {
        if (wantId) {
          const page = await window.okbot.getMessagesPage(owner, {
            limit: MESSAGE_PAGE_SIZE,
          });
          if (gen !== historyLoadGenRef.current) return;
          if (selectionRef.current?.id !== owner) return;
          let msgs = page.messages || [];
          let hasMore = page.hasMore === true;
          let beforeId = page.nextBeforeMessageId ?? null;
          const maxJumpPages = 30;
          let jumpPages = 0;
          let foundTarget = !wantId || msgs.some((m: ChatMessage) => m.id === wantId);
          while (!foundTarget && hasMore && beforeId && jumpPages < maxJumpPages) {
            jumpPages += 1;
            const older = await window.okbot.getMessagesPage(owner, {
              limit: MESSAGE_PAGE_SIZE,
              beforeMessageId: beforeId,
            });
            if (gen !== historyLoadGenRef.current) return;
            if (selectionRef.current?.id !== owner) return;
            msgs = [...(older.messages || []), ...msgs];
            hasMore = older.hasMore === true;
            beforeId = older.nextBeforeMessageId ?? null;
            foundTarget = msgs.some((m: ChatMessage) => m.id === wantId);
          }
          setMessages(msgs);
          setHasMoreOlder(hasMore);
          setOlderBeforeMessageId(beforeId);
          pendingMessageFocusRef.current = null;
          if (foundTarget && wantId) {
            setHighlightMessageId(wantId);
          } else if (wantId) {
            toast.info(t(lang, 'jumpMessageTooOld'), { duration: 8000 });
          }
          setHistoryOwnerId(owner);
          return;
        }

        const page = await window.okbot.getMessagesPage(owner, {
          limit: MESSAGE_PAGE_SIZE,
        });
        if (gen !== historyLoadGenRef.current) return;
        if (selectionRef.current?.id !== owner) return;
        setMessages(page.messages);
        setHasMoreOlder(page.hasMore);
        setOlderBeforeMessageId(page.nextBeforeMessageId);
        setHistoryOwnerId(owner);
      } catch (err) {
        if (gen !== historyLoadGenRef.current) return;
        if (selectionRef.current?.id !== owner) return;
        setMessages([]);
        setHasMoreOlder(false);
        setOlderBeforeMessageId(null);
        setHistoryOwnerId(owner);
        toast.error(formatSystemError(err));
      }
    }
    void load();
  }, [chatOwnerId]);

  useEffect(() => {
    if (!highlightMessageId) return;
    const id = highlightMessageId;
    let tries = 0;
    let cancelled = false;
    const timers: number[] = [];
    const tick = () => {
      if (cancelled) return;
      const el = document.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`);
      if (el) {
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        return;
      }
      tries += 1;
      if (tries < 20) timers.push(window.setTimeout(tick, 50));
    };
    timers.push(window.setTimeout(tick, 40));
    timers.push(window.setTimeout(() => setHighlightMessageId(null), 2200));
    return () => {
      cancelled = true;
      for (const timer of timers) window.clearTimeout(timer);
    };
    // Intentionally omit `messages`: streaming deltas must not re-force scroll to highlight.
  }, [highlightMessageId]);

  useEffect(() => {
    const el = messagesBoxRef.current;
    if (!el) return;
    const onScroll = () => {
      if (el.scrollTop > 48) return;
      void loadOlderMessages();
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [chatOwnerId, hasMoreOlder, olderBeforeMessageId]);



  useEffect(() => {
    if (!resizing) return;

    /** End live drag so `.is-resizing { transition: none }` lifts before --sidebar-w animates.
     *  Optional `pinWidth` syncs React state to the live CSS width in the same
     *  frame so clearing is-resizing does not flash a stale `--sidebar-w`. */
    const endLiveResize = (pinWidth?: number) => {
      flushSync(() => {
        if (pinWidth != null && Number.isFinite(pinWidth)) {
          sidebarWidthRef.current = pinWidth;
          setSidebarWidth(pinWidth);
        }
        setSnapAnimating(false);
        setResizing(false);
      });
      dragRef.current = null;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };

    /** Threshold snap mid-drag: animate width but keep the drag session alive.
     *  Clears is-resizing (via snapAnimating) so the cubic-bezier runs, rebases
     *  startX/startW to the pointer + target so further mousemove works without
     *  a new mousedown. Next meaningful move re-enters live tracking. */
    const snapAnimateKeepDrag = (target: number, e: MouseEvent, drag: NonNullable<typeof dragRef.current>) => {
      const clamped = Math.min(SIDEBAR_MAX, maxSidebarForWindow(), target);
      const prev = sidebarWidthRef.current;
      const collapsing = prev > SIDEBAR_NARROW_AT && clamped <= SIDEBAR_NARROW_AT;
      const expanding = prev <= SIDEBAR_NARROW_AT && clamped > SIDEBAR_NARROW_AT;
      flushSync(() => {
        setSnapAnimating(true);
      });
      const el = appRef.current;
      if (el) void el.offsetWidth;
      if (expanding) {
        applyRailLayout(false);
      }
      beginLayoutAnim(SIDEBAR_WIDTH_MS + 80);
      sidebarWidthRef.current = clamped;
      writeSidebarWidthCss(clamped, !collapsing);
      flushSync(() => {
        setSidebarWidth(clamped);
      });
      if (collapsing) {
        scheduleRailLayoutAfterCollapse(el);
      }
      drag.startX = e.clientX;
      drag.startW = clamped;
      drag.resumeLive = true;
      // Hold snapAnimating through the width ease. Clearing it on the next
      // mousemove (resumeLive) re-adds is-resizing / transition:none and made
      // drag-expand jump with no animation while drag-collapse still "felt"
      // animated from the pre-threshold live shrink.
      drag.snapUntil = performance.now() + SIDEBAR_WIDTH_MS;
    };

    const onMove = (e: MouseEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      // Hold width steady inside click slop so a click does not nudge then snap.
      // Also lets a mid-drag threshold CSS animation finish if the pointer is still.
      if (Math.abs(e.clientX - drag.startX) <= SPLITTER_CLICK_SLOP) return;
      // Re-enter live tracking after threshold snap (finger still down).
      // Wait out the --sidebar-w ease first so drag-expand actually animates;
      // then rebase to the rendered width before re-enabling is-resizing.
      if (drag.resumeLive) {
        if (drag.snapUntil != null && performance.now() < drag.snapUntil) {
          return;
        }
        drag.resumeLive = false;
        drag.snapUntil = undefined;
        const rendered = readSidebarRenderedWidth();
        sidebarWidthRef.current = rendered;
        writeSidebarWidthCss(rendered, true);
        drag.startW = rendered;
        drag.startX = e.clientX;
        flushSync(() => {
          setSidebarWidth(rendered);
          setSnapAnimating(false);
        });
        return;
      }
      const maxW = Math.min(SIDEBAR_MAX, maxSidebarForWindow());
      let next = Math.min(
        maxW,
        Math.max(SIDEBAR_MIN, drag.startW + (e.clientX - drag.startX)),
      );
      // When main would be < 450, cannot expand past icon rail.
      if (maxW <= SIDEBAR_NARROW_AT) {
        next = SIDEBAR_MIN;
        drag.pinnedCollapsed = true;
      } else if (drag.fromNarrow || drag.pinnedCollapsed) {
        // From rail: keep collapsed until past hysteresis, then re-expand.
        if (next < SIDEBAR_NARROW_AT + SIDEBAR_EXPAND_HYST) {
          next = SIDEBAR_MIN;
        } else {
          // Crossing out of rail: animate expand but keep drag session so the
          // user can keep widening without a second mousedown.
          drag.pinnedCollapsed = false;
          drag.fromNarrow = false;
          const target = Math.min(
            maxW,
            Math.max(next, lastExpandedWidthRef.current, SIDEBAR_NARROW_AT + 1),
          );
          collapseReasonRef.current = null;
          manualCollapsedRef.current = false;
          autoCollapsedRef.current = false;
          lastExpandedWidthRef.current = target;
          snapAnimateKeepDrag(target, e, drag);
          return;
        }
      } else if (next <= SIDEBAR_NARROW_AT) {
        // Expanded drag crossed traffic-light-safe threshold → animate to rail.
        // Keep drag session + rebase so further moves (e.g. re-widen) still work.
        drag.pinnedCollapsed = true;
        drag.fromNarrow = true;
        collapseReasonRef.current = 'drag';
        manualCollapsedRef.current = true;
        autoCollapsedRef.current = false;
        snapAnimateKeepDrag(SIDEBAR_MIN, e, drag);
        return;
      }
      // Live drag: drive --sidebar-w via CSS only so chat/transcript do not
      // re-render on every mousemove. Commit to React when the icon-rail band
      // flips (SessionSidebar narrow layout) or on mouseup.
      // If a collapse snap is still easing, do not force `.narrow` early on a
      // wiggle that stays in the rail band — avatar X must stay left until end.
      const prev = sidebarWidthRef.current;
      sidebarWidthRef.current = next;
      const deferRail =
        railLayoutTimerRef.current != null && next <= SIDEBAR_NARROW_AT;
      writeSidebarWidthCss(next, !deferRail);
      const crossed =
        (prev <= SIDEBAR_NARROW_AT) !== (next <= SIDEBAR_NARROW_AT);
      if (crossed && !deferRail) {
        flushSync(() => {
          setSidebarWidth(next);
        });
      }
    };
    const onUp = (e: MouseEvent) => {
      const drag = dragRef.current;
      const dx = drag ? Math.abs(e.clientX - drag.startX) : SPLITTER_CLICK_SLOP + 1;
      const isClick = !!drag && dx <= SPLITTER_CLICK_SLOP;
      // Capture before endLiveResize: clearing is-resizing re-enables the
      // `if (!resizing) ref = state` sync, which would clobber the live CSS width.
      const liveW = sidebarWidthRef.current;

      // Lift transition:none before committing width so click toggle animates.
      // Pin live width for drag-end so React style does not flash a stale value.
      endLiveResize(isClick ? undefined : liveW);

      if (isClick && drag) {
        if (!drag.fromNarrow) {
          // Expanded → collapse; remember width for click-restore.
          const remember = Math.min(
            SIDEBAR_MAX,
            Math.max(drag.startW, SIDEBAR_NARROW_AT + 1),
          );
          clickRestoreWidthRef.current = remember;
          lastExpandedWidthRef.current = remember;
          collapseReasonRef.current = 'click';
          manualCollapsedRef.current = true;
          autoCollapsedRef.current = false;
          animateSidebarWidth(SIDEBAR_MIN);
        } else if (collapseReasonRef.current === 'click') {
          // Collapsed via click → restore remembered width.
          const target = Math.min(
            SIDEBAR_MAX,
            maxSidebarForWindow(),
            Math.max(clickRestoreWidthRef.current, SIDEBAR_NARROW_AT + 1),
          );
          if (target > SIDEBAR_NARROW_AT) {
            collapseReasonRef.current = null;
            manualCollapsedRef.current = false;
            autoCollapsedRef.current = false;
            lastExpandedWidthRef.current = target;
            animateSidebarWidth(target);
          }
        } else {
          // Collapsed via drag (or unknown) → expand to max.
          const target = Math.min(SIDEBAR_MAX, maxSidebarForWindow());
          if (target > SIDEBAR_NARROW_AT) {
            collapseReasonRef.current = null;
            manualCollapsedRef.current = false;
            autoCollapsedRef.current = false;
            lastExpandedWidthRef.current = target;
            animateSidebarWidth(target);
          }
        }
      } else if (drag) {
        const w = liveW;
        if (w <= SIDEBAR_NARROW_AT) {
          manualCollapsedRef.current = true;
          autoCollapsedRef.current = false;
          collapseReasonRef.current = 'drag';
          animateSidebarWidth(SIDEBAR_MIN);
        } else {
          manualCollapsedRef.current = false;
          autoCollapsedRef.current = false;
          collapseReasonRef.current = null;
          lastExpandedWidthRef.current = w;
          // Sync React to the live CSS width (may have skipped setState mid-drag).
          writeSidebarWidthCss(w);
          setSidebarWidth(w);
        }
      }
    };
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [resizing, maxSidebarForWindow, writeSidebarWidthCss, animateSidebarWidth, applyRailLayout, scheduleRailLayoutAfterCollapse, readSidebarRenderedWidth]);

  function startCreateBot() {
    setCreateMenu(false);
    setCreateMenuPos(null);
    // Name + avatar first; the assistant is created only on 「确认」.
    setNewBotDraft({
      emoji: EMOJI_PRESETS[Math.floor(Math.random() * EMOJI_PRESETS.length)],
      botAvatarType: randomBotAvatarType(),
    });
  }

  async function confirmCreateBot(draft: NewBotDraft) {
    let bot: Bot;
    try {
      bot = await window.okbot.createBot({
        name: draft.name,
        description: '',
        emoji: draft.emoji,
        color: draft.color,
        avatarKind: draft.avatarKind,
        botAvatarType: draft.botAvatarType,
      });
    } catch (err) {
      toast.error(formatSystemError(err));
      throw err;
    }
    setNewBotDraft(null);
    setBots(await window.okbot.listBots());
    selectSession({ kind: 'bot', id: bot.id });
    // Model-driven onboarding: the model writes the greeting + first options.
    try {
      await window.okbot.startBotOnboarding(bot.id);
    } catch (err) {
      toast.error(formatSystemError(err));
    }
  }

  async function persistBotForm(botId: string, values: BotFormValues) {
    const updated = await window.okbot.updateBot(botId, {
      name: values.name,
      // description evolved by post-turn refresh (read-only in form)
      emoji: values.emoji,
      color: values.color,
      providerId: values.providerId,
      modelId: values.modelId,
      avatarKind: values.avatarKind,
      botAvatarType: values.botAvatarType,
      ...(values.useGlobalSkills !== undefined
        ? { useGlobalSkills: values.useGlobalSkills === true }
        : {}),
      ...(values.enabledGlobalSkills !== undefined
        ? { enabledGlobalSkills: values.enabledGlobalSkills }
        : {}),
      ...(values.focusMode !== undefined ? { focusMode: values.focusMode === true } : {}),
    });
    // If Advanced AGENTS was edited, write after updateBot so it wins over syncSoulMdProfile.
    if (values.soulMdTouched && typeof values.soulMd === 'string') {
      await window.okbot.writeSoulMd(botId, values.soulMd);
    }
    return updated;
  }

  async function handleProfileApply(values: BotFormValues) {
    if (!profileBot) return;
    try {
      const updated = await persistBotForm(profileBot.id, values);
      const latest = await window.okbot.listBots();
      const next = latest.length ? latest : [updated];
      setBots((prev) => reconcileById(prev, next));
      setProfileBot(updated);
    } catch (err) {
      toast.error(formatSystemError(err));
    }
  }

  async function commitInlineRename() {
    if (skipRenameCommitRef.current) {
      skipRenameCommitRef.current = false;
      return;
    }
    if (!renameTarget) return;
    const name = renameValue.trim();
    const target = renameTarget;
    const prevName = target.name;
    setRenameTarget(null);
    setRenameValue('');
    if (target.kind === 'owner-group') {
      const nextName = name || prevName || DEFAULT_NEW_OWNER_GROUP_NAME;
      if (nextName === prevName) return;
      try {
        const disk = (await window.okbot.getSettings()) as AppSettings;
        const groups = (disk.ownerGroups || []).map((g) =>
          g.id === target.id ? { ...g, name: nextName } : g,
        );
        const saved = await window.okbot.saveSettings(
          mergeSettingsPatch(disk, { ownerGroups: groups }),
        );
        setSettings(saved);
      } catch (err) {
        toast.error(formatSystemError(err));
      }
      return;
    }
    if (!name || name === prevName) return;
    try {
      if (target.kind === 'bot') {
        const updated = await window.okbot.updateBot(target.id, { name });
        const latest = await window.okbot.listBots();
        setBots(latest.length ? latest : [updated]);
      } else {
        await window.okbot.updateSquad(target.id, { name });
        setSquads(await window.okbot.listSquads());
      }
    } catch (err) {
      toast.error(formatSystemError(err));
    }
  }

  function currentOwnerGroupId(ownerId: string): string {
    const gid = settings?.ownerGroupMembership?.[ownerId];
    if (gid && (settings?.ownerGroups || []).some((g) => g.id === gid)) return gid;
    return UNGROUPED_OWNER_GROUP_ID;
  }

  async function moveOwnerToGroup(ownerId: string, groupId: string) {
    try {
      const disk = (await window.okbot.getSettings()) as AppSettings;
      const membership = { ...(disk.ownerGroupMembership || {}) };
      if (groupId === UNGROUPED_OWNER_GROUP_ID) {
        delete membership[ownerId];
      } else {
        membership[ownerId] = groupId;
      }
      const saved = await window.okbot.saveSettings(
        mergeSettingsPatch(disk, { ownerGroupMembership: membership }),
      );
      setSettings(saved);
    } catch (err) {
      toast.error(formatSystemError(err));
    }
  }

  async function createGroupAndMoveOwner(ownerId: string) {
    try {
      const disk = (await window.okbot.getSettings()) as AppSettings;
      const id = createOwnerGroupId();
      const base = t(lang, 'newOwnerGroup') || DEFAULT_NEW_OWNER_GROUP_NAME;
      const name = allocateUniqueOwnerGroupName(disk.ownerGroups || [], base);
      // New group at top of both metadata list and display order.
      const groups = [{ id, name }, ...(disk.ownerGroups || [])];
      const prevOrder = normalizeOwnerGroupOrder(disk.ownerGroupOrder, disk.ownerGroups || []);
      const order = [
        id,
        ...prevOrder.filter((x) => x !== id),
      ];
      const membership = { ...(disk.ownerGroupMembership || {}), [ownerId]: id };
      const saved = await window.okbot.saveSettings(
        mergeSettingsPatch(disk, {
          ownerGroups: groups,
          ownerGroupOrder: order,
          ownerGroupMembership: membership,
        }),
      );
      setSettings(saved);
      if (narrow) tryExpandSidebar();
      setRenameTarget({ kind: 'owner-group', id, name });
      setRenameValue(name);
    } catch (err) {
      toast.error(formatSystemError(err));
    }
  }


  async function reorderOwnerGroupBefore(fromId: string, toId: string) {
    if (fromId === toId) return;
    try {
      const disk = (await window.okbot.getSettings()) as AppSettings;
      const order = normalizeOwnerGroupOrder(disk.ownerGroupOrder, disk.ownerGroups || []);
      const from = order.indexOf(fromId);
      const to = order.indexOf(toId);
      if (from < 0 || to < 0) return;
      const next = order.filter((id) => id !== fromId);
      const insertAt = next.indexOf(toId);
      if (insertAt < 0) return;
      next.splice(insertAt, 0, fromId);
      const saved = await window.okbot.saveSettings(
        mergeSettingsPatch(disk, { ownerGroupOrder: next }),
      );
      setSettings(saved);
    } catch (err) {
      toast.error(formatSystemError(err));
    }
  }

  function renderMoveMenuItems(ownerId: string) {
    const customGroups = settings?.ownerGroups ?? [];
    const currentGid = currentOwnerGroupId(ownerId);
    if (customGroups.length === 0) {
      return (
        <button
          type="button"
          onClick={() => {
            setMenu(null);
            void createGroupAndMoveOwner(ownerId);
          }}
        >
          <span className="menu-item-icon"><FolderPlusIcon /></span>
          <span>{t(lang, 'moveToNewGroup')}</span>
        </button>
      );
    }
    const byId = new Map(customGroups.map((g) => [g.id, g]));
    const order = normalizeOwnerGroupOrder(settings?.ownerGroupOrder, customGroups);
    return (
      <div className="menu-item-submenu">
        <button type="button" className="has-submenu" onClick={(e) => e.preventDefault()}>
          <span className="menu-item-icon"><FolderIcon /></span>
          <span>{t(lang, 'moveToGroup')}</span>
          <span className="menu-submenu-chevron" aria-hidden>
            <ChevronRightIcon />
          </span>
        </button>
        <div className="menu-submenu" onClick={(e) => e.stopPropagation()}>
          {order.map((gid) => {
            const isUngrouped = gid === UNGROUPED_OWNER_GROUP_ID;
            const label = isUngrouped
              ? t(lang, 'ungroupedGroup')
              : byId.get(gid)?.name || gid;
            return (
              <button
                key={gid}
                type="button"
                onClick={() => {
                  setMenu(null);
                  void moveOwnerToGroup(ownerId, gid);
                }}
              >
                <span className="menu-item-icon">
                  {currentGid === gid ? <CheckIcon /> : <FolderIcon />}
                </span>
                <span>{label}</span>
              </button>
            );
          })}
          <div className="menu-sep" />
          <button
            type="button"
            onClick={() => {
              setMenu(null);
              void createGroupAndMoveOwner(ownerId);
            }}
          >
            <span className="menu-item-icon"><FolderPlusIcon /></span>
            <span>{t(lang, 'createOwnerGroup')}</span>
          </button>
        </div>
      </div>
    );
  }

  function cancelInlineRename() {
    skipRenameCommitRef.current = true;
    setRenameTarget(null);
    setRenameValue('');
  }

  async function importAssistantPackage() {
    setCreateMenu(false);
    setCreateMenuPos(null);
    try {
      const res = await window.okbot.importAssistantPackage();
      if (!res || res.canceled || !('bot' in res)) return;
      setBots(await window.okbot.listBots());
      toast.success(t(lang, 'botPackageImported'));
    } catch (err) {
      toast.error(formatSystemError(err));
    }
  }

  function openAssistantGallery(tab: 'assistants' | 'connectors' = 'assistants') {
    setCreateMenu(false);
    setCreateMenuPos(null);
    // Entering 市场 clears session selection (no active chat row while on market).
    setSelection(null);
    saveLastSelection(null);
    setGalleryTab(tab);
    setGalleryOpen(true);
  }

  async function onGalleryAssistantInstalled(bot: Bot) {
    setGalleryOpen(false);
    try {
      setBots(await window.okbot.listBots());
    } catch {
      /* keep list; the select below still works once the list refreshes */
    }
    selectSession({ kind: 'bot', id: bot.id });
    toast.success(t(lang, 'galleryInstalled', { name: bot.name }));
    requestAnimationFrame(() => composerRef.current?.focus({ preventScroll: true }));
  }

  function openSquadWizard() {
    setCreateMenu(false);
    setCreateMenuPos(null);
    setError('');
    setSquadWizard({
      name: t(lang, 'squadDefaultName'),
      description: '',
      memberIds: [],
      providerId: '',
      modelId: '',
    });
  }

  function openSquadEditor(squad: Squad) {
    setCreateMenu(false);
    setCreateMenuPos(null);
    setError('');
    setSquadWizard({
      id: squad.id,
      name: squad.name,
      description: squad.description || '',
      memberIds: squad.members.map((m) => m.botId),
      providerId: squad.providerId || '',
      modelId: squad.modelId || '',
    });
  }

  async function submitSquadWizard() {
    if (!squadWizard) return;
    const name = squadWizard.name.trim();
    if (!name) {
      toast.error(t(lang, 'squadNeedName'));
      return;
    }
    const memberIds = squadWizard.memberIds;
    if (memberIds.length < 2) {
      toast.error(t(lang, 'squadNeedMembers'));
      return;
    }
    const members: SquadMember[] = memberIds.map((botId) => ({ botId }));
    try {
      if (squadWizard.id) {
        await window.okbot.updateSquad(squadWizard.id, {
          name,
          // description evolved by post-turn refresh (read-only in form)
          members,
          providerId: squadWizard.providerId.trim(),
          modelId: squadWizard.modelId.trim(),
        });
        setSquads(await window.okbot.listSquads());
        setSquadWizard(null);
      } else {
        const squad = await window.okbot.createSquad({
          name,
          description: squadWizard.description,
          members,
          providerId: squadWizard.providerId.trim() || undefined,
          modelId: squadWizard.modelId.trim() || undefined,
        });
        setSquads(await window.okbot.listSquads());
        setSquadWizard(null);
        selectSession({ kind: 'squad', id: squad.id });
      }
    } catch (err) {
      toast.error(formatSystemError(err));
    }
  }

  /** Edit drawer auto-save (BotForm-style); does not close the modal. */
  async function handleSquadApply(values: SquadWizardState) {
    if (!values.id) return;
    const name = values.name.trim();
    if (!name) return;
    const members: SquadMember[] = values.memberIds.map((botId) => ({ botId }));
    try {
      await window.okbot.updateSquad(values.id, {
        name,
        // description evolved by post-turn refresh (read-only in form)
        members,
        providerId: values.providerId.trim(),
        modelId: values.modelId.trim(),
      });
      setSquads(await window.okbot.listSquads());
    } catch (err) {
      toast.error(formatSystemError(err));
    }
  }

  function syncSquadMembers(nextIds: string[]) {
    if (!squadWizard) return;
    const prev = squadWizard.memberIds;
    const keep = prev.filter((id) => nextIds.includes(id));
    const added = nextIds.filter((id) => !prev.includes(id));
    const memberIds = [...keep, ...added];
    setSquadWizard({ ...squadWizard, memberIds });
  }

  

  async function loadOlderMessages() {
    if (!chatOwnerId) return;
    if (!hasMoreOlder || olderBeforeMessageId == null) return;
    if (loadingOlderRef.current) return;
    const box = messagesBoxRef.current;
    loadingOlderRef.current = true;
    setLoadingOlder(true);
    try {
      const prevHeight = box?.scrollHeight ?? 0;
      const prevTop = box?.scrollTop ?? 0;
      const page = await window.okbot.getMessagesPage(chatOwnerId, {
        limit: MESSAGE_PAGE_SIZE,
        beforeMessageId: olderBeforeMessageId,
      });
      if (!page.messages.length) {
        setHasMoreOlder(false);
        setOlderBeforeMessageId(null);
        return;
      }
      const olderCount = page.messages.length;
      setMessages((prev) => {
        const seen = new Set(prev.map((m: ChatMessage) => m.id));
        const older = page.messages.filter((m: ChatMessage) => !seen.has(m.id));
        return older.length ? [...older, ...prev] : prev;
      });
      setHasMoreOlder(page.hasMore);
      setOlderBeforeMessageId(page.nextBeforeMessageId);
      // Remeasure after paint so concurrent stream growth does not drift the baseline.
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          const el = messagesBoxRef.current;
          if (!el || olderCount <= 0) return;
          el.scrollTop = el.scrollHeight - prevHeight + prevTop;
        });
      });
    } catch (err) {
      toast.error(formatSystemError(err));
    } finally {
      loadingOlderRef.current = false;
      setLoadingOlder(false);
    }
  }

  async function respondTool(requestId: string, approved: boolean) {
    const botId = chatOwnerId;
    if (!botId) return;
    const card = (toolCardsByBot[botId] ?? []).find((c) => c.requestId === requestId);
    // Cold resume awaits the whole model turn. Mark the card first so a second
    // click does not toast "没有待处理的工具审批", then roll back on failure.
    setToolCardsByBot((prev) => ({
      ...prev,
      [botId]: (prev[botId] ?? []).map((c) =>
        c.requestId === requestId && c.status === 'pending'
          ? { ...c, status: approved ? 'approved' : 'denied' }
          : c,
      ),
    }));
    if (approved) {
      const phase: TurnPhase =
        card?.toolName === 'run_shell' ? 'running_shell' : 'running_tool';
      setTurnPhaseByBot((prev) => ({ ...prev, [botId]: phase }));
    } else {
      setTurnPhaseByBot((prev) => ({ ...prev, [botId]: 'thinking' }));
    }
    const rollback = () => {
      setToolCardsByBot((prev) => ({
        ...prev,
        [botId]: (prev[botId] ?? []).map((c) =>
          c.requestId === requestId ? { ...c, status: 'pending' } : c,
        ),
      }));
    };
    let result: { ok?: boolean; error?: string } | undefined;
    try {
      result = await window.okbot.toolRespond({
        requestId,
        approved,
        message: approved ? undefined : '用户拒绝了该工具调用',
      });
    } catch (err) {
      rollback();
      toast.error(formatSystemError(err));
      return;
    }
    if (!result || result.ok === false) {
      rollback();
      toast.error((result?.error || '').trim() || t(lang, 'actionFailed'));
      return;
    }
  }

  async function respondToolForever(card: { requestId: string; toolName: string }) {
    // MCP tools always ask: approve this call once, never save a rule.
    if (settings && !isMcpToolName(card.toolName)) {
      try {
        const key = card.toolName.trim().toLowerCase();
        const prevRules = settings.autoApprovalRules ?? [];
        const now = new Date().toISOString();
        let rewrittenAsk = false;
        const nextRules = [];
        let hasAllow = false;
        for (const r of prevRules) {
          if (r.description.trim().toLowerCase() !== key) {
            nextRules.push(r);
            continue;
          }
          if (r.action === 'allow') {
            hasAllow = true;
            nextRules.push(r);
          } else if (r.action === 'ask') {
            // Ask rules win over allow in main-process matching — rewrite to allow.
            rewrittenAsk = true;
            hasAllow = true;
            nextRules.push({ ...r, action: 'allow' as const, updatedAt: now });
          } else {
            nextRules.push(r);
          }
        }
        if (!hasAllow) {
          nextRules.push({
            id: createId('aar'),
            description: card.toolName,
            action: 'allow' as const,
            createdAt: now,
            updatedAt: now,
          });
        }
        const disk = await window.okbot.getSettings();
        const saved = await window.okbot.saveSettings(
          mergeSettingsPatch(disk, {
            autoApprovalEnabled: true,
            autoApprovalRules: nextRules,
          }),
        );
        setSettings(saved);
        if (rewrittenAsk) {
          toast.success(t(lang, 'autoAllowRewroteAsk'));
        }
      } catch (err) {
        const raw = err instanceof Error ? err.message : String(err);
        if (raw.includes('admin_required') || raw === 'forbidden') {
          toast.error(t(lang, 'autoAllowNotOnGateway'));
        } else {
          toast.error(formatSystemError(err));
        }
      }
    }
    await respondTool(card.requestId, true);
  }

async function handleSend(retry?: {
    localId: string;
    text: string;
    quoteMessageId?: string;
    quotePreview?: string;
    attachments?: ChatMessage['attachments'];
  }, direct?: string) {
    if (!chatOwnerId) return;
    if (!selectedBot && !selectedSquad) return;
    const ownerId = chatOwnerId;
    const kind = selectedSquad ? 'squad' : 'bot';
    const isRetry = !!retry;
    /** Quick-choice pick: send this text as-is; keep the composer draft untouched. */
    const isDirect = !isRetry && typeof direct === 'string';
    const rawBody = isRetry
      ? retry!.text.trim()
      : isDirect
        ? direct!.trim()
        : (draftRef.current || draft).trim();
    const pendingAtts = isRetry || isDirect ? [] : attachmentsRef.current;
    const structuredAtts: ChatMessage['attachments'] = isRetry
      ? retry!.attachments
      : pendingAtts.length
        ? pendingAtts.map(({ kind, path, name, size, mediaPath }) => ({ kind, path, name, ...(size != null ? { size } : {}), ...(mediaPath ? { mediaPath } : {}) }))
        : undefined;
    const text = isRetry
      ? rawBody
      : formatMessageWithAttachments(rawBody, structuredAtts ?? []);
    if (!text) return;
    const quote = isRetry
      ? retry!.quoteMessageId
        ? { messageId: retry!.quoteMessageId, preview: retry!.quotePreview || '' }
        : null
      : isDirect
        ? null
        : quoteDraftRef.current ?? quoteDraft;
    const quoteMessageId = (quote?.messageId || '').trim();
    const quotePreview = (quote?.preview || '').trim();
    if (!isRetry && !isDirect && (listeningRef.current || mediaRecorderRef.current)) {
      void stopVoiceRecording(false);
    }
    if (!isRetry && !isDirect) {
      updateDraft('');
      updateQuoteDraft(null);
      clearAttachments();
    }
    setError('');
    // Opening / chatting counts as interaction for sidebar avatar idle→静止.
    touchSessionInteraction(ownerId);
    // Always jump to bottom on send and re-enable stick-to-bottom.
    stickToBottomRef.current = true;
    setShowJumpToBottom(false);
    belowFoldAnchorIdRef.current = null;
    setUnreadBelowFoldCount(0);
    requestAnimationFrame(() => pinMessagesToBottom());
    setToolCardsByBot((prev) => ({ ...prev, [ownerId]: [] }));
    sendsInFlightRef.current[ownerId] = (sendsInFlightRef.current[ownerId] || 0) + 1;
    setBusyByBot((prev) => ({ ...prev, [ownerId]: true }));
    setTurnPhaseByBot((prev) => ({ ...prev, [ownerId]: 'thinking' }));
    requestAnimationFrame(() => composerRef.current?.focus({ preventScroll: true }));
    const localId = isRetry ? retry!.localId : `local_${Date.now()}`;
    pendingOptimisticRef.current = pendingOptimisticRef.current.filter((p) => p.localId !== localId);
    pendingOptimisticRef.current.push({ ownerId, localId });
    if (pendingOptimisticRef.current.length > 64) {
      pendingOptimisticRef.current.splice(0, pendingOptimisticRef.current.length - 64);
    }
    if (isRetry) {
      setMessages((prev) =>
        prev.map((m) => (m.id === localId ? { ...m, sendStatus: 'pending' as const } : m)),
      );
    } else {
      const tempUser: ChatMessage = {
        id: localId,
        role: 'user',
        content: text,
        createdAt: new Date().toISOString(),
        sendStatus: 'pending',
        ...(quoteMessageId && quotePreview ? { quoteMessageId, quotePreview } : {}),
        ...(structuredAtts?.length ? { attachments: structuredAtts } : {}),
      };
      setMessages((m) => [...m, tempUser]);
      if (kind === 'bot') {
        setBots((prev) => {
          const idx = prev.findIndex((b) => b.id === ownerId);
          if (idx <= 0) return prev;
          const next = [...prev];
          const [bot] = next.splice(idx, 1);
          next.unshift({ ...bot, updatedAt: new Date().toISOString() });
          return next;
        });
      } else {
        setSquads((prev) => {
          const idx = prev.findIndex((s) => s.id === ownerId);
          if (idx <= 0) return prev;
          const next = [...prev];
          const [squad] = next.splice(idx, 1);
          next.unshift({ ...squad, updatedAt: new Date().toISOString() });
          return next;
        });
      }
    }
    try {
      const sendOpts = {
        ...(quoteMessageId ? { quoteMessageId } : {}),
        ...(structuredAtts?.length ? { attachments: structuredAtts } : {}),
        clientTurnId: localId,
      };
      setParallelTasksByOwner((prev) => ({
        ...prev,
        [ownerId]: upsertParallelTask(prev[ownerId] ?? [], {
          id: localId,
          clientTurnId: localId,
          userMessageId: localId,
          label: text,
          status: 'running',
          startedAt: Date.now(),
        }),
      }));
      if (kind === 'squad') await window.okbot.chatStartSquad(ownerId, text, sendOpts);
      else await window.okbot.chatStart(ownerId, text, sendOpts);
      // Mark optimistic bubble sent (user_message event may replace local_ id shortly).
      if (selectionRef.current?.kind === kind && selectionRef.current.id === ownerId) {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === localId && m.sendStatus ? { ...m, sendStatus: 'sent' as const } : m,
          ),
        );
      }
      // Do not replace the live transcript after send: getMessagesPage can reintroduce
      // SDK session think-aloud rows that were cleared mid-turn, causing a flicker
      // (formal-only → 1+2+3). Stream events already hold the stable bubble(s).
      setBots(await window.okbot.listBots());
      setSquads(await window.okbot.listSquads());
    } catch (err) {
      // Stop abort of an in-flight chatStart must not toast or mark failed.
      if (isAbortLikeError(err)) {
        if (selectionRef.current?.kind === kind && selectionRef.current.id === ownerId) {
          setMessages((prev) =>
            prev.map((m) =>
              m.id === localId && m.sendStatus ? { ...m, sendStatus: 'sent' as const } : m,
            ),
          );
        }
      } else {
        toast.error(formatSystemError(err));
        // Keep the local bubble with a retry affordance — do not wipe it via getMessagesPage.
        if (selectionRef.current?.kind === kind && selectionRef.current.id === ownerId) {
          const failedAt = new Date().toISOString();
          setMessages((prev) =>
            applyOptimisticSendFailure(
              prev,
              {
                localId,
                text,
                createdAt: failedAt,
                ...(quoteMessageId && quotePreview ? { quoteMessageId, quotePreview } : {}),
                ...(structuredAtts?.length ? { attachments: structuredAtts } : {}),
              },
              reconciledLocalIdsRef.current,
            ),
          );
        }
        try {
          setBots(await window.okbot.listBots());
          setSquads(await window.okbot.listSquads());
        } catch {
          /* ignore */
        }
      }
    } finally {
      sendsInFlightRef.current[ownerId] = Math.max(
        0,
        (sendsInFlightRef.current[ownerId] || 1) - 1,
      );
      if ((sendsInFlightRef.current[ownerId] || 0) === 0) {
        setBusyByBot((prev) => ({ ...prev, [ownerId]: false }));
        setTurnPhaseByBot((prev) => {
          if (!(ownerId in prev)) return prev;
          const next = { ...prev };
          delete next[ownerId];
          return next;
        });
      }
      requestAnimationFrame(() => composerRef.current?.focus({ preventScroll: true }));
    }
  }

  function handleRetrySend(message: ChatMessage) {
    if (message.role !== 'user' || message.sendStatus !== 'failed') return;
    const text = (message.content || '').trim();
    if (!text) return;
    void handleSend({
      localId: message.id,
      text,
      quoteMessageId: message.quoteMessageId,
      quotePreview: message.quotePreview,
      attachments: message.attachments,
    });
  }

  function handleStop() {
    if (!chatOwnerId || !busy) return;
    const ownerId = chatOwnerId;
    // Drop in-flight send counts so an aborted steer restart cannot keep the beam on.
    sendsInFlightRef.current[ownerId] = 0;
    setParallelTasksByOwner((prev) => {
      if (!(ownerId in prev)) return prev;
      const next = { ...prev };
      delete next[ownerId];
      return next;
    });
    void (async () => {
      let result: unknown;
      try {
        result = await window.okbot.chatAbort(ownerId);
      } catch (err) {
        toast.error(formatSystemError(err));
        return;
      }
      const failed =
        result === false ||
        (result != null &&
          typeof result === 'object' &&
          (result as { ok?: boolean }).ok === false);
      if (failed) {
        const error =
          result != null &&
          typeof result === 'object' &&
          typeof (result as { error?: unknown }).error === 'string'
            ? (result as { error: string }).error
            : '';
        toast.error(error.trim() || t(lang, 'actionFailed'));
        return;
      }
      setBusyByBot((prev) => ({ ...prev, [ownerId]: false }));
      setTurnPhaseByBot((prev) => {
        if (!(ownerId in prev)) return prev;
        const next = { ...prev };
        delete next[ownerId];
        return next;
      });
      setStatusPlaceholderByBot((prev) => {
        if (!(ownerId in prev)) return prev;
        const next = { ...prev };
        delete next[ownerId];
        return next;
      });
      requestAnimationFrame(() => composerRef.current?.focus({ preventScroll: true }));
    })();
  }

  function handleQuoteMessage(message: ChatMessage) {
    const raw = message.content || '';
    const forQuote =
      message.role === 'assistant'
        ? stripThinkContent(raw)
        : resolveMessageAttachments(message).body;
    const preview = clipQuotePreview(forQuote);
    if (!message.id || !preview) return;
    updateQuoteDraft({ messageId: message.id, preview });
    requestAnimationFrame(() => composerRef.current?.focus({ preventScroll: true }));
  }

  async function handleCopyMessage(message: ChatMessage): Promise<boolean> {
    const raw = message.content || '';
    const text = (
      message.role === 'assistant'
        ? stripThinkContent(raw)
        : resolveMessageAttachments(message).body
    ).trim();
    if (!text) return false;
    try {
      await copyTextToClipboard(text);
      return true;
    } catch (err) {
      toast.error(formatSystemError(err));
      return false;
    }
  }

  async function jumpToQuotedMessage(messageId: string) {
    const id = (messageId || '').trim();
    const owner = chatOwnerId;
    if (!id || !owner) return;
    if (messages.some((m) => m.id === id)) {
      setHighlightMessageId(id);
      return;
    }
    const gen = ++historyLoadGenRef.current;
    try {
      const page = await window.okbot.getMessagesPage(owner, {
        limit: MESSAGE_PAGE_SIZE,
      });
      if (gen !== historyLoadGenRef.current) return;
      if (selectionRef.current?.id !== owner) return;
      let msgs = page.messages || [];
      let hasMore = page.hasMore === true;
      let beforeId = page.nextBeforeMessageId ?? null;
      const maxJumpPages = 30;
      let jumpPages = 0;
      let foundTarget = msgs.some((m: ChatMessage) => m.id === id);
      while (!foundTarget && hasMore && beforeId && jumpPages < maxJumpPages) {
        jumpPages += 1;
        const older = await window.okbot.getMessagesPage(owner, {
          limit: MESSAGE_PAGE_SIZE,
          beforeMessageId: beforeId,
        });
        if (gen !== historyLoadGenRef.current) return;
        if (selectionRef.current?.id !== owner) return;
        msgs = [...(older.messages || []), ...msgs];
        hasMore = older.hasMore === true;
        beforeId = older.nextBeforeMessageId ?? null;
        foundTarget = msgs.some((m: ChatMessage) => m.id === id);
      }
      setMessages(msgs);
      setHasMoreOlder(hasMore);
      setOlderBeforeMessageId(beforeId);
      if (foundTarget) {
        setHighlightMessageId(id);
      } else {
        toast.info(t(lang, 'jumpMessageTooOld'), { duration: 8000 });
      }
    } catch (err) {
      if (gen !== historyLoadGenRef.current) return;
      if (selectionRef.current?.id !== owner) return;
      toast.error(formatSystemError(err));
    }
  }

  function jumpToParallelTask(task: ParallelTask) {
    const target = (task.userMessageId || task.assistantMessageId || '').trim();
    if (!target) return;
    void jumpToQuotedMessage(target);
  }

  function releaseMicStream() {
    mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
    mediaStreamRef.current = null;
    setMicStream(null);
  }

  function micPermissionHint() {
    const p = electronAppPathRef.current;
    return t(lang, 'micPermissionHint', { path: p ? ` ${p}` : '' });
  }

  async function openMicStream(): Promise<MediaStream | null> {
    if (typeof window.okbot.ensureMicrophoneAccess === 'function') {
      try {
        const access = await window.okbot.ensureMicrophoneAccess();
        if (access.electronAppPath) electronAppPathRef.current = access.electronAppPath;
      } catch {
        /* continue */
      }
    }

    const result = await openMicStreamHelper(settings?.microphoneId);
    if (result.ok) return result.stream;
    if (result.kind === 'unavailable') {
      setError(t(lang, 'micUnavailable'));
      return null;
    }
    if (result.kind === 'no-device') {
      setError(t(lang, 'micNoDevice'));
      return null;
    }
    if (result.kind === 'permission') {
      setError(micPermissionHint());
      void window.okbot.openMicrophoneSettings?.();
      return null;
    }
    setError(result.message || t(lang, 'micOpenFailed'));
    return null;
  }

  async function stopVoiceRecording(transcribe: boolean) {
    const startedOwnerId = voiceDraftOwnerRef.current;
    const recorder = mediaRecorderRef.current;
    if (!recorder) {
      listeningRef.current = false;
      setListening(false);
      setVoiceStatusLabel('');
      releaseMicStream();
      voiceDraftOwnerRef.current = null;
      return;
    }

    const chunks = mediaChunksRef.current;
    const mime = recorder.mimeType || 'audio/webm';
    const finished = new Promise<Blob>((resolve) => {
      const finish = () => {
        const blob = new Blob(chunks, { type: mime });
        mediaChunksRef.current = [];
        resolve(blob);
      };
      if (recorder.state === 'inactive') {
        finish();
        return;
      }
      recorder.addEventListener('stop', finish, { once: true });
      try {
        recorder.stop();
      } catch {
        finish();
      }
    });

    mediaRecorderRef.current = null;
    listeningRef.current = false;
    setListening(false);
    releaseMicStream();

    const blob = await Promise.race([
      finished,
      new Promise<Blob>((resolve) => {
        window.setTimeout(() => resolve(new Blob(chunks, { type: mime })), 1200);
      }),
    ]);

    if (!transcribe) {
      setVoiceStatusLabel('');
      voiceDraftOwnerRef.current = null;
      return;
    }
    if (blob.size < 64) {
      setVoiceStatusLabel('');
      setError(t(lang, 'speechTooShort'));
      voiceDraftOwnerRef.current = null;
      return;
    }

    voiceBusyRef.current = true;
    setError('');
    setVoiceStatusLabel(t(lang, 'speechModelLoading'));
    // Keep composer locked while recognizing (reuse listening UI chrome).
    setListening(true);
    try {
      setVoiceStatusLabel(t(lang, 'speechRecognizing'));
      const audio = await blobToWhisperAudio(blob);
      const text = await transcribeWithLocalWhisper(audio, lang, (prog) => {
        if (prog.status === 'progress' || prog.status === 'download') {
          setVoiceStatusLabel(t(lang, 'speechModelLoading'));
        }
      });
      if (!text) {
        setError(t(lang, 'speechEmpty'));
      } else {
        const result = appendVoiceTranscript({
          transcript: text,
          startedOwnerId,
          currentOwnerId: draftOwnerRef.current,
          currentDraft: draftRef.current || '',
          draftsByOwner: draftsByOwnerRef.current,
        });
        if (result.currentDraft !== null) {
          updateDraft(result.currentDraft);
        } else if (result.applied) {
          // User already switched sessions: keep the transcript on the
          // original session's stored draft, not the visible composer.
          draftsByOwnerRef.current = result.draftsByOwner;
          setDraftPreviewsByOwner({ ...result.draftsByOwner });
        }
      }
      requestAnimationFrame(() => composerRef.current?.focus({ preventScroll: true }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(t(lang, 'speechRecognizeFailed', { error: msg }));
    } finally {
      voiceDraftOwnerRef.current = null;
      voiceBusyRef.current = false;
      setListening(false);
      setVoiceStatusLabel('');
    }
  }

  async function startVoiceRecording() {
    if (listeningRef.current || mediaRecorderRef.current || voiceBusyRef.current) return;
    if (typeof MediaRecorder === 'undefined') {
      setError(t(lang, 'speechUnsupported'));
      return;
    }

    const stream = await openMicStream();
    if (!stream) return;

    mediaStreamRef.current = stream;
    setMicStream(stream);
    mediaChunksRef.current = [];
    const mime = pickRecorderMimeType();
    let recorder: MediaRecorder;
    try {
      recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
    } catch (err) {
      releaseMicStream();
      setError(err instanceof Error ? err.message : t(lang, 'speechUnsupported'));
      return;
    }

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) mediaChunksRef.current.push(ev.data);
    };
    mediaRecorderRef.current = recorder;
    listeningRef.current = true;
    voiceDraftOwnerRef.current = draftOwnerRef.current;
    setListening(true);
    setVoiceStatusLabel(t(lang, 'listeningRecord'));
    setError('');
    try {
      recorder.start(250);
    } catch (err) {
      mediaRecorderRef.current = null;
      listeningRef.current = false;
      voiceDraftOwnerRef.current = null;
      setListening(false);
      setVoiceStatusLabel('');
      releaseMicStream();
      setError(err instanceof Error ? err.message : t(lang, 'speechUnsupported'));
    }
  }

  async function toggleVoice() {
    if (listeningRef.current || mediaRecorderRef.current) {
      await stopVoiceRecording(true);
      return;
    }
    if (voiceBusyRef.current || startingVoiceRef.current) return;
    startingVoiceRef.current = true;
    try {
      await startVoiceRecording();
    } finally {
      startingVoiceRef.current = false;
    }
  }



  function updateDockMagnify(clientY: number) {
    const list = sessionListRef.current;
    if (!list) return;
    // Pins sit outside the scrollport; measure the whole session-pane.
    const root = list.closest('.session-pane') ?? list;
    // Setting default ON: only skip magnify when explicitly disabled in General settings.
    if (settings?.sidebarDockMagnify === false) {
      lastDockYRef.current = null;
      setDockScales((prev) => (Object.keys(prev).length ? {} : prev));
      return;
    }
    lastDockYRef.current = clientY;
    const next: Record<string, number> = {};
    // Measure the unscaled row hit-target (scale lives on the avatar only).
    root.querySelectorAll<HTMLElement>('[data-session-id]').forEach((node) => {
      const id = node.dataset.sessionId;
      if (!id) return;
      const rect = node.getBoundingClientRect();
      const mid = rect.top + rect.height / 2;
      const dist = Math.abs(clientY - mid);
      const range = 64;
      const u = Math.max(0, 1 - dist / range);
      const eased = u * u * (3 - 2 * u);
      next[id] = 1 + 0.18 * eased; // subtle Dock bump (~1.18 max)
    });
    setDockScales(next);
  }

  function buildDockTip(node: HTMLElement, target: DockTipTarget) {
    // Re-measure at show time (scroll / dock scale may have moved the wrap).
    const rect = node.getBoundingClientRect();
    const top = rect.top + rect.height / 2;
    const left = rect.right + 10;
    if (target.kind === 'bot') {
      const bot = target.bot;
      return {
        kind: 'bot' as const,
        id: bot.id,
        name: bot.name,
        emoji: bot.emoji,
        color: bot.color,
        avatarKind: bot.avatarKind,
        botAvatarType: bot.botAvatarType,
        preview: stripThinkContent((bot.lastReplyPreview || '').trim()),
        top,
        left,
      };
    }
    const squad = target.squad;
    return {
      kind: 'squad' as const,
      id: squad.id,
      name: squad.name,
      members: target.members,
      preview: (stripThinkContent(squad.lastReplyPreview || '').trim() || squad.description || t(lang, 'squadDesc')).trim(),
      top,
      left,
    };
  }

  function placeDockTipFor(node: HTMLElement, target: DockTipTarget) {
    // Touch / phone: mouseenter fires on tap and mouseleave often never follows
    // (sticky hover), so the session card would stay open after switching.
    if (phoneLayout || prefersCoarsePointer()) {
      hideDockTip();
      return;
    }
    const showNow = () => {
      dockTipTimerRef.current = null;
      dockTipVisibleRef.current = true;
      dockTipScanUntilRef.current = 0;
      setDockTip(buildDockTip(node, target));
    };
    // Already open, or hopping to a neighbor right after leave-hide — no re-delay.
    if (dockTipVisibleRef.current || Date.now() < dockTipScanUntilRef.current) {
      clearDockTipTimer();
      showNow();
      return;
    }
    // First show: short dwell so quick passes don't flash.
    clearDockTipTimer();
    dockTipTimerRef.current = setTimeout(showNow, DOCK_TIP_SHOW_DELAY_MS);
  }

  function openCreateMenu(e: React.MouseEvent) {
    e.stopPropagation();
    // Always clear session context menu — + click stops propagation so the
    // window click dismiss never ran; capture pointerdown also clears it, but
    // keep this explicit when toggling create.
    setMenu(null);
    // Read the button rect now — e.currentTarget is cleared after the handler,
    // and nesting setState inside another updater is unsafe under StrictMode.
    if (createMenu) {
      setCreateMenu(false);
      setCreateMenuPos(null);
      return;
    }
    const el = e.currentTarget as HTMLElement | null;
    const rect = el?.getBoundingClientRect();
    setCreateMenu(true);
    if (narrow && rect) {
      // Top of create submenu aligns with top of the + control (not mid-point),
      // so the menu stays out of the session dock-tip hover zone above.
      setCreateMenuPos({
        top: rect.top,
        left: rect.right + 10,
      });
    } else {
      setCreateMenuPos(null);
    }
  }


  const onReactMessage = useCallback(
    (message: ChatMessage, emoji: string) => {
      const ownerId = (selectedSquad?.id || selectedBot?.id || '').trim();
      if (!ownerId || !message.id) return;
      const api = window.okbot?.setMessageReaction;
      if (typeof api !== 'function') return;
      void api({
        ...(selectedSquad?.id ? { squadId: selectedSquad.id } : { botId: selectedBot!.id }),
        messageId: message.id,
        emoji,
      }).then((res) => {
        if (res && res.ok === false && res.error) {
          console.error('[okbot] setMessageReaction', res.error);
        }
        // Optimistic: message_updated will reconcile; if attach/local already patched via result:
        if (res?.ok && res.message) {
          setMessages((prev) => {
            const byId = prev.findIndex((m) => m.id === res.message!.id);
            if (byId < 0) return prev;
            const next = [...prev];
            next[byId] = res.message!;
            return next;
          });
        }
      });
    },
    [selectedBot, selectedSquad],
  );

  // Stable identities for memo(SessionSidebar) / memo(ChatTranscript).
  const onOpenSearch = useCallback(() => setSearchOpen(true), []);
  const onToggleImmersiveChat = useCallback(() => setImmersiveChat((v) => !v), []);
  const onStartCreateBot = useCallback(() => {
    startCreateBot();
  }, []);
  const onCommitRename = useCallback(() => {
    void commitInlineRename();
  }, [renameTarget, renameValue, bots, squads]);
  const openSettingsFresh = useCallback(async (focus?: { tab: SettingsTab; sectionId: string } | null) => {
    if (focus === undefined) setSettingsFocus(null);
    else setSettingsFocus(focus);
    try {
      const latest = await window.okbot.getSettings();
      if (latest) setSettings(latest);
    } catch {
      /* keep cached settings; modal also refetches on mount */
    }
    setSettingsOpen(true);
  }, []);
  openSettingsFreshRef.current = openSettingsFresh;
  const onOpenSettings = useCallback(() => {
    void openSettingsFresh(null);
  }, [openSettingsFresh]);
  const onDockScroll = useCallback(() => {
    const y = lastDockYRef.current;
    if (y != null) updateDockMagnify(y);
    setDockTip((prev) => {
      if (!prev) return prev;
      const root = sessionListRef.current;
      if (!root) return prev;
      const node = root.querySelector<HTMLElement>(
        `[data-session-id="${prev.kind}:${prev.id}"]`,
      );
      if (!node) return null;
      const rect = node.getBoundingClientRect();
      const top = rect.top + rect.height / 2;
      const left = rect.right + 10;
      if (Math.abs(prev.top - top) < 0.5 && Math.abs(prev.left - left) < 0.5) {
        return prev;
      }
      return { ...prev, top, left };
    });
  }, []);
  const onDockMouseLeave = useCallback(() => {
    lastDockYRef.current = null;
    setDockScales({});
    scheduleHideDockTip();
  }, []);
  const onOpenPromptContext = useCallback((id: string) => {
    void openPromptContext(id);
  }, []);
  const onQuoteMessage = useCallback((message: ChatMessage) => {
    handleQuoteMessage(message);
  }, []);
  const onCopyMessage = useCallback((message: ChatMessage) => {
    return handleCopyMessage(message);
  }, [lang]);
  const onViewTurnTrace = useCallback((message: ChatMessage) => {
    setTurnTraceView({ messageId: message.id, trace: message.trace });
  }, []);
  const onJumpToQuotedMessage = useCallback((id: string) => {
    void jumpToQuotedMessage(id);
  }, [chatOwnerId, messages]);
  const onJumpToBottom = useCallback(() => {
    stickToBottomRef.current = true;
    setShowJumpToBottom(false);
    belowFoldAnchorIdRef.current = null;
    setUnreadBelowFoldCount(0);
    pinMessagesToBottom();
  }, [pinMessagesToBottom]);
  const onRetrySend = useCallback((message: ChatMessage) => {
    handleRetrySend(message);
  }, [chatOwnerId, selectedBot, selectedSquad, draft, quoteDraft, lang]);
  const onQuickChoice = useCallback((text: string) => {
    void handleSend(undefined, text);
  }, [chatOwnerId, selectedBot, selectedSquad, draft, quoteDraft, lang]);
  const onApproveTool = useCallback((requestId: string) => {
    void respondTool(requestId, true);
  }, [chatOwnerId, toolCardsByBot, settings]);
  const onDenyTool = useCallback((requestId: string) => {
    void respondTool(requestId, false);
  }, [chatOwnerId, toolCardsByBot]);
  const onApproveToolForever = useCallback(
    (card: ToolCard) => {
      void respondToolForever(card);
    },
    [chatOwnerId, settings],
  );
  const onSend = useCallback(() => {
    void handleSend();
  }, [
    chatOwnerId,
    draft,
    quoteDraft,
    selectedBot,
    selectedSquad,
    settings,
  ]);
  const onToggleVoice = useCallback(() => {
    void toggleVoice();
  }, [listening, settings, busy]);
  const onClearQuote = useCallback(() => updateQuoteDraft(null), []);

  const composerPlaceholder = selectedSquad
    ? t(lang, 'squadComposerPlaceholder', { name: selectedSquad.name })
    : selectedBot
      ? t(lang, 'composerPlaceholder', { name: selectedBot.name })
      : '';

  const composerSlot = useMemo(
    () => (
      <ChatComposer
        lang={lang}
        listening={listening}
        busy={busy}
        draft={draft}
        quote={quoteDraft}
        attachments={attachments}
        micStream={micStream}
        voiceStatusLabel={voiceStatusLabel}
        placeholder={composerPlaceholder}
        composerRef={composerRef}
        seekEndToken={composerSeekEndToken}
        ownerId={chatOwnerId}
        onDraftChange={updateDraft}
        onClearQuote={onClearQuote}
        onRemoveAttachment={onRemoveAttachment}
        onPickAttach={onPickAttach}
        onPasteFiles={onPasteFiles}
        onSend={onSend}
        onStop={handleStop}
        onToggleVoice={onToggleVoice}
        mentionCatalog={mentionCatalog}
      />
    ),
    [
      lang,
      listening,
      busy,
      draft,
      quoteDraft,
      attachments,
      micStream,
      voiceStatusLabel,
      composerPlaceholder,
      composerSeekEndToken,
      chatOwnerId,
      updateDraft,
      onClearQuote,
      onRemoveAttachment,
      onPickAttach,
      onPasteFiles,
      onSend,
      handleStop,
      onToggleVoice,
      mentionCatalog,
    ],
  );


  const sidebarUpdateControl = useMemo(() => {
    const phase = updaterStatus?.phase;
    if (
      !updaterStatus ||
      (phase !== 'available' && phase !== 'downloading' && phase !== 'downloaded')
    ) {
      return null;
    }
    const autoUpdateOn = settings?.autoUpdate !== false;
    const showBadge = !autoUpdateOn && phase === 'available';
    const isDownloading = phase === 'downloading';
    const isReady = phase === 'downloaded';
    const title = isReady
      ? t(lang, 'updateDownloaded')
      : isDownloading
        ? t(lang, 'updateDownloading', {
            progress: String(updaterStatus.progress ?? 0),
          })
        : showBadge
          ? t(lang, 'newVersionFound')
          : t(lang, 'updateAvailable', {
              version: updaterStatus.availableVersion ?? '',
            });
    const aria = isReady
      ? t(lang, 'installUpdate')
      : isDownloading
        ? t(lang, 'downloadingUpdate')
        : showBadge
          ? t(lang, 'newVersionFound')
          : t(lang, 'downloadUpdate');
    return {
      phase,
      title,
      aria,
      showBadge,
      disabled: isDownloading && autoUpdateOn,
      onClick: () => {
        if (isReady) {
          void window.okbot.updaterInstall();
          return;
        }
        if (isDownloading) return;
        void openSettingsFresh({ tab: 'updates', sectionId: 'autoUpdate' });
      },
    };
  }, [updaterStatus, settings?.autoUpdate, lang]);

  const showQuickStart =
    !galleryOpen && !selection && !!settings && bots.length === 0 && squads.length === 0;

  return (
    <div
      ref={appRef}
      className={`app ${(!phoneLayout && narrow) ? 'narrow' : ''}${resizing && !snapAnimating ? ' is-resizing' : ''}${immersiveChat ? ' immersive' : ''}${phoneLayout ? ' phone-layout' : ''}${phoneLayout && phoneNavOpen && !immersiveChat ? ' phone-nav-open' : ''}`}
      style={{
        // While splitter-dragging, prefer the live ref so incidental re-renders
        // (stream deltas) do not snap --sidebar-w back to a stale React state.
        // Immersive eases this to 0 (and back) via the existing --sidebar-w
        // transition; persisted sidebarWidth / rail state is left untouched.
        ['--sidebar-w' as string]: `${immersiveChat ? 0 : (resizing ? sidebarWidthRef.current : sidebarWidth)}px`,
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {phoneLayout ? (
        <>
          {/* Keep mounted so immersive hide/show and sheet open/close can
              animate. CSS retracts the half-disk in immersive; inert so it
              cannot return as a hit target at minimum window width. */}
          <button
            type="button"
            className="phone-nav-toggle"
            aria-label={t(lang, 'sidebarFabOpen')}
            aria-expanded={phoneNavOpen && !immersiveChat}
            aria-hidden={phoneNavOpen || immersiveChat}
            tabIndex={phoneNavOpen || immersiveChat ? -1 : 0}
            inert={immersiveChat || undefined}
            onClick={() => { if (!immersiveChat) setPhoneNavOpen(true); }}
          >
            <ChevronRightIcon />
          </button>
          <button
            type="button"
            className={`phone-nav-backdrop${phoneNavOpen && !immersiveChat ? ' is-open' : ''}`}
            aria-label={t(lang, 'sidebarFabClose')}
            aria-hidden={!phoneNavOpen || immersiveChat}
            tabIndex={phoneNavOpen && !immersiveChat ? 0 : -1}
            inert={immersiveChat || undefined}
            onClick={() => setPhoneNavOpen(false)}
          />
        </>
      ) : null}
      <SessionSidebar
        sidebarRef={sidebarRef}
        inert={immersiveChat || undefined}
        lang={lang}
        narrow={phoneLayout ? false : narrow}
        avatarCompact={phoneLayout ? false : sidebarWidth <= SIDEBAR_NARROW_AT}
        createMenu={createMenu}
        createMenuPos={createMenuPos}
        sessions={sessions}
        selection={selection}
        draftPreviewsByOwner={draftPreviewsByOwner}
        bots={bots}
        renameTarget={renameTarget}
        renameValue={renameValue}
        dockScales={dockScales}
        sessionListRef={sessionListRef}
        createMenuRef={createMenuRef}
        newBtnRef={newBtnRef}
        newBtnFooterRef={newBtnFooterRef}
        botIsWorking={botIsWorking}
        sessionHasUnread={sessionHasUnread}
        sessionInteractedAt={sessionInteractedAt}
        avatarMotionNow={avatarMotionNow}
        onOpenSearch={onOpenSearch}
        onOpenCreateMenu={openCreateMenu}
        onStartCreateBot={onStartCreateBot}
        onOpenSquadWizard={openSquadWizard}
        onImportAssistant={() => {
          void importAssistantPackage();
        }}
        onOpenAssistantGallery={openAssistantGallery}
        onSelect={(sel) => {
          setGalleryOpen(false);
          selectSession(sel);
          hideDockTip();
          if (phoneLayout) setPhoneNavOpen(false);
        }}
        onOpenSessionMenu={setMenu}
        onRenameValueChange={setRenameValue}
        onCommitRename={onCommitRename}
        onCancelRename={cancelInlineRename}
        onOpenSettings={onOpenSettings}
        onOpenAbout={() => setAboutOpen(true)}
        onDockMouseMove={updateDockMagnify}
        onDockScroll={onDockScroll}
        onDockMouseLeave={onDockMouseLeave}
        onPlaceDockTip={placeDockTipFor}
        onScheduleHideDockTip={scheduleHideDockTip}
        onHideDockTip={hideDockTip}
        defaultAssistantId={settings?.defaultAssistantId ?? ''}
        pinnedOwnerIds={settings?.pinnedOwnerIds ?? []}
        hiddenOwnerIds={settings?.hiddenOwnerIds ?? []}
        ownerGroups={settings?.ownerGroups ?? []}
        ownerGroupOrder={settings?.ownerGroupOrder ?? []}
        ownerGroupMembership={settings?.ownerGroupMembership ?? {}}
        onOpenOwnerGroupMenu={setMenu}
        onMoveOwnerToGroup={(ownerId, groupId) => {
          void moveOwnerToGroup(ownerId, groupId);
        }}
        onReorderOwnerGroup={(fromId, toId) => {
          void reorderOwnerGroupBefore(fromId, toId);
        }}
        updateControl={sidebarUpdateControl}
        shortcutHintByOwnerId={shortcutHintByOwnerId}
      />

      <div
        className={`sidebar-resize ${resizing ? 'active' : ''}`}
        inert={immersiveChat || undefined}
        aria-hidden={immersiveChat || undefined}
        onMouseDown={(e) => {
          if (immersiveChat) return;
          e.preventDefault();
          // Sync to rendered width so a mid-transition drag starts from the visual position.
          const renderedW = readSidebarRenderedWidth();
          // Interrupting a collapse ease: drop deferred-rail timer and sync chrome
          // to the live width band so drag state matches what is on screen.
          clearRailLayoutTimer();
          if (Math.abs(renderedW - sidebarWidthRef.current) > 0.5) {
            sidebarWidthRef.current = renderedW;
            writeSidebarWidthCss(renderedW, true);
            setSidebarWidth(renderedW);
          } else {
            writeSidebarWidthCss(renderedW, true);
          }
          const fromNarrow = renderedW <= SIDEBAR_NARROW_AT;
          dragRef.current = {
            startX: e.clientX,
            startW: renderedW,
            fromNarrow,
            pinnedCollapsed: fromNarrow,
          };
          setResizing(true);
        }}
        title={t(lang, 'resizeSidebar')}
      />

      <main className="main">
        <div className="main-topdrag" />
        {galleryOpen ? (
          <AssistantMarketplacePage
            lang={lang}
            modelReady={(settings?.model?.providers ?? []).some((p) => p.models.length > 0)}
            existingNames={bots.map((b) => b.name)}
            settings={settings}
            initialTab={galleryTab}
            onClose={() => setGalleryOpen(false)}
            onInstalled={(bot) => void onGalleryAssistantInstalled(bot)}
            onSettingsPatch={async (next) => {
              const saved = await window.okbot.saveSettings(next);
              setSettings(saved);
            }}
            onOpenMcpSettings={() => {
              setGalleryOpen(false);
              void openSettingsFresh({ tab: 'extensions', sectionId: '' });
            }}
          />
        ) : !selection ? (
          <ChatWatermark />
        ) : null}
        {platform === 'win32' && !galleryOpen ? (
          <div className="window-controls-float">
            <WindowControls lang={lang} />
          </div>
        ) : null}

        {!galleryOpen && (selectedBot || selectedSquad) && (
          <div
            className={`chat-pane${fileDragOver ? ' is-file-drag' : ''}`}
            onDragEnter={onChatDragEnter}
            onDragLeave={onChatDragLeave}
            onDragOver={onChatDragOver}
            onDrop={onChatDrop}
          >
            {fileDragOver ? (
              <div className="chat-drop-overlay" aria-hidden>
                <div className="chat-drop-overlay-card">{t(lang, 'attachDropHint')}</div>
              </div>
            ) : null}
            <div className="chat-header-cluster">
              <ChatGatewaySwitcher lang={lang} />
              {selectedBot ? (
              <MemberPillEvolutionWave
                key={selectedBot.id}
                ownerId={selectedBot.id}
                nonce={evolutionWaveNonceByOwner[selectedBot.id] ?? 0}
                consumedRef={evolutionWaveConsumedRef}
              >
              <button
                type="button"
                className={`chat-member-pill${busy ? ' is-busy' : ''}`}
                title={t(lang, 'profile')}
                aria-label={t(lang, 'profile')}
                onClick={() => setProfileBot(selectedBot)}
              >
                <span className="chat-member-pill-main">
                  <span className="chat-member-pill-source">
                  <FlatAvatar
                    key={selectedBot.id}
                    className="header-avatar"
                    emoji={selectedBot.emoji}
                    color={selectedBot.color}
                    avatarKind={selectedBot.avatarKind}
                    botAvatarType={selectedBot.botAvatarType}
                    busy={botIsWorking(selectedBot.id)}
                  />
                  </span>
                  <span className="chat-member-pill-name">{selectedBot.name}</span>
                </span>
                <span
                  className="chat-member-pill-status"
                  aria-live="polite"
                  aria-hidden={!busy}
                  aria-label={busy ? turnStatusText : undefined}
                >
                  <span className="chat-member-pill-status-inner">
                    <span className="chat-member-pill-status-row">
                      <span className="chat-member-pill-status-orb-wrap" aria-hidden>
                        <ThinkingOrb
                          className="chat-member-pill-status-orb"
                          state={TURN_PHASE_ORB_STATE[turnPhase]}
                          size={20}
                          theme={resolvedOrbTheme()}
                          aria-hidden
                        />
                      </span>
                      <span className="chat-member-pill-status-text">{turnStatusText}</span>
                    </span>
                  </span>
                </span>
                <span className="chat-member-pill-arrow" aria-hidden>
                  <ChevronRightIcon />
                </span>
              </button>
              </MemberPillEvolutionWave>
            ) : selectedSquad ? (
              <MemberPillEvolutionWave
                key={selectedSquad.id}
                ownerId={selectedSquad.id}
                nonce={evolutionWaveNonceByOwner[selectedSquad.id] ?? 0}
                consumedRef={evolutionWaveConsumedRef}
              >
              <button
                type="button"
                className={`chat-member-pill${busy ? ' is-busy' : ''}`}
                title={t(lang, 'squadProfile')}
                aria-label={t(lang, 'squadProfile')}
                onClick={() => openSquadEditor(selectedSquad)}
              >
                <span className="chat-member-pill-main">
                  <span className="header-avatar">
                    <SquadAvatar
                      members={selectedSquad.members
                        .map((m) => bots.find((b) => b.id === m.botId))
                        .filter((b): b is Bot => !!b)
                        .map((b) => ({
                          emoji: b.emoji,
                          color: b.color,
                          avatarKind: b.avatarKind,
                          botAvatarType: b.botAvatarType,
                        }))}
                    />
                  </span>
                  <span className="chat-member-pill-name">{selectedSquad.name}</span>
                </span>
                <span
                  className="chat-member-pill-status"
                  aria-live="polite"
                  aria-hidden={!busy}
                  aria-label={busy ? turnStatusText : undefined}
                >
                  <span className="chat-member-pill-status-inner">
                    <span className="chat-member-pill-status-row">
                      <span className="chat-member-pill-status-orb-wrap" aria-hidden>
                        <ThinkingOrb
                          className="chat-member-pill-status-orb"
                          state={TURN_PHASE_ORB_STATE[turnPhase]}
                          size={20}
                          theme={resolvedOrbTheme()}
                          aria-hidden
                        />
                      </span>
                      <span className="chat-member-pill-status-text">{turnStatusText}</span>
                    </span>
                  </span>
                </span>
                <span className="chat-member-pill-arrow" aria-hidden>
                  <ChevronRightIcon />
                </span>
              </button>
              </MemberPillEvolutionWave>
            ) : null}
            </div>
            <ChatTranscript
              lang={lang}
              messages={messages}
              toolCards={toolCards}
              statusPlaceholder={
                chatOwnerId ? statusPlaceholderByBot[chatOwnerId] ?? null : null
              }
              bots={bots}
              mentionCatalog={mentionCatalog}
              selectedBot={selectedBot}
              selectedSquad={selectedSquad}
              busy={busy}
              loadingOlder={loadingOlder}
              messagesLoading={messagesLoading}
              hasMoreOlder={hasMoreOlder}
              highlightMessageId={highlightMessageId}
              showJumpToBottom={showJumpToBottom}
              unreadBelowFoldCount={unreadBelowFoldCount}
              error={error}
              messagesBoxRef={messagesBoxRef}
              bottomRef={bottomRef}
              onOpenPromptContext={onOpenPromptContext}
              onReactMessage={onReactMessage}
              onQuoteMessage={onQuoteMessage}
              onCopyMessage={onCopyMessage}
              usageModelRef={usageModelRef}
              onViewContextCompression={() => { if (chatOwnerId) setContextCompressionOwner(chatOwnerId); }}
              onViewTurnTrace={onViewTurnTrace}
              onJumpToQuotedMessage={onJumpToQuotedMessage}
              onJumpToBottom={onJumpToBottom}
              onRetrySend={onRetrySend}
              onQuickChoice={onQuickChoice}
              onApproveTool={onApproveTool}
              onDenyTool={onDenyTool}
              onApproveToolForever={onApproveToolForever}
              composerSlot={composerSlot}
              parallelTasks={chatOwnerId ? parallelTasksByOwner[chatOwnerId] ?? [] : []}
              openTasks={chatOwnerId ? openTasksByOwner[chatOwnerId] ?? [] : []}
              onJumpParallelTask={jumpToParallelTask}
              immersiveChat={immersiveChat}
              onToggleImmersiveChat={onToggleImmersiveChat}
              showThinking={showThinking}
              developerMode={settings?.developerMode === true}
            />
          </div>
        )}

      </main>

      {dockTip && (
        <div
          className="dock-tip"
          style={{ top: dockTip.top, left: dockTip.left }}
          role="tooltip"
        >
          <div className="dock-tip-head">
            {dockTip.kind === 'bot' ? (
              <FlatAvatar
                className="dock-tip-avatar"
                emoji={dockTip.emoji}
                color={dockTip.color}
                avatarKind={dockTip.avatarKind}
                botAvatarType={dockTip.botAvatarType}
                busy={botIsWorking(dockTip.id)}
                showDefaultMark={settings?.defaultAssistantId === dockTip.id}
                defaultMarkTitle={t(lang, 'defaultAssistant')}
              />
            ) : (
              <span className="dock-tip-avatar">
                <SquadAvatar members={dockTip.members} />
              </span>
            )}
            <span className="dock-tip-name">{dockTip.name}</span>
          </div>
          {dockTip.preview ? (
            <div className="dock-tip-preview">{dockTip.preview}</div>
          ) : null}
        </div>
      )}

      {menu && (
        <div
          ref={menuRef}
          className="menu session-context-menu"
          style={{ left: menu.x, top: menu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          {menu.kind === 'bot' ? (
            joinMenuSections(
              [
                (settings?.hiddenOwnerIds ?? []).includes(menu.bot.id) ? null : (
                  <button
                    type="button"
                    onClick={() => {
                      const ownerId = menu.bot.id;
                      const pinned = settings?.pinnedOwnerIds ?? [];
                      const next = pinned.includes(ownerId)
                        ? pinned.filter((id) => id !== ownerId)
                        : [...pinned, ownerId];
                      setMenu(null);
                      void (async () => {
                        try {
                          const disk = await window.okbot.getSettings();
                          const saved = await window.okbot.saveSettings(
                            mergeSettingsPatch(disk, { pinnedOwnerIds: next }),
                          );
                          setSettings(saved);
                        } catch (err) {
                          toast.error(formatSystemError(err));
                        }
                      })();
                    }}
                  >
                    <span className="menu-item-icon">
                      {(settings?.pinnedOwnerIds ?? []).includes(menu.bot.id) ? (
                        <UnpinIcon />
                      ) : (
                        <PinIcon />
                      )}
                    </span>
                    <span>
                      {(settings?.pinnedOwnerIds ?? []).includes(menu.bot.id)
                        ? t(lang, 'unpinSession')
                        : t(lang, 'pinSession')}
                    </span>
                  </button>
                ),
                (settings?.hiddenOwnerIds ?? []).includes(menu.bot.id) ? null : renderMoveMenuItems(menu.bot.id),
                <button
                  type="button"
                  onClick={() => {
                    const ownerId = menu.bot.id;
                    const nextUnread = !sessionHasUnread(ownerId);
                    setMenu(null);
                    markSessionUnread(ownerId, nextUnread);
                  }}
                >
                  <span className="menu-item-icon">
                    {sessionHasUnread(menu.bot.id) ? <MarkAsReadIcon /> : <MarkAsUnreadIcon />}
                  </span>
                  <span>
                    {sessionHasUnread(menu.bot.id)
                      ? t(lang, 'markAsRead')
                      : t(lang, 'markAsUnread')}
                  </span>
                </button>,
              ],
              [
                <button
                  type="button"
                  onClick={() => {
                    const bot = menu.bot;
                    setMenu(null);
                    if (narrow) tryExpandSidebar();
                    setRenameTarget({ kind: 'bot', id: bot.id, name: bot.name });
                    setRenameValue(bot.name);
                  }}
                >
                  <span className="menu-item-icon"><EditIcon /></span>
                  <span>{t(lang, 'rename')}</span>
                </button>,
                (settings?.hiddenOwnerIds ?? []).includes(menu.bot.id) ? null : (
                  <button
                    type="button"
                    onClick={() => {
                      const botId = menu.bot.id;
                      const clear = settings?.defaultAssistantId === botId;
                      setMenu(null);
                      void (async () => {
                        try {
                          const disk = await window.okbot.getSettings();
                          const saved = await window.okbot.saveSettings(
                            mergeSettingsPatch(disk, {
                              defaultAssistantId: clear ? '' : botId,
                            }),
                          );
                          setSettings(saved);
                        } catch (err) {
                          toast.error(formatSystemError(err));
                        }
                      })();
                    }}
                  >
                    <span className="menu-item-icon"><DefaultAssistantIcon /></span>
                    <span>
                      {settings?.defaultAssistantId === menu.bot.id
                        ? t(lang, 'clearDefaultAssistant')
                        : t(lang, 'setDefaultAssistant')}
                    </span>
                  </button>
                ),
              ],
              [
                settings?.developerMode === true ? (
                  <button
                    type="button"
                    onClick={() => {
                      const bot = menu.bot;
                      setMenu(null);
                      void copyGatewayHttpRequestUrl({ kind: 'bot', id: bot.id });
                    }}
                  >
                    <span className="menu-item-icon"><CopyRequestUrlIcon /></span>
                    <span>{t(lang, 'copyRequestUrl')}</span>
                  </button>
                ) : null,
              ],
              [
                <button
                  type="button"
                  onClick={() => {
                    const ownerId = menu.bot.id;
                    setMenu(null);
                    void (async () => {
                      try {
                        const disk = (await window.okbot.getSettings()) as AppSettings;
                        const hidden = disk.hiddenOwnerIds ?? [];
                        const isHidden = hidden.includes(ownerId);
                        const nextHidden = isHidden
                          ? hidden.filter((id) => id !== ownerId)
                          : [...hidden, ownerId];
                        // Hide unpins; 显示 restores to main list only (not re-pin).
                        const nextPinned = isHidden
                          ? (disk.pinnedOwnerIds ?? [])
                          : (disk.pinnedOwnerIds ?? []).filter((id) => id !== ownerId);
                        const saved = await window.okbot.saveSettings(
                          mergeSettingsPatch(disk, {
                            hiddenOwnerIds: nextHidden,
                            pinnedOwnerIds: nextPinned,
                          }),
                        );
                        setSettings(saved);
                      } catch (err) {
                        toast.error(formatSystemError(err));
                      }
                    })();
                  }}
                >
                  <span className="menu-item-icon">
                    {(settings?.hiddenOwnerIds ?? []).includes(menu.bot.id) ? (
                      <EyeIcon />
                    ) : (
                      <EyeOffIcon />
                    )}
                  </span>
                  <span>
                    {(settings?.hiddenOwnerIds ?? []).includes(menu.bot.id)
                      ? t(lang, 'showSession')
                      : t(lang, 'hideSession')}
                  </span>
                </button>,
                <button
                  type="button"
                  className="danger"
                  onClick={() => {
                    const botId = menu.bot.id;
                    const botName = menu.bot.name;
                    setMenu(null);
                    void (async () => {
                      const ok = await requestConfirm({
                        message: t(lang, 'deleteConfirm', { name: botName }),
                        confirmLabel: t(lang, 'delete'),
                        cancelLabel: t(lang, 'cancel'),
                        danger: true,
                      });
                      if (!ok) return;
                      try {
                        await window.okbot.deleteBot(botId);
                        setBots(await window.okbot.listBots());
                        try {
                          setSettings(await window.okbot.getSettings());
                        } catch {
                          /* ignore */
                        }
                        setBusyByBot((prev) => {
                          if (!(botId in prev)) return prev;
                          const next = { ...prev };
                          delete next[botId];
                          return next;
                        });
                        setToolCardsByBot((prev) => {
                          if (!(botId in prev)) return prev;
                          const next = { ...prev };
                          delete next[botId];
                          return next;
                        });
                        setTurnPhaseByBot((prev) => {
                          if (!(botId in prev)) return prev;
                          const next = { ...prev };
                          delete next[botId];
                          return next;
                        });
                        if (selectionRef.current?.kind === 'bot' && selectionRef.current.id === botId) {
                          setSelection(null);
                          saveLastSelection(null);
                        }
                      } catch (err) {
                        toast.error(formatSystemError(err));
                      }
                    })();
                  }}
                >
                  <span className="menu-item-icon"><TrashIcon /></span>
                  <span>{t(lang, 'delete')}</span>
                </button>,
              ],
            )
          ) : menu.kind === 'squad' ? (
            joinMenuSections(
              [
                (settings?.hiddenOwnerIds ?? []).includes(menu.squad.id) ? null : (
                  <button
                    type="button"
                    onClick={() => {
                      const ownerId = menu.squad.id;
                      const pinned = settings?.pinnedOwnerIds ?? [];
                      const next = pinned.includes(ownerId)
                        ? pinned.filter((id) => id !== ownerId)
                        : [...pinned, ownerId];
                      setMenu(null);
                      void (async () => {
                        try {
                          const disk = await window.okbot.getSettings();
                          const saved = await window.okbot.saveSettings(
                            mergeSettingsPatch(disk, { pinnedOwnerIds: next }),
                          );
                          setSettings(saved);
                        } catch (err) {
                          toast.error(formatSystemError(err));
                        }
                      })();
                    }}
                  >
                    <span className="menu-item-icon">
                      {(settings?.pinnedOwnerIds ?? []).includes(menu.squad.id) ? (
                        <UnpinIcon />
                      ) : (
                        <PinIcon />
                      )}
                    </span>
                    <span>
                      {(settings?.pinnedOwnerIds ?? []).includes(menu.squad.id)
                        ? t(lang, 'unpinSession')
                        : t(lang, 'pinSession')}
                    </span>
                  </button>
                ),
                (settings?.hiddenOwnerIds ?? []).includes(menu.squad.id) ? null : renderMoveMenuItems(menu.squad.id),
                <button
                  type="button"
                  onClick={() => {
                    const ownerId = menu.squad.id;
                    const nextUnread = !sessionHasUnread(ownerId);
                    setMenu(null);
                    markSessionUnread(ownerId, nextUnread);
                  }}
                >
                  <span className="menu-item-icon">
                    {sessionHasUnread(menu.squad.id) ? <MarkAsReadIcon /> : <MarkAsUnreadIcon />}
                  </span>
                  <span>
                    {sessionHasUnread(menu.squad.id)
                      ? t(lang, 'markAsRead')
                      : t(lang, 'markAsUnread')}
                  </span>
                </button>,
              ],
              [
                <button
                  type="button"
                  onClick={() => {
                    const squad = menu.squad;
                    setMenu(null);
                    if (narrow) tryExpandSidebar();
                    setRenameTarget({ kind: 'squad', id: squad.id, name: squad.name });
                    setRenameValue(squad.name);
                  }}
                >
                  <span className="menu-item-icon"><EditIcon /></span>
                  <span>{t(lang, 'rename')}</span>
                </button>,
              ],
              [
                settings?.developerMode === true ? (
                  <button
                    type="button"
                    onClick={() => {
                      const squad = menu.squad;
                      setMenu(null);
                      void copyGatewayHttpRequestUrl({ kind: 'squad', id: squad.id });
                    }}
                  >
                    <span className="menu-item-icon"><CopyRequestUrlIcon /></span>
                    <span>{t(lang, 'copyRequestUrl')}</span>
                  </button>
                ) : null,
              ],
              [
                <button
                  type="button"
                  onClick={() => {
                    const ownerId = menu.squad.id;
                    setMenu(null);
                    void (async () => {
                      try {
                        const disk = (await window.okbot.getSettings()) as AppSettings;
                        const hidden = disk.hiddenOwnerIds ?? [];
                        const isHidden = hidden.includes(ownerId);
                        const nextHidden = isHidden
                          ? hidden.filter((id) => id !== ownerId)
                          : [...hidden, ownerId];
                        const nextPinned = isHidden
                          ? (disk.pinnedOwnerIds ?? [])
                          : (disk.pinnedOwnerIds ?? []).filter((id) => id !== ownerId);
                        const saved = await window.okbot.saveSettings(
                          mergeSettingsPatch(disk, {
                            hiddenOwnerIds: nextHidden,
                            pinnedOwnerIds: nextPinned,
                          }),
                        );
                        setSettings(saved);
                      } catch (err) {
                        toast.error(formatSystemError(err));
                      }
                    })();
                  }}
                >
                  <span className="menu-item-icon">
                    {(settings?.hiddenOwnerIds ?? []).includes(menu.squad.id) ? (
                      <EyeIcon />
                    ) : (
                      <EyeOffIcon />
                    )}
                  </span>
                  <span>
                    {(settings?.hiddenOwnerIds ?? []).includes(menu.squad.id)
                      ? t(lang, 'showSession')
                      : t(lang, 'hideSession')}
                  </span>
                </button>,
                <button
                  type="button"
                  className="danger"
                  onClick={() => {
                    const squadId = menu.squad.id;
                    const squadName = menu.squad.name;
                    setMenu(null);
                    void (async () => {
                      const ok = await requestConfirm({
                        message: t(lang, 'deleteSquadConfirm', { name: squadName }),
                        confirmLabel: t(lang, 'delete'),
                        cancelLabel: t(lang, 'cancel'),
                        danger: true,
                      });
                      if (!ok) return;
                      try {
                        await window.okbot.deleteSquad(squadId);
                        setSquads(await window.okbot.listSquads());
                        try {
                          setSettings(await window.okbot.getSettings());
                        } catch {
                          /* ignore */
                        }
                        setBusyByBot((prev) => {
                          if (!(squadId in prev)) return prev;
                          const next = { ...prev };
                          delete next[squadId];
                          return next;
                        });
                        setToolCardsByBot((prev) => {
                          if (!(squadId in prev)) return prev;
                          const next = { ...prev };
                          delete next[squadId];
                          return next;
                        });
                        setTurnPhaseByBot((prev) => {
                          if (!(squadId in prev)) return prev;
                          const next = { ...prev };
                          delete next[squadId];
                          return next;
                        });
                        if (selectionRef.current?.kind === 'squad' && selectionRef.current.id === squadId) {
                          setSelection(null);
                          saveLastSelection(null);
                        }
                      } catch (err) {
                        toast.error(formatSystemError(err));
                      }
                    })();
                  }}
                >
                  <span className="menu-item-icon"><TrashIcon /></span>
                  <span>{t(lang, 'delete')}</span>
                </button>,
              ],
            )
          ) : (
            <>
              {(() => {
                const groupId = menu.groupId;
                const isUngrouped = groupId === UNGROUPED_OWNER_GROUP_ID;
                const groups = settings?.ownerGroups ?? [];
                const order = normalizeOwnerGroupOrder(settings?.ownerGroupOrder, groups);
                const idx = order.indexOf(groupId);
                const canUp = idx > 0;
                const canDown = idx >= 0 && idx < order.length - 1;
                const groupName =
                  isUngrouped
                    ? t(lang, 'ungroupedGroup')
                    : groups.find((g) => g.id === groupId)?.name || t(lang, 'newOwnerGroup');
                const moveInOrder = (dir: -1 | 1) => {
                  void (async () => {
                    try {
                      const disk = (await window.okbot.getSettings()) as AppSettings;
                      const list = normalizeOwnerGroupOrder(
                        disk.ownerGroupOrder,
                        disk.ownerGroups || [],
                      );
                      const i = list.indexOf(groupId);
                      const j = i + dir;
                      if (i < 0 || j < 0 || j >= list.length) return;
                      const next = [...list];
                      const tmp = next[j]!;
                      next[j] = next[i]!;
                      next[i] = tmp;
                      const saved = await window.okbot.saveSettings(
                        mergeSettingsPatch(disk, { ownerGroupOrder: next }),
                      );
                      setSettings(saved);
                    } catch (err) {
                      toast.error(formatSystemError(err));
                    }
                  })();
                };
                return (
                  joinMenuSections(
                    [
                      !isUngrouped ? (
                        <button
                          type="button"
                          onClick={() => {
                            setMenu(null);
                            if (narrow) tryExpandSidebar();
                            setRenameTarget({
                              kind: 'owner-group',
                              id: groupId,
                              name: groupName,
                            });
                            setRenameValue(groupName);
                          }}
                        >
                          <span className="menu-item-icon"><EditIcon /></span>
                          <span>{t(lang, 'rename')}</span>
                        </button>
                      ) : null,
                    ],
                    [
                      <button
                        type="button"
                        disabled={!canUp}
                        onClick={() => {
                          if (!canUp) return;
                          setMenu(null);
                          moveInOrder(-1);
                        }}
                      >
                        <span className="menu-item-icon"><ArrowUpIcon /></span>
                        <span>{t(lang, 'moveGroupUp')}</span>
                      </button>,
                      <button
                        type="button"
                        disabled={!canDown}
                        onClick={() => {
                          if (!canDown) return;
                          setMenu(null);
                          moveInOrder(1);
                        }}
                      >
                        <span className="menu-item-icon"><ArrowDownIcon /></span>
                        <span>{t(lang, 'moveGroupDown')}</span>
                      </button>,
                    ],
                    [
                      !isUngrouped ? (
                        <button
                          type="button"
                          className="danger"
                          onClick={() => {
                            setMenu(null);
                            void (async () => {
                              try {
                                const disk = (await window.okbot.getSettings()) as AppSettings;
                                const list = (disk.ownerGroups || []).filter(
                                  (g) => g.id !== groupId,
                                );
                                const membership = {
                                  ...(disk.ownerGroupMembership || {}),
                                };
                                for (const [oid, gid] of Object.entries(membership)) {
                                  if (gid === groupId) delete membership[oid];
                                }
                                const nextOrder = normalizeOwnerGroupOrder(
                                  (disk.ownerGroupOrder || []).filter((x) => x !== groupId),
                                  list,
                                );
                                const saved = await window.okbot.saveSettings(
                                  mergeSettingsPatch(disk, {
                                    ownerGroups: list,
                                    ownerGroupOrder: nextOrder,
                                    ownerGroupMembership: membership,
                                  }),
                                );
                                setSettings(saved);
                              } catch (err) {
                                toast.error(formatSystemError(err));
                              }
                            })();
                          }}
                        >
                          <span className="menu-item-icon"><TrashIcon /></span>
                          <span>{t(lang, 'delete')}</span>
                        </button>
                      ) : null,
                    ],
                  )
                );
              })()}
            </>
          )}
        </div>
      )}

      {promptContextView ? (
        <div
          className="prompt-context-overlay"
          onClick={() => setPromptContextView(null)}
          role="presentation"
        >
          <div
            className="prompt-context-modal"
            role="dialog"
            aria-modal="true"
            aria-label={t(lang, 'promptContextTitle')}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="prompt-context-header">
              <h3>{t(lang, 'promptContextTitle')}</h3>
              <div className="prompt-context-actions">
                <button
                  type="button"
                  className={`prompt-context-icon-btn${promptContextCopied ? ' copied' : ''}`}
                  disabled={promptContextView.loading || !promptContextView.text.trim()}
                  title={
                    promptContextCopied
                      ? t(lang, 'promptContextCopied')
                      : t(lang, 'promptContextCopy')
                  }
                  aria-label={
                    promptContextCopied
                      ? t(lang, 'promptContextCopied')
                      : t(lang, 'promptContextCopy')
                  }
                  onClick={() => {
                    const text = promptContextView.text;
                    if (!text.trim()) return;
                    void (async () => {
                      try {
                        await copyTextToClipboard(text);
                        setPromptContextCopied(true);
                        window.setTimeout(() => setPromptContextCopied(false), 1500);
                      } catch (err) {
                        toast.error(formatSystemError(err));
                      }
                    })();
                  }}
                >
                  {promptContextCopied ? <CheckIcon /> : <CopyIcon />}
                </button>
                <button
                  type="button"
                  className="prompt-context-icon-btn"
                  title={t(lang, 'promptContextClose')}
                  aria-label={t(lang, 'promptContextClose')}
                  onClick={() => setPromptContextView(null)}
                >
                  <CloseIcon />
                </button>
              </div>
            </div>
            <pre className="prompt-context-body">
              {promptContextView.loading
                ? t(lang, 'promptContextLoading')
                : promptContextView.text.trim()
                  ? promptContextView.text
                  : t(lang, 'promptContextEmpty')}
            </pre>
          </div>
        </div>
      ) : null}


      {newBotDraft ? (
        <NewBotDialog
          lang={lang}
          initialEmoji={newBotDraft.emoji}
          initialBotAvatarType={newBotDraft.botAvatarType}
          onCancel={() => setNewBotDraft(null)}
          onConfirm={confirmCreateBot}
        />
      ) : null}

      {profileBot && (
        <BotFormModal
          lang={lang}
          title={t(lang, 'profile')}
          autoApply
          botId={profileBot.id}
          developerMode={settings?.developerMode === true}
          memoryQuery={memoryQuery}
          providers={normalizeModelSettings(settings?.model).providers}
          defaultProviderId={normalizeModelSettings(settings?.model).defaultProviderId}
          defaultModelId={normalizeModelSettings(settings?.model).defaultModelId}
          initial={{
            name: profileBot.name,
            description: profileBot.description,
            avatarKind: profileBot.avatarKind || 'bot-avatar',
            emoji: profileBot.emoji,
            color: typeof profileBot.color === 'string' ? profileBot.color : '',
            botAvatarType: profileBot.botAvatarType || 'clover',
            providerId: profileBot.providerId || '',
            modelId: profileBot.modelId || '',
            useGlobalSkills: profileBot.useGlobalSkills === true,
            enabledGlobalSkills: profileBot.enabledGlobalSkills ?? [],
            focusMode: profileBot.focusMode === true,
          }}
          onCancel={() => setProfileBot(null)}
          onApply={(v) => void handleProfileApply(v)}
        />
      )}

      {searchOpen ? (
        <GlobalSearchModal
          lang={lang}
          bots={bots}
          squads={squads}
          developerMode={settings?.developerMode === true}
          onClose={() => setSearchOpen(false)}
          onSelect={handleGlobalSearchSelect}
        />
      ) : null}

      {squadWizard ? (
        <SquadWizardModal
          lang={lang}
          bots={bots}
          value={squadWizard}
          autoApply={Boolean(squadWizard.id)}
          providers={normalizeModelSettings(settings?.model).providers}
          defaultProviderId={normalizeModelSettings(settings?.model).defaultProviderId}
          defaultModelId={normalizeModelSettings(settings?.model).defaultModelId}
          onChange={setSquadWizard}
          onClose={() => setSquadWizard(null)}
          onSubmit={() => void submitSquadWizard()}
          onApply={(v) => void handleSquadApply(v)}
          syncMembers={syncSquadMembers}
        />
      ) : null}

      {showQuickStart && settings ? (
        <div className="quick-start-overlay" role="presentation">
          <div className="quick-start-overlay-topdrag" aria-hidden />
          {platform === 'win32' ? (
            <div className="window-controls-float">
              <WindowControls lang={lang} />
            </div>
          ) : null}
          <QuickStartPanel
            lang={lang}
            modelReady={(settings.model?.providers ?? []).some((p) => p.models.length > 0)}
            existingNames={bots.map((b) => b.name)}
            onOpenModelSettings={() => {
              void openSettingsFresh({ tab: 'model', sectionId: '' });
            }}
            onCreateOwn={onStartCreateBot}
            onInstalled={(bot) => void onGalleryAssistantInstalled(bot)}
          />
        </div>
      ) : null}

      {settingsOpen && settings && (
        <SettingsModal
          settings={settings}
          dataDir={dataDir}
          hwAccelActive={hwAccelActive}
          bots={bots}
          squads={squads}
          initialTab={settingsFocus?.tab}
          focusSection={settingsFocus?.sectionId}
          memoryQuery={memoryQuery}
          onClose={() => {
            setSettingsOpen(false);
            setSettingsFocus(null);
            void window.okbot.getSettings().then((latest) => {
              if (latest) setSettings(latest);
            }).catch(() => {});
          }}
          onSave={async (next) => {
            try {
              const saved = await window.okbot.saveSettings(next);
              setSettings(saved);
              applyTheme(saved.theme);
              document.documentElement.lang = resolveUiLang(saved.language) === 'en' ? 'en' : 'zh-CN';
            } catch (err) {
              // Access/user clients cannot POST gateway settings; httpOkbot should
              // swallow this, but ignore stray forbidden toasts if any path still throws.
              const msg = formatSystemError(err).trim().toLowerCase();
              if (msg === 'forbidden' || msg.includes('admin_required')) return;
              toast.error(formatSystemError(err));
            }
          }}
        />
      )}

      {aboutOpen ? (
        <AboutModal lang={lang} onClose={() => setAboutOpen(false)} />
      ) : null}

      {updateModalOpen &&
      updaterStatus &&
      updaterStatus.availableVersion &&
      (updaterStatus.phase === 'available' ||
        updaterStatus.phase === 'downloading' ||
        updaterStatus.phase === 'downloaded') &&
      (updaterStatus.forceUpdate === true || updaterStatus.updatePromptDismissed !== true) ? (
        <UpdateAvailableModal
          lang={lang}
          status={updaterStatus}
          notes={updaterStatus.availableNotes ?? null}
          force={updaterStatus.forceUpdate === true}
          busy={updaterModalBusy}
          onDismiss={() => {
            if (updaterStatus.forceUpdate === true) return;
            const v = updaterStatus.availableVersion;
            setUpdateModalOpen(false);
            void window.okbot.updaterDismissUpdatePrompt(v).then((s) => setUpdaterStatus(s));
          }}
          onDownload={() => {
            void (async () => {
              setUpdaterModalBusy(true);
              try {
                setUpdaterStatus(await window.okbot.updaterDownload());
              } finally {
                setUpdaterModalBusy(false);
              }
            })();
          }}
          onInstall={() => {
            void window.okbot.updaterInstall();
          }}
        />
      ) : whatsNewNotes ? (
        <WhatsNewModal
          lang={lang}
          notes={whatsNewNotes}
          onClose={() => {
            const v = whatsNewNotes.version;
            setWhatsNewNotes(null);
            void window.okbot.updaterMarkWhatsNewSeen(v);
          }}
        />
      ) : null}

      {contextCompressionOwner ? <ContextCompressionModal key={contextCompressionOwner} ownerId={contextCompressionOwner} lang={lang} onClose={() => setContextCompressionOwner(null)} /> : null}
      {turnTraceView ? (
        <TurnTraceModal
          lang={lang}
          trace={turnTraceView.trace}
          onClose={() => setTurnTraceView(null)}
        />
      ) : null}
      <ToastHost closeLabel={t(lang, 'close')} />
      <ConfirmHost />
    </div>
  );
}
