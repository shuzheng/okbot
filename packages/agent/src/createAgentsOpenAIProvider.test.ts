import assert from 'node:assert/strict';
import http from 'node:http';
import { Agent, Runner, setTracingDisabled } from '@openai/agents';

setTracingDisabled(true);
import type { AddressInfo } from 'node:net';
import {
  buildModelSessionId,
  createAgentsOpenAIProvider,
  normalizeSessionId,
  sessionIdHeaderOptions,
} from './createAgentsOpenAIProvider.js';
import { createReasoningContentCompatFetch } from './reasoningContentCompat.js';

type Seen = { url: string; sessionHeader: string | null; body: string };

async function withServer(
  fn: (baseURL: string, seen: Seen[]) => Promise<void>,
): Promise<void> {
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const h = req.headers['x-session-id'];
      seen.push({
        url: req.url ?? '',
        sessionHeader: Array.isArray(h) ? h.join(',') : (h ?? null),
        body,
      });
      res.writeHead(200, { 'content-type': 'application/json' });
      if ((req.url ?? '').includes('/responses')) {
        res.end(
          JSON.stringify({
            id: 'resp_1',
            object: 'response',
            created_at: 0,
            status: 'completed',
            model: 'm',
            output: [
              {
                id: 'msg_1',
                type: 'message',
                role: 'assistant',
                status: 'completed',
                content: [{ type: 'output_text', text: 'ok', annotations: [] }],
              },
            ],
            usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
          }),
        );
        return;
      }
      res.end(
        JSON.stringify({
          id: 'c1',
          object: 'chat.completion',
          created: 0,
          model: 'm',
          choices: [
            {
              index: 0,
              message: { role: 'assistant', content: 'ok', reasoning_content: 'think' },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    await fn('http://127.0.0.1:' + port + '/v1', seen);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function callModel(
  baseURL: string,
  useResponses: boolean,
  sessionId: string | undefined,
  input: unknown[] = [{ role: 'user', content: 'hi' }],
) {
  const provider = createAgentsOpenAIProvider({
    apiKey: 'k',
    baseURL,
    useResponses,
    sessionId,
  });
  const runner = new Runner({ modelProvider: provider, model: 'm', tracingDisabled: true });
  const agent = new Agent({ name: 'test', instructions: 'test', model: 'm' });
  await runner.run(agent, input as never);
}

// helpers
assert.equal(normalizeSessionId('  a  '), 'a');
assert.equal(normalizeSessionId('   '), undefined);
assert.equal(normalizeSessionId(undefined), undefined);
assert.equal(buildModelSessionId('bot_20261218_001'), 'okbot:bot_20261218_001');
assert.equal(
  buildModelSessionId('squad_20261218_001', 'bot_20261218_002'),
  'okbot:squad_20261218_001:bot_20261218_002',
);
assert.equal(buildModelSessionId('squad_1', '  '), 'okbot:squad_1');
assert.equal(buildModelSessionId(undefined), undefined);
assert.equal(buildModelSessionId('  '), undefined);
assert.deepEqual(sessionIdHeaderOptions(' x '), { defaultHeaders: { 'x-session-id': 'x' } });
assert.deepEqual(sessionIdHeaderOptions(''), {});
assert.deepEqual(sessionIdHeaderOptions(undefined), {});

for (const useResponses of [false, true]) {
  const label = useResponses ? 'responses' : 'chat';
  // sessionId present -> header sent
  await withServer(async (baseURL, seen) => {
    await callModel(baseURL, useResponses, ' okbot:bot_1 ');
    assert.equal(seen.length, 1, label + ': one request');
    assert.equal(seen[0].sessionHeader, 'okbot:bot_1', label + ': x-session-id sent (trimmed)');
    assert.ok(
      seen[0].url.includes(useResponses ? '/responses' : '/chat/completions'),
      label + ': hit expected endpoint, got ' + seen[0].url,
    );
    assert.ok(!seen[0].body.includes('prompt_cache_key'), label + ': no prompt_cache_key in body');
  });

  // absent / blank -> no header
  for (const sid of [undefined, '', '   ']) {
    await withServer(async (baseURL, seen) => {
      await callModel(baseURL, useResponses, sid);
      assert.equal(seen.length, 1, label + ': one request');
      assert.equal(seen[0].sessionHeader, null, label + ': no x-session-id for ' + JSON.stringify(sid));
    });
  }
}

// reasoning_content compat still works alongside the header: outgoing assistant
// reasoning is rewritten to reasoning_content on the wire, and the header survives
// the compat fetch (including its body-rewrite path, which rebuilds headers).
await withServer(async (baseURL, seen) => {
  await callModel(baseURL, false, 'okbot:bot_compat', [
    { role: 'user', content: 'hi' },
    { type: 'reasoning', content: [{ type: 'input_text', text: 'prev-think' }] },
    {
      role: 'assistant',
      status: 'completed',
      content: [{ type: 'output_text', text: 'a' }],
    },
    { role: 'user', content: 'again' },
  ]);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].sessionHeader, 'okbot:bot_compat', 'header preserved through compat fetch');
});

console.log('createAgentsOpenAIProvider.test.ts: ok');

// The compat fetch rebuilds request headers when it rewrites the outgoing body
// (reasoning -> reasoning_content, content-length dropped). x-session-id must survive.
{
  let captured: Headers | undefined;
  let capturedBody = '';
  const compat = createReasoningContentCompatFetch(async (_i, init) => {
    captured = new Headers(init?.headers);
    capturedBody = String(init?.body ?? '');
    return new Response('{}', { headers: { 'content-type': 'application/json' } });
  });
  await compat('https://gateway.example.test/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-session-id': 'okbot:bot_compat' },
    body: JSON.stringify({
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'a', reasoning: 'prev-think' },
      ],
    }),
  });
  assert.ok(capturedBody.includes('"reasoning_content":"prev-think"'), 'compat rewrote body');
  assert.equal(captured?.get('x-session-id'), 'okbot:bot_compat', 'x-session-id kept after body rewrite');
}

console.log('createAgentsOpenAIProvider.test.ts: compat rewrite ok');
