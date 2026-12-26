/**
 * set_status placeholder reducer: set/update same slot, replace on real reply, clear on abort.
 */
import assert from 'node:assert/strict';
import {
  displayAssistantStatus,
  formatStatusElapsedSuffix,
  msUntilNextStatusElapsedChange,
  reduceAssistantStatusPlaceholders,
  statusElapsedWholeMinutes,
  type AssistantStatusPlaceholder,
} from './assistantStatusPlaceholder';

/** Fixed desktop clock so `startedAt` is deterministic in assertions. */
let clock = 1_000_000;

function apply(
  prev: Record<string, AssistantStatusPlaceholder>,
  event: Parameters<typeof reduceAssistantStatusPlaceholders>[1],
) {
  return reduceAssistantStatusPlaceholders(prev, event, clock);
}

let state: Record<string, AssistantStatusPlaceholder> = {};

// set
state = apply(state, {
  type: 'assistant_status',
  botId: 'bot-1',
  messageId: 'msg-a',
  status: '正在对比两家餐厅',
  runId: 'run-1',
});
assert.deepEqual(state['bot-1'], {
  messageId: 'msg-a',
  status: '正在对比两家餐厅',
  runId: 'run-1',
  startedAt: 1_000_000,
});

// update same placeholder (do not stack)
state = apply(state, {
  type: 'assistant_status',
  botId: 'bot-1',
  messageId: 'msg-a',
  status: '正在查询今晚 7 点空位',
  runId: 'run-1',
});
assert.equal(Object.keys(state).length, 1);
assert.equal(state['bot-1']?.status, '正在查询今晚 7 点空位');
assert.equal(state['bot-1']?.messageId, 'msg-a');

// other owner is independent
state = apply(state, {
  type: 'assistant_status',
  botId: 'bot-2',
  messageId: 'msg-b',
  status: '正在搜索',
  runId: 'run-2',
});
assert.equal(state['bot-1']?.status, '正在查询今晚 7 点空位');
assert.equal(state['bot-2']?.status, '正在搜索');

// real assistant_message replaces (clears) placeholder
state = apply(state, {
  type: 'assistant_message',
  botId: 'bot-1',
  messageId: 'msg-a',
  hasVisibleReply: true,
  runId: 'run-1',
});
assert.equal(state['bot-1'], undefined);
assert.equal(state['bot-2']?.status, '正在搜索');

// think-only / empty assistant_message does not clear
state = apply(state, {
  type: 'assistant_status',
  botId: 'bot-1',
  messageId: 'msg-c',
  status: '正在整理结果',
  runId: 'run-3',
});
const before = state['bot-1'];
state = apply(state, {
  type: 'assistant_message',
  botId: 'bot-1',
  messageId: 'msg-c',
  hasVisibleReply: false,
  runId: 'run-3',
});
assert.deepEqual(state['bot-1'], before);

// done with a real reply clears
state = apply(state, {
  type: 'done',
  botId: 'bot-1',
  messageId: 'msg-c',
  hasVisibleReply: true,
  runId: 'run-3',
});
assert.equal(state['bot-1'], undefined);

// abort / empty done clears leftover placeholder
state = apply(state, {
  type: 'assistant_status',
  botId: 'bot-2',
  messageId: 'msg-d',
  status: '正在查询今晚 7 点空位',
  runId: 'run-4',
});
state = apply(state, {
  type: 'done',
  botId: 'bot-2',
  messageId: 'msg-d',
  runId: 'run-4',
});
assert.equal(state['bot-2'], undefined);

state = apply(state, {
  type: 'assistant_status',
  botId: 'bot-2',
  messageId: 'msg-e',
  status: '正在对比两家餐厅',
  runId: 'run-5',
});
state = apply(state, {
  type: 'assistant_status',
  botId: 'bot-2',
  messageId: 'msg-e',
  status: '',
  runId: 'run-5',
});
assert.equal(state['bot-2'], undefined);

// error clears
state = apply(state, {
  type: 'assistant_status',
  botId: 'bot-3',
  messageId: 'msg-f',
  status: '正在搜索',
  runId: 'run-6',
});
state = apply(state, {
  type: 'error',
  botId: 'bot-3',
  messageId: 'msg-f',
  runId: 'run-6',
});
assert.equal(state['bot-3'], undefined);

// mismatched runId does not clear another in-flight placeholder
state = apply(state, {
  type: 'assistant_status',
  botId: 'bot-1',
  messageId: 'msg-g',
  status: '正在对比两家餐厅',
  runId: 'run-keep',
});
state = apply(state, {
  type: 'done',
  botId: 'bot-1',
  messageId: 'msg-other',
  runId: 'run-other',
});
assert.equal(state['bot-1']?.status, '正在对比两家餐厅');

// aborted done (soft-steer / Stop) does not clear — keep showing while busy
state = apply(state, {
  type: 'done',
  botId: 'bot-1',
  messageId: 'msg-g',
  runId: 'run-keep',
  aborted: true,
});
assert.equal(state['bot-1']?.status, '正在对比两家餐厅');

// late empty status / done / visible flush from the aborted run must not
// wipe a placeholder already updated by the replacement run
state = apply({}, {
  type: 'assistant_status',
  botId: 'bot-1',
  messageId: 'msg-new',
  status: '正在核对新路径与远程地址',
  runId: 'run-new',
  latestRunId: 'run-new',
});
state = apply(state, {
  type: 'assistant_status',
  botId: 'bot-1',
  messageId: 'msg-old',
  status: '',
  runId: 'run-old',
  latestRunId: 'run-new',
});
assert.equal(state['bot-1']?.status, '正在核对新路径与远程地址');
state = apply(state, {
  type: 'done',
  botId: 'bot-1',
  messageId: 'msg-old',
  runId: 'run-old',
  aborted: true,
  latestRunId: 'run-new',
});
assert.equal(state['bot-1']?.status, '正在核对新路径与远程地址');
state = apply(state, {
  type: 'assistant_message',
  botId: 'bot-1',
  messageId: 'msg-old-flush',
  hasVisibleReply: true,
  runId: 'run-old',
  latestRunId: 'run-new',
});
assert.equal(state['bot-1']?.status, '正在核对新路径与远程地址');

// leftover old-run placeholder is replaced when the new run actually replies
state = apply({}, {
  type: 'assistant_status',
  botId: 'bot-1',
  messageId: 'msg-old-kept',
  status: '正在浏览这个仓库',
  runId: 'run-old',
  latestRunId: 'run-new',
});
state = apply(state, {
  type: 'assistant_message',
  botId: 'bot-1',
  messageId: 'msg-new-reply',
  hasVisibleReply: true,
  runId: 'run-new',
  latestRunId: 'run-new',
});
assert.equal(state['bot-1'], undefined);

// a new set_status without runId must not inherit the aborted run's id
state = apply({}, {
  type: 'assistant_status',
  botId: 'bot-1',
  messageId: 'msg-old-2',
  status: '正在浏览这个仓库',
  runId: 'run-old',
});
state = apply(state, {
  type: 'assistant_status',
  botId: 'bot-1',
  messageId: 'msg-new-2',
  status: '正在核对新路径',
  latestRunId: 'run-new',
});
assert.equal(state['bot-1']?.runId, 'run-new');
state = apply(state, {
  type: 'done',
  botId: 'bot-1',
  messageId: 'msg-old-2',
  runId: 'run-old',
  latestRunId: 'run-new',
});
assert.equal(state['bot-1']?.status, '正在核对新路径');


{
  assert.equal(displayAssistantStatus('zh', '正在处理'), '正在处理');
  assert.equal(displayAssistantStatus('en', '正在处理'), 'Working on it');
  assert.equal(displayAssistantStatus('en', 'Working on it'), 'Working on it');
  assert.equal(displayAssistantStatus('zh', 'Working on it'), '正在处理');
  assert.equal(displayAssistantStatus('en', '正在查看记忆'), '正在查看记忆');
  assert.equal(displayAssistantStatus('en', '正在压缩上下文'), 'Compressing context');
  assert.equal(displayAssistantStatus('zh', 'Compressing context'), '正在压缩上下文');
  assert.equal(displayAssistantStatus('zh', '正在压缩上下文'), '正在压缩上下文');
}

// elapsed hint: same step text keeps startedAt (even if messageId / runId change)
{
  clock = 5_000;
  let s1 = apply({}, { type: 'assistant_status', botId: 'b', messageId: 'm1', status: '正在处理', runId: 'r1' });
  assert.equal(s1['b']?.startedAt, 5_000);
  clock = 40_000;
  s1 = apply(s1, { type: 'assistant_status', botId: 'b', messageId: 'm1', status: '分析技能观测结构', runId: 'r1' });
  assert.equal(s1['b']?.startedAt, 40_000, 'new step text restarts the clock');
  clock = 90_000;
  s1 = apply(s1, { type: 'assistant_status', botId: 'b', messageId: 'm2', status: '分析技能观测结构', runId: 'r2' });
  assert.equal(s1['b']?.startedAt, 40_000, 'same step text keeps the original start');
    // switching to another step and back to an earlier text → fresh start
  clock = 120_000;
  s1 = apply(s1, { type: 'assistant_status', botId: 'b', messageId: 'm2', status: '正在压缩上下文', runId: 'r2' });
  assert.equal(s1['b']?.startedAt, 120_000);
  clock = 150_000;
  s1 = apply(s1, { type: 'assistant_status', botId: 'b', messageId: 'm2', status: '分析技能观测结构', runId: 'r2' });
  assert.equal(s1['b']?.startedAt, 150_000, 'returning to a previous step text is a new step');
// cleared then shown again with the same text → fresh start
  s1 = apply(s1, { type: 'assistant_status', botId: 'b', messageId: 'm2', status: '', runId: 'r2' });
  assert.equal(s1['b'], undefined);
  clock = 200_000;
  s1 = apply(s1, { type: 'assistant_status', botId: 'b', messageId: 'm3', status: '分析技能观测结构', runId: 'r3' });
  assert.equal(s1['b']?.startedAt, 200_000);
}

// elapsed minutes: hidden under 1 minute, whole minutes from 1 minute on
{
  const start = 10_000;
  const MIN = 60_000;
  assert.equal(statusElapsedWholeMinutes(start, start), null);
  assert.equal(statusElapsedWholeMinutes(start, start + MIN - 1), null);
  assert.equal(statusElapsedWholeMinutes(start, start + MIN), 1);
  assert.equal(statusElapsedWholeMinutes(start, start + 2 * MIN - 1), 1);
  assert.equal(statusElapsedWholeMinutes(start, start + 2 * MIN), 2);
  assert.equal(statusElapsedWholeMinutes(start, start + 15 * MIN + 5_000), 15);
  assert.equal(statusElapsedWholeMinutes(undefined, start + 5 * MIN), null);
  assert.equal(statusElapsedWholeMinutes(start + 5_000, start), null, 'clock skew → hidden');

  // next wake-up lands just after the next whole-minute boundary
  assert.equal(msUntilNextStatusElapsedChange(start, start), MIN + 50);
  assert.equal(msUntilNextStatusElapsedChange(start, start + 30_000), 30_000 + 50);
  assert.equal(msUntilNextStatusElapsedChange(start, start + MIN), MIN + 50);
  assert.equal(msUntilNextStatusElapsedChange(start, start + MIN + 10_000), 50_000 + 50);
}

// suffix copy: zh " · N 分钟", en " · N min"; empty while hidden
{
  assert.equal(formatStatusElapsedSuffix('zh', null), '');
  assert.equal(formatStatusElapsedSuffix('en', null), '');
  assert.equal(formatStatusElapsedSuffix('zh', 1), ' · 1 分钟');
  assert.equal(formatStatusElapsedSuffix('zh', 3), ' · 3 分钟');
  assert.equal(formatStatusElapsedSuffix('en', 1), ' · 1 min');
  assert.equal(formatStatusElapsedSuffix('en', 3), ' · 3 min');
}

console.log('assistantStatusPlaceholder.test.ts: ok');
