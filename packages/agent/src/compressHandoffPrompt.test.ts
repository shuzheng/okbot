import assert from 'node:assert/strict';
import {
  COMPRESS_HANDOFF_SECTION_HEADINGS,
  buildCompressHandoffSystemPrompt,
  buildCompressHandoffUserPrompt,
  stripCompressHandoffPreamble,
} from './compressHandoffPrompt.js';
import { formatSessionSummarySection } from './instructions.js';

const system = buildCompressHandoffSystemPrompt(2000);
assert.match(system, /交接文档/);
assert.match(system, /另一个（或同一个）模型/);
assert.doesNotMatch(system, /会话摘要器/);
assert.match(system, /不要写成干瘪的流水账摘要/);
for (const h of COMPRESS_HANDOFF_SECTION_HEADINGS) {
  assert.ok(system.includes(h), `missing heading ${h}`);
}
assert.match(system, /2000/);
assert.match(system, /留下活线程：正在做什么和为什么写在「目标：」，下一步写在「未完成：」。/);
assert.match(system, /已落盘的笔记、记忆、提交、diff、文件不要再抄正文。用路径、ID 或 URL 指向。/);
assert.match(system, /未核实的结论写成待确认，不要写成定论。/);
assert.match(system, /不要写入 API key、密码、令牌、身份等敏感信息。/);
assert.match(system, /可在「其他：」下一行列出相关技能；没有则省略，不要单开章节。/);
assert.doesNotMatch(system, /相关技能：/);

const first = buildCompressHandoffUserPrompt('', 'hello delta');
assert.match(first, /旧交接文档：（无，这是首次压缩）/);
assert.match(first, /新掉出最近窗口的对话增量：/);
assert.match(first, /hello delta/);

const merged = buildCompressHandoffUserPrompt('目标：\n继续', 'more');
assert.match(merged, /旧交接文档：\n目标：/);
assert.match(merged, /more/);

assert.equal(stripCompressHandoffPreamble('摘要：目标：\n无'), '目标：\n无');
assert.equal(stripCompressHandoffPreamble('交接文档：约定：\n- x'), '约定：\n- x');
assert.equal(stripCompressHandoffPreamble('handoff document:其他：\n无'), '其他：\n无');
assert.equal(stripCompressHandoffPreamble('```md\n目标：\n无\n```'), '目标：\n无');

const section = formatSessionSummarySection('目标：\n无');
assert.match(section, /更早对话交接文档/);
assert.doesNotMatch(section, /更早对话摘要（/);

console.log('compressHandoffPrompt.test.ts: ok');
