import assert from 'node:assert/strict';
import type { Model, ModelRequest } from '@openai/agents';
import type { ContextRequestSample } from '@okbot/shared';
import { observeContextModel, observeContextProvider } from './contextUsageModel.js';

const samples: ContextRequestSample[] = [];
let tokens = 120;
let failure = false;
const raw: Model = {
  async getResponse() {
    if (failure) throw new Error('failed request');
    return { usage: { inputTokens: tokens }, output: [] } as unknown as Awaited<ReturnType<Model['getResponse']>>;
  },
  async *getStreamedResponse() {
    if (failure) throw new Error('failed stream');
    yield { type: 'response_done', response: { usage: { inputTokens: tokens } } } as unknown as ReturnType<Model['getStreamedResponse']> extends AsyncIterable<infer T> ? T : never;
  },
};
const request = { input: 'one request', systemInstructions: 'instructions', tools: [], modelSettings: {}, handoffs: [], outputType: { type: 'text' } } as unknown as ModelRequest;
const model = observeContextModel(raw, { model: 'configured-main', contextWindow: 4000 }, (e) => samples.push(e));
await model.getResponse(request);
for await (const _event of model.getStreamedResponse(request)) { /* keep normal SDK consumption */ }
assert.deepEqual(samples.map((e) => e.tokens), [120, 120], 'per-request input, never sum two tool-loop responses');
assert.ok(samples.every((e) => e.source === 'api' && e.limit === 4000 && e.model === 'configured-main'));
tokens = 0;
await model.getResponse(request);
assert.equal(samples[2].source, 'estimate');
assert.ok(samples[2].tokens > 0);
failure = true;
await assert.rejects(model.getResponse(request), /failed request/);
await assert.rejects(async () => { for await (const _event of model.getStreamedResponse(request)) { /* consume */ } }, /failed stream/);
assert.equal(samples.length, 5);
assert.ok(samples.slice(3).every((e) => e.status === 'error' && e.source === 'estimate'));
const originalProvider = { getModel: () => raw };
assert.equal(observeContextProvider(originalProvider, { model: 'member', contextWindow: 100 }), originalProvider, 'unobserved member providers are untouched');
const next = await observeContextProvider(originalProvider, { model: 'next-main', contextWindow: 9000 }, (e) => samples.push(e)).getModel('next-main');
failure = false;
await next.getResponse(request);
assert.equal(samples.at(-1)?.limit, 9000);
const brokenRecorder = observeContextModel(raw, { model: 'main', contextWindow: 1000 }, () => { throw new Error('disk failed'); });
await brokenRecorder.getResponse(request); // diagnostics must not break the chat
console.log('contextUsageModel.test.ts: ok');
