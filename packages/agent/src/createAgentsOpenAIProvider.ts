import OpenAI from 'openai';
import { OpenAIProvider } from '@openai/agents';
import type { Model, ModelProvider } from '@openai/agents';
import { createReasoningContentCompatFetch } from './reasoningContentCompat.js';
import { wrapModelWithSessionEphemeralTail } from './ephemeralTurnContext.js';

export type AgentsOpenAIProviderInput = {
  apiKey: string;
  baseURL: string;
  /** When true, use Responses API models (compat fetch still only rewrites chat/completions). */
  useResponses?: boolean;
  /**
   * Stable conversation key sent as the x-session-id request header (client defaultHeaders,
   * so it applies to both Chat Completions and Responses API calls). Lets multi-upstream
   * gateways (FS-AIHub etc.) pin one conversation to one upstream for prefix-cache hits.
   * Blank / whitespace-only values are ignored and no header is sent.
   */
  sessionId?: string;
  /**
   * Agent session whose current-turn ephemeral context (parts 9–14) is inserted
   * right after the current turn's real user message on every model request.
   * Omit when the run has no session.
   */
  session?: object;
};

/** Trim a session id; empty / whitespace-only -> undefined (no header). */
export function normalizeSessionId(sessionId: string | undefined | null): string | undefined {
  const trimmed = typeof sessionId === 'string' ? sessionId.trim() : '';
  return trimmed ? trimmed : undefined;
}

/**
 * Build the stable x-session-id for an OkBot owner (bot or squad id such as
 * bot_yyyyMMdd_seq / squad_yyyyMMdd_seq): "okbot:<ownerId>", or
 * "okbot:<ownerId>:<subId>" for a squad member / mesh callee so distinct contexts
 * do not share one routing key. Missing ownerId -> undefined (no header).
 */
export function buildModelSessionId(
  ownerId: string | undefined | null,
  subId?: string | undefined | null,
): string | undefined {
  const owner = normalizeSessionId(ownerId);
  if (!owner) return undefined;
  const sub = normalizeSessionId(subId);
  return sub ? 'okbot:' + owner + ':' + sub : 'okbot:' + owner;
}

/** Client options fragment that adds the x-session-id default header when a session id is present. */
export function sessionIdHeaderOptions(
  sessionId: string | undefined | null,
): { defaultHeaders?: Record<string, string> } {
  const id = normalizeSessionId(sessionId);
  return id ? { defaultHeaders: { 'x-session-id': id } } : {};
}

/**
 * OpenAIProvider for agent tool loops, with Chat Completions reasoning_content
 * wire compatibility for thinking-mode gateways (DeepSeek / NewAPI).
 */
export function createAgentsOpenAIProvider(input: AgentsOpenAIProviderInput): OpenAIProvider {
  const openAIClient = new OpenAI({
    apiKey: input.apiKey,
    baseURL: input.baseURL.replace(/\/$/, ''),
    fetch: createReasoningContentCompatFetch(),
    ...sessionIdHeaderOptions(input.sessionId),
  });
  const provider = new OpenAIProvider({
    openAIClient,
    useResponses: input.useResponses,
  });
  const session = input.session;
  if (!session) return provider;
  // Request-only tail: session persistence happens before the model call.
  const wrapped: ModelProvider = {
    async getModel(name?: string): Promise<Model> {
      const model = await provider.getModel(name);
      return wrapModelWithSessionEphemeralTail(model, session);
    },
  };
  return wrapped as OpenAIProvider;
}
