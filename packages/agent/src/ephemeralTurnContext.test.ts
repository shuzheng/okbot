import assert from 'node:assert/strict';
import type { AgentInputItem } from '@openai/agents';
import {
  appendEphemeralTurnContextToModelInput,
  buildEphemeralTurnContextItem,
  buildEphemeralTurnContextText,
  isEphemeralTurnContextItem,
  getSessionEphemeralTail,
  setSessionEphemeralTail,
} from './ephemeralTurnContext.ts';
import { VISION_TURN_INSTRUCTION } from './visionTurnPrompt.ts';

{
  const text = buildEphemeralTurnContextText({
    onboardingGuide: '引导步骤',
    hasVisionInput: true,
    memoriesText: '- [m1] 喜欢中文',
    sessionSummary: '旧摘要',
    taskProgressText: '## 当前任务\n- [待做] 写报告',
    resumeContextText: '恢复说明',
  });
  assert.ok(text.includes('引导步骤'));
  assert.ok(text.includes(VISION_TURN_INSTRUCTION));
  assert.ok(text.includes('## 记忆'));
  assert.ok(text.includes('喜欢中文'));
  assert.ok(text.includes('交接'));
  assert.ok(text.includes('[待做]'));
  assert.ok(text.includes('强制（未完成任务）'));
  assert.ok(text.includes('恢复说明'));
  // Order: onboarding → vision → memories → handoff → tasks → resume
  const iOn = text.indexOf('引导步骤');
  const iVis = text.indexOf(VISION_TURN_INSTRUCTION);
  const iMem = text.indexOf('## 记忆');
  const iSum = text.indexOf('交接');
  const iTask = text.indexOf('[待做]');
  const iResume = text.indexOf('恢复说明');
  assert.ok(iOn < iVis && iVis < iMem && iMem < iSum && iSum < iTask && iTask < iResume);
}

{
  const empty = buildEphemeralTurnContextText({});
  assert.equal(empty, '');
}

{
  const user: AgentInputItem = { role: 'user', content: 'quoted body' } as AgentInputItem;
  const toolResult = { type: 'function_call_result', output: 'pong' } as unknown as AgentInputItem;
  const input = [user, toolResult];
  const out = appendEphemeralTurnContextToModelInput(input, '## 记忆\n\n- pin');
  assert.ok(Array.isArray(out));
  assert.notEqual(out, input, 'new array so the SDK input is not mutated');
  assert.equal((out as AgentInputItem[]).length, 3);
  assert.equal((out as AgentInputItem[])[0], user);
  assert.equal((user as { content: string }).content, 'quoted body');
  // Tool continuation: ephemeral goes right after the real user message, before tool items.
  const tail = (out as AgentInputItem[])[1] as { role: string; content: string };
  assert.equal(tail.role, 'user');
  assert.equal((out as AgentInputItem[])[2], toolResult);
  assert.ok(tail.content.includes('## 记忆'));
  assert.ok(tail.content.includes('非用户输入'));
  assert.equal(input.length, 2);
}

{
  const session = {};
  setSessionEphemeralTail(session, '  尾部  ');
  assert.equal(getSessionEphemeralTail(session), '尾部');
  setSessionEphemeralTail(session, '   ');
  assert.equal(getSessionEphemeralTail(session), '');
}

{
  // Chat Completions tool continuation: [user, assistant(tool_calls), tool] -> ephemeral after user.
  const input = [
    { role: 'system', content: 'SYS' },
    { role: 'user', content: 'TURN1' },
    { role: 'assistant', content: 'ok' },
    { role: 'user', content: 'TURN2' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'ping', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'call_1', content: 'pong' },
  ] as unknown as AgentInputItem[];
  const out = appendEphemeralTurnContextToModelInput(input, 'mem') as Array<Record<string, unknown>>;
  assert.deepEqual(
    out.map((m) => m.role),
    ['system', 'user', 'assistant', 'user', 'user', 'assistant', 'tool'],
  );
  assert.equal(out[3].content, 'TURN2');
  assert.ok(isEphemeralTurnContextItem(out[4]));
  assert.equal(out[6].content, 'pong');
  assert.equal(input.length, 6, 'input not mutated');
}

{
  // Responses shapes: type message role user, function_call, function_call_output.
  const input = [
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'TURN2' }] },
    { type: 'function_call', call_id: 'call_1', name: 'ping', arguments: '{}' },
    { type: 'function_call_output', call_id: 'call_1', output: 'pong' },
  ] as unknown as AgentInputItem[];
  const out = appendEphemeralTurnContextToModelInput(input, 'mem') as Array<Record<string, unknown>>;
  assert.equal(out.length, 4);
  assert.equal(out[0], input[0]);
  assert.ok(isEphemeralTurnContextItem(out[1]));
  assert.equal(out[2].type, 'function_call');
  assert.equal(out[3].type, 'function_call_output');
}

{
  // Fresh turn ends with the ephemeral item.
  const input = [{ role: 'user', content: 'TURN1' }] as unknown as AgentInputItem[];
  const out = appendEphemeralTurnContextToModelInput(input, 'mem') as Array<Record<string, unknown>>;
  assert.equal(out.length, 2);
  assert.ok(isEphemeralTurnContextItem(out[1]));
  const str = appendEphemeralTurnContextToModelInput('hello', 'mem') as Array<Record<string, unknown>>;
  assert.equal(str.length, 2);
  assert.equal(str[0].content, 'hello');
  assert.ok(isEphemeralTurnContextItem(str[1]));
}

{
  // No user item at all: fall back to appending at the end.
  const input = [
    { role: 'system', content: 'SYS' },
    { type: 'function_call', call_id: 'c', name: 'ping', arguments: '{}' },
  ] as unknown as AgentInputItem[];
  const out = appendEphemeralTurnContextToModelInput(input, 'mem') as Array<Record<string, unknown>>;
  assert.equal(out.length, 3);
  assert.ok(isEphemeralTurnContextItem(out[2]));
}

{
  // An already-present ephemeral item is not mistaken for the real user message.
  const eph = buildEphemeralTurnContextItem('old');
  const input = [
    { role: 'user', content: 'TURN2' },
    eph,
    { role: 'tool', tool_call_id: 'c', content: 'pong' },
  ] as unknown as AgentInputItem[];
  const out = appendEphemeralTurnContextToModelInput(input, 'mem') as Array<Record<string, unknown>>;
  assert.equal(out[0].content, 'TURN2');
  assert.ok(isEphemeralTurnContextItem(out[1]));
  assert.ok(String(out[1].content).includes('mem'));
  assert.equal(isEphemeralTurnContextItem({ role: 'user', content: 'TURN2' }), false);
  assert.equal(
    isEphemeralTurnContextItem({ type: 'message', role: 'user', content: [{ type: 'input_text', text: eph.content }] }),
    true,
  );
}

{
  const queue = '## 当前任务\n- [待做] 写报告';
  assert.ok(buildEphemeralTurnContextText({ taskProgressText: queue }).includes('强制（未完成任务）'));
  assert.ok(
    buildEphemeralTurnContextText({ taskProgressText: queue, taskProgressToolEnabled: true }).includes(
      '强制（未完成任务）',
    ),
  );
  const off = buildEphemeralTurnContextText({ taskProgressText: queue, taskProgressToolEnabled: false });
  assert.ok(off.includes('[待做]'), 'task list itself stays');
  assert.ok(!off.includes('强制（未完成任务）'), 'sync rule omitted when manage_task_progress is disabled');
}

console.log('ephemeralTurnContext.test.ts: ok');

