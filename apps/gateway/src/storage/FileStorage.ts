import { readContextUsage, appendContextUsage, CONTEXT_USAGE_MAX_EVENTS } from './contextUsageStore';
import type { ContextRequestSample } from '@okbot/shared';
import { retrievedHandoffIds } from './handoffBlocks';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_SETTINGS,
  stripClientSettingsKeys,
  type AppSettings,
  type ClientSettings,
  type Bot,
  type BotSkill,
  type MemoryEntry,
  type SessionSummary,
  type BotRosterEntry,
  type ChatMessage,
  type Squad,
  type CreateSquadInput,
  type MessagesPage,
  type MessageSearchHit,
  type BotAvatarKind,
  type BotAvatarShape,
  type TokenUsage,
  type UsageStats,
  type SessionsChangedReason,
  type ScheduledJobInfo,
} from '@okbot/shared';
import type { AssistantPackageContents } from '@okbot/agent';
import { ensureDir, writeJson } from './fs';
import { loadUsageStats, recordTokenUsage } from './usageStore';
import {
  apiTokenQuotaSnapshot,
  getApiTokenUsageBucket,
  loadApiTokenUsageStats,
  recordApiTokenUsage,
  removeApiTokenUsage,
  type ApiTokenUsageBucket,
  type ApiTokenUsageStats,
} from './apiTokenUsageStore';
import { assertSafeOwnerSegment } from './ids';
import type { SessionRecordV2, PendingHitlRecord, RunCheckpointRecord, TaskRecord } from './types';
import type { ScheduledJob } from './schedules';
import { OwnerLifecycle } from './ownerLifecycle';
import { SettingsStore } from './SettingsStore';
import { MemoryStore } from './MemoryStore';
import { SkillsStore } from './SkillsStore';
import { SessionStore } from './SessionStore';
import { ScheduleStore } from './ScheduleStore';
import { PendingHitlStore } from './PendingHitlStore';
import {
  TaskProgressStore,
  formatTasksForPrompt,
  hasUnfinishedTasks,
  canAutoContinueTasks,
  fingerprintTasks,
} from './TaskProgressStore';
import { ResourceStore } from './ResourceStore';
import { RunCheckpointStore } from './RunCheckpointStore';
import { RosterStore } from './RosterStore';
import { AssistantPackageStore } from './AssistantPackageStore';
import {
  dataRootFor,
  defaultOkbotRoot,
  migrateOkbotLayout,
  serverSettingsPath,
} from './okbotLayout';

export type { SessionRecordV2, PendingHitlRecord, RunCheckpointRecord, TaskRecord } from './types';

/**
 * Thin facade over domain stores. Owns shared root paths, constructs stores,
 * and keeps the historical FileStorage call surface stable for callers.
 *
 * Tombstone (`assertOwnerAlive` / `deletedOwners`) and session write lock live
 * only on {@link OwnerLifecycle}; write paths that must honor them do so inside
 * the relevant store (not copy-pasted on this facade).
 */
export class FileStorage {
  /** OkBot root (`~/.okbot`): configs + runtime lock live here. */
  readonly root: string;
  /** Durable gateway data (`~/.okbot/data`): bots, squads, logs, owner dirs. */
  readonly dataRoot: string;
  private readonly botsPath: string;
  private readonly squadsPath: string;
  private readonly settingsPath: string;
  private readonly usagePath: string;
  private readonly apiTokenUsagePath: string;

  private readonly life: OwnerLifecycle;
  private readonly settingsStore: SettingsStore;
  private readonly memoryStore: MemoryStore;
  private readonly skillsStore: SkillsStore;
  private readonly sessionStore: SessionStore;
  private readonly scheduleStore: ScheduleStore;
  private readonly pendingHitlStore: PendingHitlStore;
  private readonly taskProgressStore: TaskProgressStore;
  private readonly resourceStore: ResourceStore;
  private readonly runCheckpointStore: RunCheckpointStore;
  private readonly rosterStore: RosterStore;
  private readonly assistantPackageStore: AssistantPackageStore;

  private sessionsChangedListener:
    | ((ownerId: string, reason: SessionsChangedReason) => void)
    | null = null;
  private settingsChangedListener: (() => void) | null = null;

  constructor(root?: string) {
    this.root = root ?? defaultOkbotRoot();
    migrateOkbotLayout(this.root);
    this.dataRoot = dataRootFor(this.root);
    this.botsPath = path.join(this.dataRoot, 'bots.json');
    this.squadsPath = path.join(this.dataRoot, 'squads.json');
    this.settingsPath = serverSettingsPath(this.root);
    this.usagePath = path.join(this.dataRoot, 'usage.json');
    this.apiTokenUsagePath = path.join(this.dataRoot, 'api-token-usage.json');

    this.life = new OwnerLifecycle((ownerId) => this.ownerDir(ownerId));
    this.settingsStore = new SettingsStore(this.dataRoot, this.settingsPath);

    ensureDir(this.root);
    ensureDir(this.dataRoot);
    this.settingsStore.restrictDataDir();
    try {
      fs.chmodSync(this.root, 0o700);
    } catch (err) {
      console.error('[okbot] chmod okbot root failed', err);
    }
    if (!fs.existsSync(this.botsPath)) writeJson(this.botsPath, [] as BotRosterEntry[]);
    if (!fs.existsSync(this.squadsPath)) writeJson(this.squadsPath, [] as Squad[]);
    if (!fs.existsSync(this.settingsPath)) {
      this.settingsStore.writeSettingsFile(
        stripClientSettingsKeys(DEFAULT_SETTINGS as unknown as Record<string, unknown>),
      );
    }
    else this.settingsStore.restrictSettingsFile();

    this.memoryStore = new MemoryStore(this.life, {
      root: this.dataRoot,
      botDir: (id) => this.botDir(id),
      ensureBotLayout: (id) => this.rosterStore.ensureBotLayout(id),
      assertKnownBotId: (id) => this.rosterStore.assertKnownBotId(id),
      getSettings: () => this.settingsStore.getSettings(),
    });
    this.memoryStore.ensureMemoryFile(this.memoryStore.globalMemoryPath());

    this.rosterStore = new RosterStore(this.life, {
      root: this.dataRoot,
      botsPath: this.botsPath,
      squadsPath: this.squadsPath,
      usagePath: this.usagePath,
      botDir: (id) => this.botDir(id),
      squadDir: (id) => this.squadDir(id),
      ownerDir: (id) => this.ownerDir(id),
      sessionFile: (id) => this.sessionFile(id),
      soulMdPath: (id) => this.soulMdPath(id),
      botSkillsDir: (id) => this.botSkillsDir(id),
      botResourcesDir: (id) => this.botResourcesDir(id),
      botConfigPath: (id) => this.botConfigPath(id),
      squadConfigPath: (id) => this.squadConfigPath(id),
      ensureMemoryFile: (file) => this.memoryStore.ensureMemoryFile(file),
      botMemoryPath: (id) => this.memoryStore.botMemoryPath(id),
      noteSessionsChanged: (id, reason) => this.noteSessionsChanged(id, reason),
      getSettings: () => this.settingsStore.getSettings(),
    });

    this.skillsStore = new SkillsStore(this.life, {
      botSkillsDir: (id) => this.botSkillsDir(id),
      ensureBotLayout: (id) => this.rosterStore.ensureBotLayout(id),
      assertKnownBotId: (id) => this.rosterStore.assertKnownBotId(id),
      readBotConfig: (id) => this.rosterStore.readBotConfig(id),
    });

    this.sessionStore = new SessionStore(this.life, {
      ensureBotLayout: (id) => this.rosterStore.ensureBotLayout(id),
      sessionFile: (id) => this.sessionFile(id),
      noteSessionsChanged: (id, reason) => this.noteSessionsChanged(id, reason),
      listBots: () => this.rosterStore.listBots(),
      listSquads: () => this.rosterStore.listSquads(),
    });

    this.scheduleStore = new ScheduleStore(this.life, {
      ownerDir: (id) => this.ownerDir(id),
      ensureChatLayout: (id) => this.rosterStore.ensureChatLayout(id),
      assertKnownOwnerId: (id) => this.rosterStore.assertKnownOwnerId(id),
      listBots: () => this.rosterStore.listBots(),
      listSquads: () => this.rosterStore.listSquads(),
      getAppTimezone: () => this.settingsStore.getSettings().timezone || '',
    });

    this.pendingHitlStore = new PendingHitlStore(this.life, {
      botDir: (id) => this.botDir(id),
      ensureBotLayout: (id) => this.rosterStore.ensureBotLayout(id),
      listRoster: () => this.rosterStore.listRoster(),
      listSquads: () => this.rosterStore.listSquads(),
    });

    this.taskProgressStore = new TaskProgressStore(this.life, {
      botDir: (id) => this.botDir(id),
      ensureBotLayout: (id) => this.rosterStore.ensureBotLayout(id),
    });

    this.resourceStore = new ResourceStore(this.life, {
      ownerDir: (id) => this.ownerDir(id),
      ensureOwnerLayout: (id) => {
        // Ensure owner dir + resources/ exist; roster helpers cover bot/squad.
        this.ownerResourcesDir(id);
      },
      ownerResourcesDir: (id) => this.ownerResourcesDir(id),
    });

    this.runCheckpointStore = new RunCheckpointStore(this.life, {
      botDir: (id) => this.botDir(id),
      ensureBotLayout: (id) => this.rosterStore.ensureBotLayout(id),
      listRoster: () => this.rosterStore.listRoster(),
      listSquads: () => this.rosterStore.listSquads(),
    });

    this.assistantPackageStore = new AssistantPackageStore(this.life, {
      assertKnownBotId: (id) => this.rosterStore.assertKnownBotId(id),
      listRoster: () => this.rosterStore.listRoster(),
      readBotConfig: (id) => this.rosterStore.readBotConfig(id),
      readSoulMd: (id) => this.rosterStore.readSoulMd(id),
      listSkills: (id) => this.skillsStore.listSkills(id),
      createBot: (input) => this.rosterStore.createBot(input),
      writeSoulMd: (id, content) => this.rosterStore.writeSoulMd(id, content),
      writeSkill: (id, skill) => this.skillsStore.writeSkill(id, skill),
      writeBotConfig: (cfg) => this.rosterStore.writeBotConfig(cfg),
      deleteBot: (id) => this.rosterStore.deleteBot(id),
      listBots: () => this.rosterStore.listBots(),
    });

    // Backfill name+description into each <id>/bot.json and <id>/squad.json for
    // owners created before dual-write. Every-load safe (only rewrites on mismatch).
    this.rosterStore.syncAllOwnerConfigNameDescriptions();
  }

  // ── paths / layout (shared) ─────────────────────────────────

  /** Owner directory under dataRoot; rejects path-escape ids such as `..`. */
  private resolveOwnerDir(ownerId: string): string {
    const id = assertSafeOwnerSegment(ownerId);
    const root = path.resolve(this.dataRoot);
    const dir = path.resolve(root, id);
    const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
    if (dir === root || !dir.startsWith(prefix)) {
      throw new Error(`非法 id：${id}`);
    }
    return dir;
  }

  private botDir(botId: string): string {
    return this.resolveOwnerDir(botId);
  }

  private squadDir(squadId: string): string {
    return this.resolveOwnerDir(squadId);
  }

  ownerDir(ownerId: string): string {
    return this.resolveOwnerDir(ownerId);
  }

  private sessionFile(botId: string): string {
    return path.join(this.botDir(botId), 'session.jsonl');
  }

  private soulMdPath(botId: string): string {
    return path.join(this.botDir(botId), 'SOUL.md');
  }

  private botSkillsDir(botId: string): string {
    return path.join(this.botDir(botId), 'skills');
  }

  private botResourcesDir(botId: string): string {
    return path.join(this.botDir(botId), 'resources');
  }

  private botConfigPath(botId: string): string {
    return path.join(this.botDir(botId), 'bot.json');
  }

  private squadConfigPath(squadId: string): string {
    return path.join(this.squadDir(squadId), 'squad.json');
  }

  ownerResourcesDir(ownerId: string): string {
    const id = assertSafeOwnerSegment(ownerId);
    this.life.assertOwnerAlive(id);
    const dir = path.join(this.ownerDir(id), 'resources');
    ensureDir(dir);
    // Keep temp/ ready for tool default work root (shell cwd / relative paths).
    ensureDir(path.join(this.ownerDir(id), 'temp'));
    return dir;
  }

  ownerUploadsDir(ownerId: string): string {
    const id = assertSafeOwnerSegment(ownerId);
    this.life.assertOwnerAlive(id);
    const dir = path.join(this.ownerDir(id), 'uploads');
    ensureDir(dir);
    return dir;
  }

  /** `~/.okbot/data/<ownerId>/temp` — throwaway scripts / artifacts for bot+squad runs. */
  ownerTempDir(ownerId: string): string {
    const id = assertSafeOwnerSegment(ownerId);
    this.life.assertOwnerAlive(id);
    const dir = path.join(this.ownerDir(id), 'temp');
    ensureDir(dir);
    return dir;
  }

  /**
   * Persist a composer attachment under ~/.okbot/data/<ownerId>/uploads/.
   * Returns gateway-absolute path + media pathname for chat display.
   */
  saveOwnerUpload(
    ownerId: string,
    input: { name: string; buffer: Buffer; mime?: string | null },
  ): {
    kind: 'image' | 'file';
    path: string;
    name: string;
    size: number;
    mediaPath: string;
    assetRel: string;
  } {
    const id = assertSafeOwnerSegment(ownerId);
    this.life.assertOwnerAlive(id);
    const buf = input.buffer;
    if (!Buffer.isBuffer(buf) || buf.length <= 0) {
      throw new Error('empty_upload');
    }
    const maxBytes = 25 * 1024 * 1024;
    if (buf.length > maxBytes) {
      throw new Error('upload_too_large');
    }
    const rawName = (input.name || 'file').trim() || 'file';
    const base = path.basename(rawName.replace(/\\/g, '/'));
    const safeBase =
      base
        .replace(/[^a-zA-Z0-9._\u4e00-\u9fff-]+/g, '_')
        .replace(/^[._]+/, '')
        .slice(0, 120) || 'file';
    const ext = path.extname(safeBase).toLowerCase();
    const imageExts = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp']);
    const mime = (input.mime || '').toLowerCase();
    const kind: 'image' | 'file' =
      imageExts.has(ext) || mime.startsWith('image/') ? 'image' : 'file';
    // Prefer a real image extension when clipboard paste only had a mime.
    let finalName = safeBase;
    if (kind === 'image' && !imageExts.has(ext)) {
      const fromMime =
        mime === 'image/jpeg' || mime === 'image/jpg'
          ? '.jpg'
          : mime === 'image/webp'
            ? '.webp'
            : mime === 'image/gif'
              ? '.gif'
              : mime === 'image/bmp'
                ? '.bmp'
                : '.png';
      finalName = `${safeBase}${fromMime}`;
    }
    const unique = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}_${finalName}`;
    const dir = this.ownerUploadsDir(id);
    const filePath = path.join(dir, unique);
    fs.writeFileSync(filePath, buf);
    const assetRel = `${id}/uploads/${unique}`;
    const mediaPath = `/v1/media/${encodeURIComponent(id)}/uploads/${encodeURIComponent(unique)}`;
    return {
      kind,
      path: filePath,
      name: finalName,
      size: buf.length,
      mediaPath,
      assetRel,
    };
  }


  /** List resources.jsonl library (newest updatedAt first). No ad-hoc dir scan. */
  listOwnerResources(ownerId: string): import('@okbot/shared').OwnerResourceInfo[] {
    const id = (ownerId || '').trim();
    if (!id) return [];
    this.life.assertOwnerAlive(id);
    return this.resourceStore.list(id);
  }

  addOwnerResource(
    ownerId: string,
    input: {
      id?: string;
      type?: string;
      title?: string;
      path: string;
      sourceMessageId?: string;
      createdBy?: 'user' | 'assistant';
      tags?: string[];
    },
  ): import('@okbot/shared').OwnerResourceRecord {
    return this.resourceStore.add(ownerId, input);
  }

  deleteOwnerResource(ownerId: string, resourceId: string): void {
    this.resourceStore.delete(ownerId, resourceId);
  }

  updateOwnerResource(
    ownerId: string,
    resourceId: string,
    patch: { title?: string; tags?: string[] | null },
  ): import('@okbot/shared').OwnerResourceRecord {
    return this.resourceStore.update(ownerId, resourceId, patch);
  }

  ingestOwnerResourceFile(
    ownerId: string,
    input: {
      sourcePath: string;
      title?: string;
      createdBy?: 'user' | 'assistant';
      sourceMessageId?: string;
    },
  ): import('@okbot/shared').OwnerResourceRecord {
    return this.resourceStore.ingestFile(ownerId, input);
  }

  addOwnerResourceNote(
    ownerId: string,
    input: {
      title?: string;
      body?: string;
      html?: string;
      createdBy?: 'user' | 'assistant';
      sourceMessageId?: string;
      id?: string;
    },
  ): import('@okbot/shared').OwnerResourceRecord {
    return this.resourceStore.addNote(ownerId, input);
  }

  upsertOwnerResourceNote(
    ownerId: string,
    input: {
      id?: string;
      path?: string;
      title?: string;
      html: string;
      createdBy?: 'user' | 'assistant';
      sourceMessageId?: string;
    },
  ): import('@okbot/shared').OwnerResourceRecord {
    return this.resourceStore.upsertNote(ownerId, input);
  }

  writeOwnerResourceText(
    ownerId: string,
    resourceId: string,
    text: string,
  ): import('@okbot/shared').OwnerResourceRecord {
    return this.resourceStore.writeText(ownerId, resourceId, text);
  }

  addOwnerResourceLink(
    ownerId: string,
    input: {
      kind: 'url' | 'folder' | 'file';
      target: string;
      title?: string;
      createdBy?: 'user' | 'assistant';
    },
  ): import('@okbot/shared').OwnerResourceRecord {
    return this.resourceStore.addLink(ownerId, input);
  }

  indexOwnerResourceFile(
    ownerId: string,
    input: {
      filePath: string;
      title?: string;
      createdBy?: 'user' | 'assistant';
      sourceMessageId?: string;
      type?: string;
    },
  ): import('@okbot/shared').OwnerResourceRecord {
    return this.resourceStore.indexIngestedFile(ownerId, input);
  }

  indexOwnerResourceUrl(
    ownerId: string,
    input: {
      url: string;
      title?: string;
      createdBy?: 'user' | 'assistant';
      sourceMessageId?: string;
    },
  ): import('@okbot/shared').OwnerResourceRecord {
    return this.resourceStore.indexUrl(ownerId, input);
  }

  readOwnerResourceText(ownerId: string, resourceId: string): string {
    return this.resourceStore.readText(ownerId, resourceId);
  }

  getOwnerResource(ownerId: string, resourceId: string): import('@okbot/shared').OwnerResourceRecord | null {
    return this.resourceStore.get(ownerId, resourceId);
  }

  private noteSessionsChanged(ownerId: string, reason: SessionsChangedReason): void {
    const id = (ownerId || '').trim();
    if (!id || !this.sessionsChangedListener) return;
    try {
      this.sessionsChangedListener(id, reason);
    } catch (err) {
      console.error('[okbot] sessions_changed listener failed', err);
    }
  }

  setSessionsChangedListener(
    listener: ((ownerId: string, reason: SessionsChangedReason) => void) | null,
  ): void {
    this.sessionsChangedListener = listener;
  }

  private noteSettingsChanged(): void {
    if (!this.settingsChangedListener) return;
    try {
      this.settingsChangedListener();
    } catch (err) {
      console.error('[okbot] settings_changed listener failed', err);
    }
  }

  setSettingsChangedListener(listener: (() => void) | null): void {
    this.settingsChangedListener = listener;
  }

  isOwnerDeleted(ownerId: string): boolean {
    return this.life.isOwnerDeleted(ownerId);
  }

  assertKnownBotId(botId: string): void {
    this.rosterStore.assertKnownBotId(botId);
  }

  assertKnownOwnerId(ownerId: string): void {
    this.rosterStore.assertKnownOwnerId(ownerId);
  }

  // ── settings / window / usage ───────────────────────────────

  takeSettingsLoadWarning(): string | null {
    return this.settingsStore.takeSettingsLoadWarning();
  }

  getSettings(): AppSettings {
    return this.settingsStore.getSettings();
  }

  saveSettings(settings: AppSettings): AppSettings {
    const saved = this.settingsStore.saveSettings(settings);
    this.noteSettingsChanged();
    return saved;
  }

  /** Legacy combined settings chrome peeled on first read (desktop migration). */
  takePeeledClientSettings(): ClientSettings | null {
    return this.settingsStore.takePeeledClientSettings();
  }


  getUsageStats(): UsageStats {
    return loadUsageStats(this.usagePath);
  }

  recordUsage(
    ownerId: string,
    usage: TokenUsage,
    opts?: { alsoOwnerIds?: string[]; skipLifetime?: boolean; modelId?: string },
  ): UsageStats {
    return recordTokenUsage(this.usagePath, ownerId, usage, {
      ...opts,
      skipOwnerIds: this.life.deletedOwners,
    });
  }

  getApiTokenUsageStats(): ApiTokenUsageStats {
    return loadApiTokenUsageStats(this.apiTokenUsagePath);
  }

  getApiTokenUsage(tokenId: string): ApiTokenUsageBucket {
    return getApiTokenUsageBucket(this.getApiTokenUsageStats(), tokenId);
  }

  getApiTokenQuotaSnapshot(tokenId: string) {
    return apiTokenQuotaSnapshot(this.getApiTokenUsage(tokenId));
  }

  recordApiTokenUsage(
    tokenId: string,
    ownerId: string,
    opts?: { messages?: number; tokens?: TokenUsage },
  ): ApiTokenUsageStats {
    return recordApiTokenUsage(this.apiTokenUsagePath, tokenId, ownerId, opts);
  }

  removeApiTokenUsage(tokenId: string): ApiTokenUsageStats {
    return removeApiTokenUsage(this.apiTokenUsagePath, tokenId);
  }

  // ── memory ──────────────────────────────────────────────────

  listGlobalMemories(): MemoryEntry[] {
    return this.memoryStore.listGlobalMemories();
  }

  listBotMemories(botId: string): MemoryEntry[] {
    return this.memoryStore.listBotMemories(botId);
  }

  upsertMemory(scope: 'global' | 'bot', entry: MemoryEntry): void {
    this.memoryStore.upsertMemory(scope, entry);
  }

  deleteMemory(scope: 'global' | 'bot', botId: string, memoryId: string): void {
    this.memoryStore.deleteMemory(scope, botId, memoryId);
  }

  private contextUsagePath(ownerId: string): string {
    if (!this.listBots().some((b) => b.id === ownerId) && !this.listSquads().some((s) => s.id === ownerId)) {
      throw new Error('owner_not_found');
    }
    this.life.assertOwnerAlive(ownerId);
    return path.join(this.botDir(ownerId), 'context-usage.json');
  }

  readContextUsage(ownerId: string) {
    const requests = readContextUsage(this.contextUsagePath(ownerId));
    const compressions = this.readSessionSummary(ownerId)?.contextCompressionEvents ?? [];
    const events = [...requests.events, ...compressions]
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || (a.order ?? 0) - (b.order ?? 0));
    return { events: events.slice(-CONTEXT_USAGE_MAX_EVENTS), truncated: requests.truncated || compressions.length >= CONTEXT_USAGE_MAX_EVENTS || events.length > CONTEXT_USAGE_MAX_EVENTS };
  }

  recordContextUsage(ownerId: string, sample: ContextRequestSample): void {
    appendContextUsage(this.contextUsagePath(ownerId), sample);
  }

  readSessionSummary(botId: string): SessionSummary | null {
    return this.memoryStore.readSessionSummary(botId);
  }

  writeSessionSummary(botId: string, entry: SessionSummary, expected?: SessionSummary | null): void {
    this.memoryStore.writeSessionSummary(botId, entry, expected);
  }

  /** Called only after search_history has successfully formatted its returned original text. */
  recordSummaryRetrieval(ownerId: string, messageIds: string[]): void {
    const state = this.readSessionSummary(ownerId);
    if (!state || !messageIds.length) return;
    const ids = retrievedHandoffIds(state, this.getMessages(ownerId).map((m) => m.id), messageIds);
    this.memoryStore.recordSummaryRetrieval(ownerId, ids);
  }

  readLastEffectiveModel(botId: string): string | null {
    return this.memoryStore.readLastEffectiveModel(botId);
  }

  writeLastEffectiveModel(botId: string, modelKey: string): void {
    this.memoryStore.writeLastEffectiveModel(botId, modelKey);
  }

  formatMemoriesForPrompt(
    botId: string,
    opts?: {
      query?: string;
      recordHits?: boolean;
      recordedGlobalHitIds?: Set<string>;
    },
  ): string {
    return this.memoryStore.formatMemoriesForPrompt(botId, opts);
  }

  recordMemoryHits(botId: string, ids: string[]): void {
    this.memoryStore.recordMemoryHits(botId, ids);
  }

  setMemoryPinned(
    scope: 'global' | 'bot',
    botId: string,
    memoryId: string,
    pinned: boolean,
  ) {
    return this.memoryStore.setMemoryPinned(scope, botId, memoryId, pinned);
  }

  promoteMemory(scope: 'global' | 'bot', botId: string, memoryId: string) {
    return this.memoryStore.promoteMemory(scope, botId, memoryId);
  }

  /** Demote a contradicted / duplicate memory to superseded candidate (never deletes). */
  demoteMemoryToCandidate(scope: 'global' | 'bot', botId: string, memoryId: string) {
    return this.memoryStore.demoteMemoryToCandidate(scope, botId, memoryId);
  }

  /** Replace all rows in a memory file (Phase 2 consolidation rewrite). */
  replaceMemories(scope: 'global' | 'bot', botId: string, entries: import('@okbot/shared').MemoryEntry[]): void {
    this.memoryStore.replaceAllMemories(scope, botId, entries);
  }

  // ── skills ──────────────────────────────────────────────────

  botSkillsDirPublic(botId: string): string {
    return this.skillsStore.botSkillsDirPublic(botId);
  }

  globalAgentsSkillsDirPublic(): string {
    return this.skillsStore.globalAgentsSkillsDirPublic();
  }

  listSkills(botId: string): BotSkill[] {
    return this.skillsStore.listSkills(botId);
  }

  listGlobalAgentsSkills(): BotSkill[] {
    return this.skillsStore.listGlobalAgentsSkills();
  }

  resolveEnabledSkill(
    botId: string,
    slug: string,
  ): (BotSkill & { location: 'local' | 'global' }) | null {
    return this.skillsStore.resolveEnabledSkill(botId, slug);
  }

  formatSkillsForPrompt(botId: string): string {
    return this.skillsStore.formatSkillsForPrompt(botId);
  }

  writeSkill(botId: string, skill: BotSkill): void {
    this.skillsStore.writeSkill(botId, skill);
  }

  deleteSkill(botId: string, slug: string): void {
    this.skillsStore.deleteSkill(botId, slug);
  }

  // ── agents.md ───────────────────────────────────────────────

  readSoulMd(botId: string): string {
    return this.rosterStore.readSoulMd(botId);
  }

  writeSoulMd(botId: string, content: string): void {
    this.rosterStore.writeSoulMd(botId, content);
  }

  // ── roster / bots / squads ──────────────────────────────────

  listBots(): Bot[] {
    return this.rosterStore.listBots();
  }

  createBot(input: {
    name: string;
    description?: string;
    emoji?: string;
    color?: string;
    providerId?: string;
    modelId?: string;
    avatarKind?: BotAvatarKind;
    botAvatarType?: BotAvatarShape;
  }): Bot {
    return this.rosterStore.createBot(input);
  }

  updateBot(
    id: string,
    patch: Partial<
      Pick<
        Bot,
        | 'name'
        | 'description'
        | 'emoji'
        | 'color'
        | 'providerId'
        | 'modelId'
        | 'avatarKind'
        | 'botAvatarType'
        | 'useGlobalSkills'
        | 'enabledGlobalSkills'
        | 'focusMode'
      >
    >,
  ): Bot {
    return this.rosterStore.updateBot(id, patch);
  }

  deleteBot(id: string): void {
    this.rosterStore.deleteBot(id);
  }

  finishBotOnboarding(botId: string): Bot {
    return this.rosterStore.finishBotOnboarding(botId);
  }

  listSquads(): Squad[] {
    return this.rosterStore.listSquads();
  }

  createSquad(input: CreateSquadInput): Squad {
    return this.rosterStore.createSquad(input);
  }

  updateSquad(
    id: string,
    patch: Partial<Pick<Squad, 'name' | 'description' | 'members' | 'providerId' | 'modelId'>>,
  ): Squad {
    return this.rosterStore.updateSquad(id, patch);
  }

  deleteSquad(id: string): void {
    this.rosterStore.deleteSquad(id);
  }

  touchSquad(id: string): Squad {
    return this.rosterStore.touchSquad(id);
  }

  touchBot(id: string): Bot {
    return this.rosterStore.touchBot(id);
  }

  setHasUnreadReply(ownerId: string, hasUnread: boolean): void {
    this.rosterStore.setHasUnreadReply(ownerId, hasUnread);
  }

  clearModelBindingsForProvider(providerId: string, removedModelIds?: string[]): number {
    return this.rosterStore.clearModelBindingsForProvider(providerId, removedModelIds);
  }

  // ── schedules ───────────────────────────────────────────────

  listScheduledJobs(ownerId: string): ScheduledJob[] {
    return this.scheduleStore.listScheduledJobs(ownerId);
  }

  manageScheduledJobs(
    ownerId: string,
    input: {
      action: 'create' | 'list' | 'pause' | 'resume' | 'delete';
      prompt?: string;
      title?: string;
      schedule?: string;
      timezone?: string;
      jobId?: string;
      once?: boolean;
    },
  ): string {
    return this.scheduleStore.manageScheduledJobs(ownerId, input);
  }

  listAllScheduledJobInfos(): ScheduledJobInfo[] {
    return this.scheduleStore.listAllScheduledJobInfos();
  }

  listAllEnabledScheduledJobs(): ScheduledJob[] {
    return this.scheduleStore.listAllEnabledScheduledJobs();
  }

  claimScheduledJobDue(ownerId: string, jobId: string, now: Date = new Date()): ScheduledJob | null {
    return this.scheduleStore.claimScheduledJobDue(ownerId, jobId, now);
  }

  markScheduledJobFired(
    ownerId: string,
    jobId: string,
    result: { ok: boolean; error?: string; firedAt?: Date },
  ): ScheduledJob | null {
    return this.scheduleStore.markScheduledJobFired(ownerId, jobId, result);
  }

  // ── session / messages ──────────────────────────────────────

  readSessionItems(botId: string, limit?: number): Record<string, unknown>[] {
    return this.sessionStore.readSessionItems(botId, limit);
  }

  appendSessionItems(
    botId: string,
    items: Record<string, unknown>[],
    meta?: SessionRecordV2['meta'],
  ): void {
    this.sessionStore.appendSessionItems(botId, items, meta);
  }

  popSessionItem(botId: string): Record<string, unknown> | undefined {
    return this.sessionStore.popSessionItem(botId);
  }

  clearSessionItems(botId: string): void {
    this.sessionStore.clearSessionItems(botId);
  }

  replaceSessionItems(botId: string, items: Record<string, unknown>[]): void {
    this.sessionStore.replaceSessionItems(botId, items);
  }

  listSessionBudgetRows(botId: string): Array<{ id: string; item: Record<string, unknown> }> {
    return this.sessionStore.listSessionBudgetRows(botId);
  }

  readSessionItemsAfter(
    botId: string,
    afterMessageId?: string | null,
    limit?: number,
    omitRecordIds?: ReadonlySet<string> | null,
    parallel?: {
      runId?: string | null;
      baselineIds?: ReadonlySet<string> | null;
    } | null,
  ): Record<string, unknown>[] {
    return this.sessionStore.readSessionItemsAfter(
      botId,
      afterMessageId,
      limit,
      omitRecordIds,
      parallel,
    );
  }

  createSessionStore(
    botId: string,
    opts?: {
      afterMessageId?: string | null;
      omitRecordIds?: string[] | null;
      runId?: string | null;
    },
  ): {
    getSessionId: () => string;
    readItems: (limit?: number) => Record<string, unknown>[];
    appendItems: (items: Record<string, unknown>[]) => void | Promise<void>;
    popItem: () => Record<string, unknown> | undefined | Promise<Record<string, unknown> | undefined>;
    clearItems: () => void | Promise<void>;
    replaceItems: (items: Record<string, unknown>[]) => void | Promise<void>;
  } {
    return this.sessionStore.createSessionStore(botId, opts);
  }

  getMessages(botId: string): ChatMessage[] {
    return this.sessionStore.getMessages(botId);
  }

  getMessagesPage(
    botId: string,
    opts?: { limit?: number; beforeMessageId?: string | null },
  ): MessagesPage {
    return this.sessionStore.getMessagesPage(botId, opts);
  }

  async searchMessagesForOwner(
    ownerId: string,
    query: string,
    opts?: { limit?: number },
  ): Promise<MessageSearchHit[]> {
    return this.sessionStore.searchMessagesForOwner(ownerId, query, opts);
  }

  async searchMessages(query: string, opts?: { limit?: number }): Promise<MessageSearchHit[]> {
    return this.sessionStore.searchMessages(query, opts);
  }

  getLastReplyPreview(ownerId: string): string {
    return this.sessionStore.getLastReplyPreview(ownerId);
  }

  withReplyPreviews<T extends { id: string }>(owners: T[]): Array<T & { lastReplyPreview?: string }> {
    return this.sessionStore.withReplyPreviews(owners);
  }

  getMessageById(ownerId: string, messageId: string): ChatMessage | null {
    return this.sessionStore.getMessageById(ownerId, messageId);
  }

  getSessionItemsThroughMessage(
    botId: string,
    messageId: string,
    opts?: { afterMessageId?: string | null },
  ): { items: Record<string, unknown>[]; found: boolean } {
    return this.sessionStore.getSessionItemsThroughMessage(botId, messageId, opts);
  }

  patchMessage(
    botId: string,
    messageId: string,
    patch: Omit<Partial<ChatMessage>, 'reaction'> & { reaction?: ChatMessage['reaction'] | null },
  ): ChatMessage | null {
    return this.sessionStore.patchMessage(botId, messageId, patch);
  }

  appendMessage(botId: string, message: ChatMessage): void {
    this.sessionStore.appendMessage(botId, message);
  }

  async upsertAssistantMessage(
    botId: string,
    message: ChatMessage,
    opts?: { allowRebind?: boolean; runId?: string | null },
  ): Promise<void> {
    return this.sessionStore.upsertAssistantMessage(botId, message, opts);
  }

  // ── pending HITL ────────────────────────────────────────────

  savePendingHitl(botId: string, data: PendingHitlRecord): void {
    this.pendingHitlStore.savePendingHitl(botId, data);
  }

  listPendingHitl(botId: string): PendingHitlRecord[] {
    return this.pendingHitlStore.listPendingHitl(botId);
  }

  loadPendingHitl(botId: string): PendingHitlRecord | null {
    return this.pendingHitlStore.loadPendingHitl(botId);
  }

  clearPendingHitlRequest(botId: string, requestId: string): void {
    this.pendingHitlStore.clearPendingHitlRequest(botId, requestId);
  }

  clearPendingHitl(botId: string): void {
    this.pendingHitlStore.clearPendingHitl(botId);
  }

  readSquadResumeReplies(
    squadId: string,
    turnId: string,
  ): Array<{ memberBotId: string; memberName: string; task: string; reply: string }> {
    return this.pendingHitlStore.readSquadResumeReplies(squadId, turnId);
  }

  writeSquadResumeReplies(
    squadId: string,
    turnId: string,
    replies: Array<{ memberBotId: string; memberName: string; task: string; reply: string }>,
  ): void {
    this.pendingHitlStore.writeSquadResumeReplies(squadId, turnId, replies);
  }

  listAllPendingHitl(): Array<PendingHitlRecord & { botId: string }> {
    return this.pendingHitlStore.listAllPendingHitl();
  }

  // ── multi-task queue (tasks.jsonl) ───────────────────────────

  loadTasks(ownerId: string): TaskRecord[] {
    return this.taskProgressStore.loadAll(ownerId);
  }

  loadOpenTasks(ownerId: string): TaskRecord[] {
    return this.taskProgressStore.loadOpen(ownerId);
  }

  formatTaskProgressForPrompt(ownerId: string): string {
    return formatTasksForPrompt(this.taskProgressStore.loadAll(ownerId));
  }

  hasUnfinishedTasks(ownerId: string): boolean {
    return hasUnfinishedTasks(this.taskProgressStore.loadAll(ownerId));
  }

  fingerprintTasks(ownerId: string): string {
    return fingerprintTasks(this.taskProgressStore.loadAll(ownerId));
  }

  addTask(
    ownerId: string,
    input: {
      id?: string;
      title?: string;
      note?: string;
      status?: import('@okbot/shared').TaskStatus;
      steps?: Array<{
        id?: string;
        title: string;
        status?: import('@okbot/shared').StepStatus;
        note?: string;
      }>;
    },
  ): TaskRecord {
    return this.taskProgressStore.addTask(ownerId, input);
  }

  updateTask(
    ownerId: string,
    input: {
      id: string;
      title?: string;
      note?: string;
      status?: import('@okbot/shared').TaskStatus;
      steps?: Array<{
        id?: string;
        title: string;
        status?: import('@okbot/shared').StepStatus;
        note?: string;
      }>;
      step_id?: string;
      step_title?: string;
      step_status?: import('@okbot/shared').StepStatus;
      step_note?: string;
      step_new_title?: string;
    },
  ): TaskRecord {
    return this.taskProgressStore.updateTask(ownerId, input);
  }

  clearTaskProgress(ownerId: string): void {
    this.taskProgressStore.clear(ownerId);
  }

  deleteTask(ownerId: string, taskId: string): void {
    this.taskProgressStore.deleteTask(ownerId, taskId);
  }

  canAutoContinueTasks(ownerId: string): boolean {
    return canAutoContinueTasks(this.taskProgressStore.loadAll(ownerId));
  }

  // ── run checkpoint ──────────────────────────────────────────

  saveRunCheckpoint(
    ownerId: string,
    data: Omit<RunCheckpointRecord, 'v' | 'ownerId' | 'updatedAt'> & { updatedAt?: string },
  ): void {
    this.runCheckpointStore.save(ownerId, data);
  }

  loadRunCheckpoint(ownerId: string): RunCheckpointRecord | null {
    return this.runCheckpointStore.load(ownerId);
  }

  clearRunCheckpoint(ownerId: string): void {
    this.runCheckpointStore.clear(ownerId);
  }

  listAllRunCheckpoints(): RunCheckpointRecord[] {
    return this.runCheckpointStore.listAll();
  }

  // ── packages ────────────────────────────────────────────────

  exportAssistantPackage(botId: string, targetPath: string): { path: string } {
    return this.assistantPackageStore.exportAssistantPackage(botId, targetPath);
  }

  importAssistantPackage(sourcePath: string): Bot {
    return this.assistantPackageStore.importAssistantPackage(sourcePath);
  }

  installAssistantPackage(pkg: AssistantPackageContents): Bot {
    return this.assistantPackageStore.installAssistantPackage(pkg);
  }
}
