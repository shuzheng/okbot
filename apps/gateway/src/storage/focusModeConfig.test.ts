/**
 * 专注模式 (Focus Mode) config plumbing:
 * - new assistants default on
 * - legacy bot.json without the field reads as off (no behavior change)
 * - updateBot whitelist accepts the switch
 * - package install: missing field → on, explicit false kept
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FileStorage } from './FileStorage';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'okbot-focus-mode-'));
const storage = new FileStorage(root);

function readBotJson(botId: string): Record<string, unknown> {
  return JSON.parse(
    fs.readFileSync(path.join(storage.dataRoot, botId, 'bot.json'), 'utf8'),
  ) as Record<string, unknown>;
}

// 1) 新建默认开启
const created = storage.createBot({ name: 'FocusBot', description: '新助手' });
assert.equal(created.focusMode, true, 'new assistant must default focus mode on');
assert.equal(readBotJson(created.id).focusMode, true, 'bot.json must persist focusMode true');

// 2) 老配置回退普通：磁盘上没有该字段 → 读成 false
const botJsonPath = path.join(storage.dataRoot, created.id, 'bot.json');
const legacy = readBotJson(created.id);
delete legacy.focusMode;
fs.writeFileSync(botJsonPath, `${JSON.stringify(legacy, null, 2)}\n`, 'utf8');
assert.equal(
  storage.listBots().find((b) => b.id === created.id)?.focusMode,
  false,
  'legacy bot.json without focusMode must read as false',
);
assert.equal(
  storage.listBots().find((b) => b.id === created.id)?.focusMode,
  false,
  'listBots must expose the normalized focusMode',
);

// 非布尔值同样回退 false
legacy.focusMode = 'yes';
fs.writeFileSync(botJsonPath, `${JSON.stringify(legacy, null, 2)}\n`, 'utf8');
assert.equal(
  storage.listBots().find((b) => b.id === created.id)?.focusMode,
  false,
  'non-boolean reads as false',
);

// 3) 开关写盘：updateBot 白名单接受 focusMode
const off = storage.updateBot(created.id, { focusMode: false });
assert.equal(off.focusMode, false);
assert.equal(readBotJson(created.id).focusMode, false, 'switching off must persist');
const backOn = storage.updateBot(created.id, { focusMode: true });
assert.equal(backOn.focusMode, true);
assert.equal(readBotJson(created.id).focusMode, true, 'switching on must persist');

// 4) 导入：包内缺字段 → 开启；显式 false → 保留原值
function writePackage(dir: string, botJson: Record<string, unknown>): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'bot.json'), `${JSON.stringify(botJson, null, 2)}\n`, 'utf8');
}

const legacyPkgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'okbot-focus-pkg-missing-'));
writePackage(legacyPkgDir, { name: 'LegacyPkg', description: '无字段' });
const importedMissing = storage.importAssistantPackage(legacyPkgDir);
assert.equal(importedMissing.focusMode, true, 'package without focusMode installs with it on');

const offPkgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'okbot-focus-pkg-off-'));
writePackage(offPkgDir, { name: 'OffPkg', description: '显式关闭', focusMode: false });
const importedOff = storage.importAssistantPackage(offPkgDir);
assert.equal(importedOff.focusMode, false, 'explicit focusMode false must be respected');

// 5) 导出再导入保留状态
const exportDir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'okbot-focus-export-')), 'pkg');
storage.exportAssistantPackage(importedOff.id, exportDir);
const exported = JSON.parse(fs.readFileSync(path.join(exportDir, 'bot.json'), 'utf8')) as Record<
  string,
  unknown
>;
assert.equal(exported.focusMode, false, 'export must carry focusMode');
const reimported = storage.importAssistantPackage(exportDir);
assert.equal(reimported.focusMode, false, 'export → import keeps focus mode off');

console.log('focusModeConfig.test.ts: ok');
