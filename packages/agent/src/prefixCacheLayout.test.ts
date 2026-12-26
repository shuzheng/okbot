import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Agent, Runner, tool, setTracingDisabled } from '@openai/agents';
import type { AgentInputItem } from '@openai/agents';
import { z } from 'zod';
import { createAgentsOpenAIProvider } from './createAgentsOpenAIProvider.js';
import { buildRunOpts } from './hitl.js';
import { OkbotFileSession } from './session/OkbotFileSession.js';
import { quoteSessionInputCallback } from './quoteContext.js';
import {
  appendEphemeralTurnContextToModelInput,
  buildEphemeralTurnContextItem,
  isEphemeralTurnContextItem,
} from './ephemeralTurnContext.ts';
import { rewriteOutgoingChatCompletionBody } from './reasoningContentCompat.ts';

setTracingDisabled(true);

const MARK = '以下为本轮系统附加上下文';
function idx3Of(items: Array<Record<string, unknown>>): number {
  return items.findIndex((m) => m.role === 'user' && textOf(m).includes('TURN3'));
}

type Disk = Record<string, unknown>[];

function memoryStore(disk: Disk) {
  const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
  return {
    getSessionId: () => 's',
    readItems: () => clone(disk),
    appendItems: (items: unknown[]) => {
      disk.push(...clone(items as Disk));
    },
    popItem: () => disk.pop(),
    clearItems: () => {
      disk.length = 0;
    },
    replaceItems: (items: unknown[]) => {
      disk.length = 0;
      disk.push(...clone(items as Disk));
    },
  };
}

type Seen = { messages?: Array<Record<string, unknown>>; input?: Array<Record<string, unknown>> };

function itemsOf(body: Seen, useResponses: boolean): Array<Record<string, unknown>> {
  const items = useResponses ? body.input : body.messages;
  assert.ok(Array.isArray(items), 'request has an item list');
  return items!;
}

function textOf(item: Record<string, unknown>): string {
  const c = item.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) {
    return c
      .map((p) => (p && typeof p === 'object' && typeof (p as { text?: unknown }).text === 'string' ? (p as { text: string }).text : ''))
      .join('');
  }
  if (typeof item.output === 'string') return item.output;
  return JSON.stringify(item);
}

async function withServer(
  useResponses: boolean,
  fn: (baseURL: string, seen: Seen[]) => Promise<void>,
): Promise<void> {
  const seen: Seen[] = [];
  let toolIssued = false;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const parsed = JSON.parse(body) as Seen;
      seen.push(parsed);
      const wantTool = !toolIssued && body.includes('TURN2') && !body.includes('pong');
      if (wantTool) toolIssued = true;
      res.writeHead(200, { 'content-type': 'application/json' });
      if (useResponses) {
        res.end(
          JSON.stringify({
            id: 'resp_1',
            object: 'response',
            created_at: 0,
            status: 'completed',
            model: 'm',
            output: wantTool
              ? [{ id: 'fc_1', type: 'function_call', call_id: 'call_1', name: 'ping', arguments: '{}', status: 'completed' }]
              : [{ id: 'msg_1', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'reply', annotations: [] }] }],
            usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
          }),
        );
        return;
      }
      res.end(
        JSON.stringify({
          id: 'c',
          object: 'chat.completion',
          created: 0,
          model: 'm',
          choices: [
            wantTool
              ? { index: 0, message: { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'ping', arguments: '{}' } }] }, finish_reason: 'tool_calls' }
              : { index: 0, message: { role: 'assistant', content: 'reply' }, finish_reason: 'stop' },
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

const ping = tool({
  name: 'ping',
  description: 'ping',
  parameters: z.object({}),
  execute: async () => 'pong',
});

for (const useResponses of [false, true]) {
  const label = useResponses ? 'responses' : 'chat';
  await withServer(useResponses, async (baseURL, seen) => {
    const disk: Disk = [];
    const store = memoryStore(disk);

    async function turn(userText: string, memories: string, quote?: string) {
      disk.push({ role: 'user', content: userText });
      const session = new OkbotFileSession(store);
      const provider = createAgentsOpenAIProvider({
        apiKey: 'k',
        baseURL,
        useResponses,
        session,
      });
      const agent = new Agent({ name: 't', instructions: 'SYS', model: 'm', tools: [ping] });
      const runner = new Runner({ modelProvider: provider, model: 'm' });
      const opts = buildRunOpts({
        session,
        memoriesText: memories,
        sessionInputCallback: quote ? quoteSessionInputCallback(quote) : undefined,
      });
      await runner.run(agent, userText, { ...opts, stream: false });
    }

    await turn('TURN1 hello', '- mem A');
    await turn('TURN2 world', '- mem B', 'TURN2 quoted world');
    await turn('TURN3 next', '- mem C');

    assert.equal(seen.length, 4, label + ': turn1, turn2, turn2 tool follow-up, turn3');
    const r0 = itemsOf(seen[0], useResponses);
    const r1 = itemsOf(seen[1], useResponses);
    const r2 = itemsOf(seen[2], useResponses);

    const turn1User = r0.find((m) => m.role === 'user' && textOf(m).includes('TURN1 hello'));
    assert.ok(turn1User, label + ': turn1 user present');
    assert.equal(textOf(turn1User!), 'TURN1 hello', label + ': turn1 user has no suffix');
    assert.ok(textOf(r0[r0.length - 1]).includes(MARK), label + ': turn1 ends with ephemeral');
    assert.ok(textOf(r0[r0.length - 1]).includes('mem A'), label + ': turn1 ephemeral memories');

    const prevOnTurn2 = r1.find((m) => m.role === 'user' && textOf(m).includes('TURN1 hello'));
    assert.deepEqual(prevOnTurn2, turn1User, label + ': previous user message identical next turn');
    const turn2User = r1.find((m) => m.role === 'user' && textOf(m).includes('TURN2'));
    assert.ok(turn2User, label + ': turn2 user present');
    assert.equal(textOf(turn2User!), 'TURN2 quoted world', label + ': quote enrichment kept, no ephemeral suffix');
    assert.ok(textOf(r1[r1.length - 1]).includes('mem B'), label + ': turn2 ends with ephemeral');
    assert.equal(r1.filter((m) => textOf(m).includes(MARK)).length, 1, label + ': one ephemeral item');

    const last2 = r2[r2.length - 1];
    assert.ok(JSON.stringify(last2).includes('pong'), label + ': tool follow-up ends with the tool result, got ' + JSON.stringify(last2));
    assert.ok(!isEphemeralTurnContextItem(last2), label + ': no trailing ephemeral user item after tool');
    const idx2 = r2.findIndex((m) => m.role === 'user' && textOf(m).includes('TURN2'));
    assert.ok(idx2 >= 0);
    assert.ok(isEphemeralTurnContextItem(r2[idx2 + 1]), label + ': ephemeral sits right after the current user message');
    assert.ok(textOf(r2[idx2 + 1]).includes('mem B'), label + ': tool follow-up ephemeral memories');
    assert.ok(r2.length > idx2 + 3, label + ': tool call and result follow the ephemeral item');
    // Intra-turn prefix: the tool follow-up starts with exactly the first turn-2 request.
    assert.deepEqual(r2.slice(0, r1.length), r1, label + ': intra-turn prefix identical across tool steps');
    const seq = r2.slice(idx2).map((m) => (m.role ? String(m.role) : String(m.type)));
    assert.ok(!seq.slice(2).includes('user'), label + ': user -> ephemeral -> assistant(tool_calls) -> tool, got ' + seq.join(','));
    assert.equal(r2.filter((m) => textOf(m).includes(MARK)).length, 1, label + ': tool follow-up has one ephemeral item');
    const turn2UserAgain = r2.find((m) => m.role === 'user' && textOf(m).includes('TURN2'));
    assert.deepEqual(turn2UserAgain, turn2User, label + ': current user unchanged inside tool loop');

    const stored = JSON.stringify(disk);
    assert.ok(!stored.includes(MARK), label + ': ephemeral not in session');
    assert.ok(!stored.includes('mem A') && !stored.includes('mem B'), label + ': memories not in session');
    const r3 = itemsOf(seen[3], useResponses);
    const turn2OnTurn3 = r3.filter((m) => m.role === 'user' && textOf(m).includes('TURN2'));
    assert.equal(turn2OnTurn3.length, 1, label + ': turn3 replays user(TURN2) once');
    assert.equal(textOf(turn2OnTurn3[0]), 'TURN2 world', label + ': turn N+1 replays user(N) cleanly');
    assert.ok(!textOf(turn2OnTurn3[0]).includes(MARK), label + ': replayed user(N) has no ephemeral item');
    assert.ok(!JSON.stringify(r3.slice(0, idx3Of(r3))).includes('mem B'), label + ': turn2 ephemeral not replayed');
    assert.equal(r3.filter((m) => textOf(m).includes(MARK)).length, 1, label + ': turn3 has one ephemeral item');
    assert.ok(textOf(r3[r3.length - 1]).includes('mem C'), label + ': turn3 ends with its own ephemeral');
    const idx3 = r3.findIndex((m) => m.role === 'user' && textOf(m).includes('TURN3'));
    assert.equal(idx3, r3.length - 2, label + ': turn3 ephemeral directly follows user(TURN3)');

    assert.equal(disk.filter((it) => it.role === 'user').length, 3, label + ': each user turn stored once');
    assert.equal(disk.filter((it) => it.role === 'user' && it.content === 'TURN1 hello').length, 1);
    assert.equal(disk.filter((it) => it.role === 'user' && it.content === 'TURN2 world').length, 1, label + ': quote text not persisted');
    assert.equal(disk.filter((it) => it.role === 'user' && it.content === 'TURN3 next').length, 1);
  });
}

// Combined: ephemeral insertion + reasoning_content backfill on a tool continuation.
{
  const continuation = [
    { role: 'system', content: 'SYS' },
    { role: 'user', content: 'TURN1' },
    { role: 'assistant', content: 'ok' },
    { role: 'user', content: 'TURN2' },
    {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'ping', arguments: '{}' } }],
    },
    { role: 'tool', tool_call_id: 'call_1', content: 'pong' },
  ];
  const withEph = appendEphemeralTurnContextToModelInput(
    continuation as unknown as AgentInputItem[],
    '## 记忆\n\n- mem B',
  ) as Array<Record<string, unknown>>;
  const rewritten = JSON.parse(
    rewriteOutgoingChatCompletionBody(JSON.stringify({ model: 'm', messages: withEph }), 'deep thinking'),
  ) as { messages: Array<Record<string, unknown>> };
  const msgs = rewritten.messages;
  const roles = msgs.map((m) => m.role);
  assert.deepEqual(roles, ['system', 'user', 'assistant', 'user', 'user', 'assistant', 'tool']);
  assert.equal(msgs[3].content, 'TURN2');
  assert.ok(isEphemeralTurnContextItem(msgs[4]), 'ephemeral sits right after the real user message');
  const toolCallAssistant = msgs[5];
  assert.ok(Array.isArray(toolCallAssistant.tool_calls));
  assert.equal(toolCallAssistant.reasoning_content, 'deep thinking', 'reasoning_content backfilled on tool continuation');
  assert.equal(msgs[6].role, 'tool');
  assert.equal(msgs[msgs.length - 1].role, 'tool', 'sequence ends with tool, no trailing user');
  assert.ok(!isEphemeralTurnContextItem(msgs[msgs.length - 1]));

  // Defense in depth: even if an ephemeral user item were trailing, it is ignored as turn boundary.
  const trailing = [...continuation, buildEphemeralTurnContextItem('mem B')];
  const rewrittenTrailing = JSON.parse(
    rewriteOutgoingChatCompletionBody(JSON.stringify({ model: 'm', messages: trailing }), 'deep thinking'),
  ) as { messages: Array<Record<string, unknown>> };
  assert.equal(
    rewrittenTrailing.messages[4].reasoning_content,
    'deep thinking',
    'trailing ephemeral user item does not block backfill',
  );

  // Previous turn's assistant without tool_calls is untouched; earlier tool-call assistant before TURN2 stays untouched.
  const earlier = [
    { role: 'user', content: 'TURN1' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c0', type: 'function', function: { name: 'ping', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'c0', content: 'pong' },
    { role: 'assistant', content: 'done' },
    { role: 'user', content: 'TURN2' },
  ];
  const earlierOut = appendEphemeralTurnContextToModelInput(
    earlier as unknown as AgentInputItem[],
    'mem',
  ) as unknown[];
  const earlierRewritten = JSON.parse(
    rewriteOutgoingChatCompletionBody(JSON.stringify({ messages: earlierOut }), 'deep thinking'),
  ) as { messages: Array<Record<string, unknown>> };
  assert.equal('reasoning_content' in earlierRewritten.messages[1], false, 'previous turn not backfilled');
}

console.log('prefixCacheLayout.test.ts: ok');

