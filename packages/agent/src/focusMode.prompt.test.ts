/**
 * 专注模式 (Focus Mode) injection:
 * - omitted / false → byte-identical instructions (old behavior)
 * - true → the fixed style block lands right after the reply-style blocks
 * - squad captain prompt never carries the block
 */
import assert from 'node:assert/strict';
import { DEFAULT_TOOL_PREFERENCES } from '@okbot/shared';
import { buildAgentInstructions, FOCUS_MODE_INSTRUCTION } from './instructions.js';
import { buildCaptainSquadInstructions } from './squad.js';

const prefs = DEFAULT_TOOL_PREFERENCES;

/** Positional args up to `focusMode`; undefined keeps every optional block off. */
function assemble(focusMode?: boolean): string {
  return buildAgentInstructions(
    '测试助手',
    '',
    [],
    prefs,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    focusMode,
  );
}

const omitted = assemble();
const off = assemble(false);
const on = assemble(true);

// 1) 参数省略时输出与改动前逐字一致：无专注模式段，且与显式 false 完全相同。
assert.equal(omitted, off, 'omitted focusMode must equal explicit false');
assert.ok(!omitted.includes('## 专注模式'), 'omitted must not inject the focus block');
assert.ok(!omitted.includes(FOCUS_MODE_INSTRUCTION), 'omitted must not inject the focus body');
assert.ok(
  !omitted.includes('第一行直接给下一步动作或结论'),
  'omitted must not carry focus rules',
);
assert.ok(omitted.includes('用简洁、清楚的中文回答。'), 'reply style still present when off');

// 2) 仅开启时才注入，位置在文风块之后、与开关无关的固定块之前。
assert.ok(on.includes('## 专注模式'), 'focus mode on must inject the heading');
assert.ok(on.includes(FOCUS_MODE_INSTRUCTION), 'focus mode on must inject the full body');
// 基准句只取与开关无关的固定行；工具清单行随配置变化，不参与定位。
const styleIdx = on.indexOf('闲聊和短答复保持自然，不要把每条回复写成操作手册。');
const productIdx = on.indexOf('禁止对用户说「队列」；只说「任务」或「未完成任务」。');
const capabilityIdx = on.indexOf('不要编造你没有的工具能力。不需要工具时直接回答。');
const focusIdx = on.indexOf('## 专注模式');
assert.ok(styleIdx >= 0, 'reply-style block must exist');
assert.ok(productIdx >= 0, 'product-language block must exist');
assert.ok(capabilityIdx >= 0, 'tool-capability rule must exist');
assert.ok(focusIdx > styleIdx, 'focus block must come after the reply-style block');
assert.ok(focusIdx > productIdx, 'focus block must come after the product-language block');
assert.ok(focusIdx < capabilityIdx, 'focus block must come before the tool-capability rule');
assert.equal(
  on.replace(`${FOCUS_MODE_INSTRUCTION}\n\n`, ''),
  off,
  'turning focus on must add the block and change nothing else',
);

// 3) 小队队长提示词仍不注入专注模式。
const captain = buildCaptainSquadInstructions({
  squadName: '测试小队',
  squadDescription: '',
  persona: '',
  playbook: '',
  members: [{ botId: 'bot_1', name: '成员一', description: '' }],
  askToolNames: ['ask_member_1'],
  prefs,
  history: [],
});
assert.ok(!captain.includes('## 专注模式'), 'captain prompt must not inject focus mode');

console.log('focusMode.prompt.test.ts: ok');
