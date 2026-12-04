import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { FileStorage } from './storage/FileStorage';
import { createGatewayHttpApi } from './gatewayHttpApi';
import type { IpcContext } from './ipc/context';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'okbot-http-owner-trav-'));
const storage = new FileStorage(root);
const TOKEN = 'tok-owner-trav-test';
const ctx = {
  storage,
  abortControllers: new Map(),
  pendingToolApprovals: new Map(),
  snapshotActiveRuns: () => ({ busyBotIds: [], pendingToolRequests: [] }),
  hardwareAccelerationActive: false,
} as unknown as IpcContext;
const api = createGatewayHttpApi({ ctx });

const port = await new Promise<number>((resolve) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => {
    const p = (s.address() as net.AddressInfo).port;
    s.close(() => resolve(p));
  });
});

await api.listen({ enabled: true, port, token: TOKEN, adminToken: '', bindLan: false, serveUi: false });
const base = `http://127.0.0.1:${port}`;
const authHeaders = {
  Authorization: `Bearer ${TOKEN}`,
  'Content-Type': 'application/json',
};

/** Send a raw request path. fetch() normalizes `/bots/../` and `%2e%2e` before the wire. */
function rawRequest(opts: {
  method: string;
  urlPath: string;
  body?: string;
}): Promise<{ status: number; raw: string; body: unknown }> {
  return new Promise((resolve, reject) => {
    const body = opts.body ?? '';
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method: opts.method,
        path: opts.urlPath,
        headers: {
          ...authHeaders,
          ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(chunk as Buffer));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let parsed: unknown = raw;
          try {
            parsed = raw ? JSON.parse(raw) : null;
          } catch {
            /* keep raw */
          }
          resolve({ status: res.statusCode || 0, raw, body: parsed });
        });
      },
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function plantedAt(dir: string): string[] {
  return ['skills', 'resources', 'SOUL.md', 'AGENTS.md', 'memory.md'].filter((name) =>
    fs.existsSync(path.join(dir, name)),
  );
}

const decoySession = path.join(storage.root, 'session.jsonl');
fs.writeFileSync(
  decoySession,
  `${JSON.stringify({
    id: 'msg_decoy',
    role: 'assistant',
    content: 'should-not-leak',
    createdAt: new Date().toISOString(),
  })}\n`,
);

const bot = storage.createBot({ name: 'TravBot' });
const reactionBody = JSON.stringify({ emoji: '👍' });

try {
  const reactionDotDot = await rawRequest({
    method: 'PUT',
    urlPath: '/v1/bots/../messages/msg_any/reaction',
    body: reactionBody,
  });
  assert.equal(reactionDotDot.status, 400, reactionDotDot.raw);
  assert.equal((reactionDotDot.body as { error?: string }).error, 'invalid_id');

  const reactionEncoded = await rawRequest({
    method: 'PUT',
    urlPath: '/v1/bots/%2e%2e/messages/msg_any/reaction',
    body: reactionBody,
  });
  assert.equal(reactionEncoded.status, 400, reactionEncoded.raw);
  assert.equal((reactionEncoded.body as { error?: string }).error, 'invalid_id');

  const getMessages = await rawRequest({
    method: 'GET',
    urlPath: '/v1/bots/../messages',
  });
  assert.equal(getMessages.status, 400, getMessages.raw);
  assert.equal((getMessages.body as { error?: string }).error, 'invalid_id');
  assert.ok(!getMessages.raw.includes('should-not-leak'), getMessages.raw);
  assert.ok(!getMessages.raw.includes('msg_decoy'), getMessages.raw);

  const getEncoded = await rawRequest({
    method: 'GET',
    urlPath: '/v1/bots/%2e%2e/messages',
  });
  assert.equal(getEncoded.status, 400, getEncoded.raw);
  assert.equal((getEncoded.body as { error?: string }).error, 'invalid_id');

  assert.deepEqual(plantedAt(storage.root), []);
  assert.ok(!fs.existsSync(path.join(storage.root, 'skills')));
  assert.ok(!fs.existsSync(path.join(storage.root, 'resources')));
  assert.ok(!fs.existsSync(path.join(storage.root, 'SOUL.md')));
  assert.ok(!fs.existsSync(path.join(storage.root, 'memory.md')));

  const okPage = await fetch(`${base}/v1/bots/${encodeURIComponent(bot.id)}/messages`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  const okRaw = await okPage.text();
  assert.equal(okPage.status, 200, okRaw);
  assert.equal((JSON.parse(okRaw) as { ok?: boolean }).ok, true);

  const missingReaction = await fetch(
    `${base}/v1/bots/${encodeURIComponent(bot.id)}/messages/msg_missing/reaction`,
    {
      method: 'PUT',
      headers: authHeaders,
      body: reactionBody,
    },
  );
  const missingRaw = await missingReaction.text();
  assert.equal(missingReaction.status, 400, missingRaw);
  assert.equal((JSON.parse(missingRaw) as { error?: string }).error, 'message_not_found');
} finally {
  api.stop();
  fs.rmSync(root, { recursive: true, force: true });
}

console.log('gatewayHttpApi.ownerTraversal.test.ts: ok');
process.exit(0);
