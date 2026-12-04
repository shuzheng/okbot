import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FileStorage } from './FileStorage';
import { assertSafeOwnerSegment } from './ids';

function layoutMarkers(dir: string): string[] {
  return ['skills', 'resources', 'SOUL.md', 'AGENTS.md', 'memory.md', 'session.jsonl'].filter((name) =>
    fs.existsSync(path.join(dir, name)),
  );
}

assert.equal(assertSafeOwnerSegment('bot_20261203_001'), 'bot_20261203_001');
assert.throws(() => assertSafeOwnerSegment('..'), /非法 id/);
assert.throws(() => assertSafeOwnerSegment('.'), /非法 id/);
assert.throws(() => assertSafeOwnerSegment('foo/bar'), /非法 id/);
assert.throws(() => assertSafeOwnerSegment('foo\\bar'), /非法 id/);
assert.throws(() => assertSafeOwnerSegment(''), /缺少 id/);

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'okbot-owner-seg-'));
const storage = new FileStorage(root);
const configRoot = storage.root;
const dataRoot = storage.dataRoot;

assert.equal(path.resolve(dataRoot, '..'), path.resolve(configRoot));

assert.throws(() => storage.ownerDir('..'), /非法 id/);
assert.throws(() => storage.ownerDir('.'), /非法 id/);
assert.throws(() => storage.getMessageById('..', 'msg_any'), /非法 id/);
assert.throws(() => storage.getMessagesPage('..'), /非法 id/);

assert.deepEqual(layoutMarkers(configRoot), []);
assert.ok(!fs.existsSync(path.join(configRoot, 'skills')));
assert.ok(!fs.existsSync(path.join(configRoot, 'resources')));
assert.ok(!fs.existsSync(path.join(configRoot, 'SOUL.md')));
assert.ok(!fs.existsSync(path.join(configRoot, 'memory.md')));

// "." must not plant assistant layout into dataRoot itself.
assert.ok(!fs.existsSync(path.join(dataRoot, 'skills')));
assert.ok(!fs.existsSync(path.join(dataRoot, 'resources')));
assert.ok(!fs.existsSync(path.join(dataRoot, 'SOUL.md')));

const bot = storage.createBot({ name: 'SafeOwner' });
const dir = storage.ownerDir(bot.id);
assert.equal(dir, path.join(dataRoot, bot.id));
assert.ok(fs.existsSync(path.join(dir, 'SOUL.md')));
assert.ok(fs.existsSync(path.join(dir, 'memory.md')));
assert.equal(storage.getMessageById(bot.id, 'missing'), null);

fs.rmSync(root, { recursive: true, force: true });
console.log('ownerSegmentPath.test.ts: ok');
