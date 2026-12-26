import assert from 'node:assert/strict';
import {
  createReasoningContentCompatFetch,
  fillCurrentTurnToolCallReasoning,
  isChatCompletionsUrl,
  rewriteIncomingChatCompletionJson,
  rewriteIncomingSseText,
  rewriteOutgoingChatCompletionBody,
} from './reasoningContentCompat.js';

assert.equal(isChatCompletionsUrl('https://api.example.test/v1/chat/completions'), true);
assert.equal(isChatCompletionsUrl('https://api.example.test/v1/chat/completions?stream=true'), true);
assert.equal(isChatCompletionsUrl('https://api.example.test/v1/responses'), false);

const realThinking = 'I should call run_shell to check the time.';
const outgoing = rewriteOutgoingChatCompletionBody(JSON.stringify({
  model: 'deepseek-v4',
  messages: [
    { role: 'user', content: '几点了' },
    {
      role: 'assistant',
      content: null,
      reasoning: realThinking,
      tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'run_shell', arguments: '{}' } }],
    },
    { role: 'tool', tool_call_id: 'call_1', content: '14:00' },
  ],
  tools: [{ type: 'function', function: { name: 'run_shell' } }],
}));
const outgoingParsed = JSON.parse(outgoing) as {
  messages: Array<Record<string, unknown>>;
};
const assistant = outgoingParsed.messages[1];
assert.equal(assistant.reasoning_content, realThinking, 'outgoing uses reasoning_content with real text');
assert.equal('reasoning' in assistant, false, 'outgoing must not keep SDK field name reasoning');
assert.notEqual(assistant.reasoning_content, '', 'must not send empty reasoning_content');

const emptyOut = rewriteOutgoingChatCompletionBody(JSON.stringify({
  messages: [{ role: 'assistant', content: 'hi', reasoning: '' }],
}));
const emptyParsed = JSON.parse(emptyOut) as { messages: Array<Record<string, unknown>> };
assert.equal('reasoning' in emptyParsed.messages[0], false);
assert.equal('reasoning_content' in emptyParsed.messages[0], false, 'empty reasoning is dropped, not sent as empty string');

const already = rewriteOutgoingChatCompletionBody(JSON.stringify({
  messages: [{ role: 'assistant', content: null, reasoning: 'sdk', reasoning_content: 'kept-upstream' }],
}));
assert.equal(JSON.parse(already).messages[0].reasoning_content, 'kept-upstream');
assert.equal('reasoning' in JSON.parse(already).messages[0], false);

const incoming = rewriteIncomingChatCompletionJson({
  choices: [{
    delta: { reasoning_content: realThinking },
    message: { role: 'assistant', reasoning_content: realThinking, content: null },
  }],
}) as { choices: Array<{ delta: Record<string, unknown>; message: Record<string, unknown> }> };
assert.equal(incoming.choices[0].delta.reasoning, realThinking, 'stream delta aliases to reasoning for SDK');
assert.equal(incoming.choices[0].message.reasoning, realThinking, 'non-stream message aliases to reasoning');
assert.equal(incoming.choices[0].delta.reasoning_content, realThinking, 'keeps original field too');

// Message-only reasoning promoted onto delta for the agents stream collector.
const promoted = rewriteIncomingChatCompletionJson({
  choices: [{
    delta: { tool_calls: [{ index: 0 }] },
    message: { role: 'assistant', reasoning_content: realThinking, content: null },
  }],
}) as { choices: Array<{ delta: Record<string, unknown> }> };
assert.equal(promoted.choices[0].delta.reasoning, realThinking, 'message reasoning promoted onto delta');

const sse = rewriteIncomingSseText(
  `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'abc' } }] })}\n` +
  'data: [DONE]\n',
);
assert.match(sse.text, /"reasoning":"abc"/);
assert.equal(sse.reasoning, 'abc');
assert.match(sse.text, /data: \[DONE\]/);

const sseCrlf = rewriteIncomingSseText(
  `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'abc' } }] })}\r\n` +
  'data: [DONE]\r\n',
);
assert.match(sseCrlf.text, /"reasoning":"abc"/, 'CRLF stream delta aliases to reasoning');
assert.match(sseCrlf.text, /\r\n/, 'CRLF line endings are preserved');
assert.equal(sseCrlf.reasoning, 'abc');

// Current-turn tool-call fill uses real previous-stream reasoning only.
const msgs: Array<Record<string, unknown>> = [
  { role: 'user', content: '旧问题' },
  {
    role: 'assistant',
    content: null,
    tool_calls: [{ id: 'old', type: 'function', function: { name: 'run_shell', arguments: '{}' } }],
  },
  { role: 'tool', tool_call_id: 'old', content: 'done' },
  { role: 'user', content: '新问题' },
  {
    role: 'assistant',
    content: null,
    tool_calls: [{ id: 'new', type: 'function', function: { name: 'set_status', arguments: '{}' } }],
  },
  { role: 'tool', tool_call_id: 'new', content: 'ok' },
];
assert.equal(fillCurrentTurnToolCallReasoning(msgs, realThinking), true);
assert.equal('reasoning_content' in msgs[1], false, 'must not invent reasoning for prior-turn tool calls');
assert.equal(msgs[4].reasoning_content, realThinking, 'fills current-turn tool-call assistant only');
assert.equal(
  fillCurrentTurnToolCallReasoning(msgs, 'other'),
  false,
  'does not overwrite existing non-empty reasoning_content',
);

const filledOutgoing = rewriteOutgoingChatCompletionBody(
  JSON.stringify({
    messages: [
      { role: 'user', content: 'q' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'c1', type: 'function', function: { name: 'set_status', arguments: '{}' } }],
      },
      { role: 'tool', tool_call_id: 'c1', content: 'ok' },
    ],
  }),
  realThinking,
);
const filledParsed = JSON.parse(filledOutgoing) as { messages: Array<Record<string, unknown>> };
assert.equal(filledParsed.messages[1].reasoning_content, realThinking);
assert.equal('reasoning' in filledParsed.messages[1], false);

// Fetch integration: capture outgoing body + rewrite incoming SSE for the SDK field.
const captured: { body?: string } = {};
const fakeFetch: typeof fetch = async (_input, init) => {
  captured.body = typeof init?.body === 'string' ? init.body : undefined;
  const payload = `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: realThinking } }] })}\n\n`;
  return new Response(payload, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
};
const compat = createReasoningContentCompatFetch(fakeFetch);
const res = await compat('https://gateway.example.test/v1/chat/completions', {
  method: 'POST',
  body: JSON.stringify({
    messages: [{ role: 'assistant', content: null, reasoning: realThinking, tool_calls: [] }],
  }),
});
const sent = JSON.parse(captured.body ?? '{}') as { messages: Array<Record<string, unknown>> };
assert.equal(sent.messages[0].reasoning_content, realThinking);
assert.equal('reasoning' in sent.messages[0], false);
const text = await res.text();
assert.match(text, new RegExp(`"reasoning":"${realThinking.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));

// Second request in the same client: even if SDK forgot reasoning on the
// tool-call assistant, the shim still echoes the real previous-stream text.
const captured2: { body?: string } = {};
const fakeFetch2: typeof fetch = async (_input, init) => {
  captured2.body = typeof init?.body === 'string' ? init.body : undefined;
  return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
};
const compatLoop = createReasoningContentCompatFetch(async (input, init) => {
  // First call returns a stream with reasoning; second captures the follow-up body.
  if (!captured2.body && !(init?.body && String(init.body).includes('tool_call_id'))) {
    return fakeFetch(input, init);
  }
  return fakeFetch2(input, init);
});
const streamRes = await compatLoop('https://gateway.example.test/v1/chat/completions', {
  method: 'POST',
  body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
});
await streamRes.text(); // consume so stream reasoning is finalized
await compatLoop('https://gateway.example.test/v1/chat/completions', {
  method: 'POST',
  body: JSON.stringify({
    messages: [
      { role: 'user', content: 'hi' },
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'c1', type: 'function', function: { name: 'set_status', arguments: '{}' } }],
      },
      { role: 'tool', tool_call_id: 'c1', content: 'ok' },
    ],
  }),
});
const loopSent = JSON.parse(captured2.body ?? '{}') as { messages: Array<Record<string, unknown>> };
assert.equal(
  loopSent.messages[1].reasoning_content,
  realThinking,
  'tool-loop follow-up reattaches real stream reasoning_content',
);

// text/plain SSE still rewritten / normalized for the SDK.
const plainFetch = createReasoningContentCompatFetch(async () => {
  const payload = `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'xyz' } }] })}\n\n`;
  return new Response(payload, { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } });
});
const plainRes = await plainFetch('https://gateway.example.test/v1/chat/completions', {
  method: 'POST',
  body: '{}',
});
assert.match(plainRes.headers.get('content-type') ?? '', /text\/event-stream/);
assert.match(await plainRes.text(), /"reasoning":"xyz"/);

// Non-chat-completions path must not rewrite.
const passthroughBody = JSON.stringify({ messages: [{ role: 'assistant', reasoning: 'x' }] });
let seenInit: RequestInit | undefined;
const passthrough = createReasoningContentCompatFetch(async (_i, init) => {
  seenInit = init;
  return new Response('{}', { headers: { 'content-type': 'application/json' } });
});
await passthrough('https://gateway.example.test/v1/responses', { method: 'POST', body: passthroughBody });
assert.equal(seenInit?.body, passthroughBody, 'responses API body untouched');

console.log('reasoningContentCompat.test.ts: ok');
