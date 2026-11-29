import type { Model, ModelProvider, ModelRequest } from '@openai/agents';
import { type ContextRequestSample, type ResolvedModelConfig } from '@okbot/shared';
import { estimatePackedSessionTokens } from './contextBudget.js';

export type ContextRequestObserver = (sample: ContextRequestSample) => void;

/** Wrap only the main session's provider, not compression/classifier/member providers. */
export function observeContextProvider(
  provider: ModelProvider, config: Pick<ResolvedModelConfig, 'model' | 'contextWindow'>,
  observe?: ContextRequestObserver,
): ModelProvider {
  if (!observe) return provider;
  return { async getModel(name) {
    const model = await provider.getModel(name);
    return observeContextModel(model, { ...config, model: name || config.model }, observe);
  } };
}

export function observeContextModel(
  model: Model, config: Pick<ResolvedModelConfig, 'model' | 'contextWindow'>, observe: ContextRequestObserver,
): Model {
  const start = (request: ModelRequest) => {
    const at = new Date().toISOString();
    let emitted = false;
    const finish = (inputTokens?: number, ok = true) => {
      if (emitted) return;
      emitted = true;
      // SDK normalizes missing usage to 0. Never label that as measured context.
      const actual = typeof inputTokens === 'number' && Number.isFinite(inputTokens) && inputTokens > 0;
      try {
        const tokens = actual ? inputTokens : estimatePackedSessionTokens(
          [request.systemInstructions, JSON.stringify(request.tools), JSON.stringify(request.outputType),
            typeof request.input === 'string' ? request.input : ''].filter(Boolean).join('\n'), '',
          Array.isArray(request.input) ? request.input.map((item, i) => ({ id: String(i), item: item as Record<string, unknown> })) : [],
        );
        observe({ kind: 'request', at, model: config.model, limit: config.contextWindow,
          tokens, source: actual ? 'api' : 'estimate', status: ok ? 'ok' : 'error' });
      } catch (err) { console.error('[okbot] context usage recording failed', err); }
    };
    return finish;
  };
  // Preserve provider-specific optional methods and private-field receivers.
  return new Proxy(model, { get(target, key) {
    if (key === 'getResponse') return async (request: ModelRequest) => {
      const finish = start(request);
      try { const response = await target.getResponse(request); finish(response.usage?.inputTokens); return response; }
      catch (err) { finish(undefined, false); throw err; }
    };
    if (key === 'getStreamedResponse') return async function* (request: ModelRequest) {
      const finish = start(request);
      let completed = false;
      try {
        for await (const event of target.getStreamedResponse(request)) {
          if (event.type === 'response_done') { finish(event.response.usage.inputTokens); completed = true; }
          yield event;
        }
      } finally { if (!completed) finish(undefined, false); }
    };
    const value = Reflect.get(target, key, target);
    return typeof value === 'function' ? value.bind(target) : value;
  } });
}
