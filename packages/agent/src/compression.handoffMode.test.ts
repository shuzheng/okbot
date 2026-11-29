import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { ResolvedModelConfig } from '@okbot/shared';
import { compressSessionHistory } from './compression.js';

const requests: Array<{ model: string; messages: Array<{ role: string; content: string }> }> = [];
let blank = false;
const server = createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  requests.push(JSON.parse(body));
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ id: 'test', object: 'chat.completion', choices: [
    { index: 0, message: { role: 'assistant', content: blank ? '' : '目标：\n交接\n约定：\n无\n路径/命令：\n无\n未完成：\n无\n其他：\n无' }, finish_reason: 'stop' },
  ] }));
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
try {
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const model: ResolvedModelConfig = {
    baseURL: `http://127.0.0.1:${address.port}/v1`, apiKey: 'test', apiFormat: 'chat_completions',
    model: 'configured-test-model', contextWindow: 100_000, maxTokens: null, showThinking: false,
  };
  const deltaMessages = [{ id: 'm1', role: 'user' as const, content: 'increment-only-sentinel', createdAt: '2026-01-01' }];
  const increment = await compressSessionHistory({ model, handoffMode: 'incremental', deltaMessages });
  assert.equal(increment.consumedThroughId, 'm1');
  assert.match(requests[0].messages[1].content, /只写新掉出窗口的对话增量/);
  assert.match(requests[0].messages[1].content, /increment-only-sentinel/);
  assert.equal(requests[0].model, model.model);
  const selected = Array.from({ length: 5 }, (_, i) => ({ ...deltaMessages[0], id: `b${i}`, content: `selected-block-${i}` }));
  const merged = await compressSessionHistory({ model, handoffMode: 'merge', deltaMessages: selected });
  assert.equal(merged.consumedThroughId, 'b4');
  assert.match(requests[1].messages[1].content, /只合并输入选中的五条旧交接摘要/);
  for (const b of selected) assert.ok(requests[1].messages[1].content.includes(b.content));
  assert.doesNotMatch(requests[1].messages[1].content, /increment-only-sentinel/);
  blank = true;
  const empty = await compressSessionHistory({ model, handoffMode: 'incremental', deltaMessages });
  assert.equal(empty.consumedThroughId, null, 'blank model output never advances original coverage');
  assert.equal(empty.summary, '');
  console.log('compression.handoffMode.test.ts: ok');
} finally {
  await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
}
