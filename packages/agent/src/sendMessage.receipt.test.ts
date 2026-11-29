/**
 * send_message tool receipt must match whether the host actually emits a text bubble.
 * When a reaction is set, the host drops content that is the same emoji or emoji-only.
 */
import assert from 'node:assert/strict';
import { DEFAULT_TOOL_PREFERENCES, DEFAULT_SECURITY } from '@okbot/shared';
import { buildTools } from './tools.js';

async function invokeTool(
  tool: { invoke: (...args: any[]) => Promise<unknown> },
  args: Record<string, unknown>,
): Promise<string> {
  const runContext = { context: {}, usage: {} };
  const out = await tool.invoke(runContext, JSON.stringify(args));
  return String(out);
}

const prefsOn = {
  ...DEFAULT_TOOL_PREFERENCES,
  send_message: { enabled: true, approval: 'allow' as const },
};

function sendTool(
  emit: (input: unknown) => Promise<void> | void = async () => {},
) {
  const tools = buildTools(prefsOn, DEFAULT_SECURITY, undefined, {
    emitAssistantMessage: emit,
  });
  const t = tools.find((x) => (x as { name?: string }).name === 'send_message') as
    | { invoke: (...args: any[]) => Promise<unknown> }
    | undefined;
  assert.ok(t, 'send_message must be registered');
  return t;
}

{
  const calls: unknown[] = [];
  const out = await invokeTool(sendTool(async (input) => { calls.push(input); }), {
    reactToMessageId: 'msg_user_1',
    emoji: '👍',
    content: '🎉✨',
  });
  assert.equal(calls.length, 1);
  assert.match(out, /已在用户气泡上回应 👍/);
  assert.equal(
    out.includes('并已回复消息'),
    false,
    'must not claim a text bubble when content is emoji-only and differs from the reaction',
  );
}

{
  const tool = sendTool(async () => {});
  const same = await invokeTool(tool, {
    reactToMessageId: 'msg_user_1',
    emoji: '👍',
    content: '👍',
  });
  assert.match(same, /已在用户气泡上回应 👍/);
  assert.equal(same.includes('并已回复消息'), false, 'same-emoji content is dropped by host');

  const prose = await invokeTool(tool, {
    reactToMessageId: 'msg_user_1',
    emoji: '👍',
    content: '收到，下一步开始调研。',
  });
  assert.match(prose, /已在用户气泡上回应 👍/);
  assert.match(prose, /并已回复消息/);

  const reactionOnly = await invokeTool(tool, {
    reactToMessageId: 'msg_user_1',
    emoji: '👍',
  });
  assert.equal(reactionOnly, '已在用户气泡上回应 👍。');

  const cleared = await invokeTool(tool, {
    reactToMessageId: 'msg_user_1',
    emoji: '',
    content: '🎉✨',
  });
  assert.match(cleared, /已清除该气泡上的表情回应/);
  assert.match(
    cleared,
    /并已回复消息/,
    'clearing a reaction does not drop emoji-only content; host still emits the bubble',
  );
}

console.log('sendMessage.receipt.test.ts: ok');
