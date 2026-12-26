/**
 * DeepSeek / NewAPI thinking-mode Chat Completions use `reasoning_content`
 * on assistant messages (request + stream delta). @openai/agents 0.22 Chat
 * Completions adapter only reads/writes `reasoning`, so tool-loop turns 400
 * with: "The reasoning_content in the thinking mode must be passed back".
 *
 * This fetch shim aliases the fields at the wire for /chat/completions only.
 * Responses API paths are left untouched.
 *
 * Tool-loop safety: even when the SDK drops inbound `reasoning` after aliasing,
 * we accumulate the real `reasoning_content` from each response and, on the next
 * request, attach it only to current-turn assistant messages that have
 * `tool_calls` but no reasoning. Never invents empty placeholders.
 */

import { isEphemeralTurnContextItem } from './ephemeralTurnContext.js';

export type CompatFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

function urlOf(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

export function isChatCompletionsUrl(url: string): boolean {
  try {
    const path = new URL(url).pathname;
    return path.includes('/chat/completions');
  } catch {
    return url.includes('/chat/completions');
  }
}

function bodyToString(body: BodyInit | null | undefined): string | null {
  if (typeof body === 'string') return body;
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(body)) {
    return body.toString('utf8');
  }
  if (body instanceof ArrayBuffer) {
    return new TextDecoder().decode(body);
  }
  if (ArrayBuffer.isView(body)) {
    return new TextDecoder().decode(body as ArrayBufferView);
  }
  return null;
}

/** Collect non-empty reasoning text from a chat-completions JSON payload. */
export function extractReasoningFromChatCompletionJson(payload: unknown): string {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return '';
  const choices = (payload as { choices?: unknown }).choices;
  if (!Array.isArray(choices)) return '';
  const chunks: string[] = [];
  for (const choice of choices) {
    if (!choice || typeof choice !== 'object' || Array.isArray(choice)) continue;
    const c = choice as Record<string, unknown>;
    for (const key of ['delta', 'message'] as const) {
      const node = c[key];
      if (!node || typeof node !== 'object' || Array.isArray(node)) continue;
      const rec = node as Record<string, unknown>;
      const rc = rec.reasoning_content;
      const r = rec.reasoning;
      if (typeof rc === 'string' && rc.length > 0) chunks.push(rc);
      else if (typeof r === 'string' && r.length > 0) chunks.push(r);
    }
  }
  return chunks.join('');
}

/**
 * Attach real previous-stream reasoning to current-turn assistant+tool_calls
 * messages that still lack reasoning_content / reasoning.
 */
export function fillCurrentTurnToolCallReasoning(
  messages: unknown[],
  lastIncomingReasoning: string,
): boolean {
  if (!lastIncomingReasoning) return false;
  let lastUser = -1;
  for (let i = 0; i < messages.length; i++) {
    const raw = messages[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    // The request-only ephemeral context item is also role 'user'; it is not
    // the turn's real user message, so it must not move the turn boundary.
    if ((raw as { role?: unknown }).role === 'user' && !isEphemeralTurnContextItem(raw)) {
      lastUser = i;
    }
  }
  let changed = false;
  for (let i = lastUser + 1; i < messages.length; i++) {
    const raw = messages[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const msg = raw as Record<string, unknown>;
    if (msg.role !== 'assistant') continue;
    if (!Array.isArray(msg.tool_calls) || msg.tool_calls.length === 0) continue;
    const existingRc = msg.reasoning_content;
    const existingR = msg.reasoning;
    if (typeof existingRc === 'string' && existingRc.length > 0) continue;
    if (typeof existingR === 'string' && existingR.length > 0) continue;
    delete msg.reasoning;
    msg.reasoning_content = lastIncomingReasoning;
    changed = true;
  }
  return changed;
}

/** Outgoing: SDK field `reasoning` → upstream `reasoning_content` (non-empty only). */
export function rewriteOutgoingChatCompletionBody(
  body: string,
  lastIncomingReasoning = '',
): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return body;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return body;
  const messages = (parsed as { messages?: unknown }).messages;
  if (!Array.isArray(messages)) return body;

  let changed = fillCurrentTurnToolCallReasoning(messages, lastIncomingReasoning);

  for (const raw of messages) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const msg = raw as Record<string, unknown>;
    const reasoning = msg.reasoning;
    if (typeof reasoning !== 'string') continue;
    delete msg.reasoning;
    changed = true;
    if (reasoning.length === 0) continue;
    if (typeof msg.reasoning_content !== 'string' || msg.reasoning_content.length === 0) {
      msg.reasoning_content = reasoning;
    }
  }
  return changed ? JSON.stringify(parsed) : body;
}

function aliasReasoningFields(node: Record<string, unknown>): boolean {
  let changed = false;
  const rc = node.reasoning_content;
  if (typeof rc === 'string' && rc.length > 0) {
    if (typeof node.reasoning !== 'string' || node.reasoning.length === 0) {
      node.reasoning = rc;
      changed = true;
    }
  }
  return changed;
}

/**
 * Some proxies put reasoning only on `message` while streaming deltas omit it.
 * Copy onto `delta` so @openai/agents' stream collector (delta.reasoning) sees it.
 */
function promoteMessageReasoningToDelta(choice: Record<string, unknown>): void {
  const message = choice.message;
  const delta = choice.delta;
  if (!message || typeof message !== 'object' || Array.isArray(message)) return;
  if (!delta || typeof delta !== 'object' || Array.isArray(delta)) return;
  const msg = message as Record<string, unknown>;
  const d = delta as Record<string, unknown>;
  const fromMsg =
    (typeof msg.reasoning_content === 'string' && msg.reasoning_content.length > 0
      ? msg.reasoning_content
      : null) ??
    (typeof msg.reasoning === 'string' && msg.reasoning.length > 0 ? msg.reasoning : null);
  if (!fromMsg) return;
  const deltaHas =
    (typeof d.reasoning === 'string' && d.reasoning.length > 0) ||
    (typeof d.reasoning_content === 'string' && d.reasoning_content.length > 0);
  if (deltaHas) return;
  d.reasoning = fromMsg;
  if (typeof d.reasoning_content !== 'string' || d.reasoning_content.length === 0) {
    d.reasoning_content = fromMsg;
  }
}

/** Incoming JSON: alias `reasoning_content` → `reasoning` on message/delta. */
export function rewriteIncomingChatCompletionJson(payload: unknown): unknown {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return payload;
  const root = payload as Record<string, unknown>;
  const choices = root.choices;
  if (!Array.isArray(choices)) return payload;

  for (const choice of choices) {
    if (!choice || typeof choice !== 'object' || Array.isArray(choice)) continue;
    const c = choice as Record<string, unknown>;
    if (c.message && typeof c.message === 'object' && !Array.isArray(c.message)) {
      aliasReasoningFields(c.message as Record<string, unknown>);
    }
    if (c.delta && typeof c.delta === 'object' && !Array.isArray(c.delta)) {
      aliasReasoningFields(c.delta as Record<string, unknown>);
    }
    promoteMessageReasoningToDelta(c);
  }
  return payload;
}

function rewriteSseDataLine(line: string): { line: string; reasoning: string } {
  // SSE may use CRLF. JS `.` does not match `\r`, so a trailing CR would make
  // the data-line regex fail and skip aliasing `reasoning_content`.
  const cr = line.endsWith('\r') ? '\r' : '';
  const core = cr ? line.slice(0, -1) : line;
  // Preserve "data:" vs "data: " spacing after the prefix.
  const match = /^(data:)(\s*)(.*)$/.exec(core);
  if (!match) return { line, reasoning: '' };
  const [, prefix, space, data] = match;
  if (!data || data === '[DONE]') return { line, reasoning: '' };
  try {
    const parsed = JSON.parse(data);
    const reasoning = extractReasoningFromChatCompletionJson(parsed);
    const rewritten = rewriteIncomingChatCompletionJson(parsed);
    // Always re-serialize when parse succeeded so aliasing sticks even if
    // rewriteIncoming returns the same object reference.
    return {
      line: `${prefix}${space}${JSON.stringify(rewritten)}${cr}`,
      reasoning,
    };
  } catch {
    return { line, reasoning: '' };
  }
}

export function rewriteIncomingSseText(text: string): { text: string; reasoning: string } {
  // Keep trailing newline behavior: split via split('\n') and rejoin; final
  // empty segment means original ended with \n.
  const endsWithNl = text.endsWith('\n');
  const lines = text.split('\n');
  if (endsWithNl && lines[lines.length - 1] === '') lines.pop();
  const reasoningParts: string[] = [];
  const out = lines.map((line) => {
    if (line.startsWith('data:')) {
      const rewritten = rewriteSseDataLine(line);
      if (rewritten.reasoning) reasoningParts.push(rewritten.reasoning);
      return rewritten.line;
    }
    return line;
  });
  return {
    text: endsWithNl ? `${out.join('\n')}\n` : out.join('\n'),
    reasoning: reasoningParts.join(''),
  };
}

async function rewriteOutgoingInit(
  init: RequestInit | undefined,
  lastIncomingReasoning: string,
): Promise<RequestInit | undefined> {
  if (!init?.body) return init;
  const asString = bodyToString(init.body);
  if (asString == null) return init;
  const nextBody = rewriteOutgoingChatCompletionBody(asString, lastIncomingReasoning);
  if (nextBody === asString) return init;
  const headers = new Headers(init.headers);
  // Body length changed; drop stale length so fetch recalculates.
  headers.delete('content-length');
  return { ...init, body: nextBody, headers };
}

function looksLikeSseContentType(contentType: string): boolean {
  const ct = contentType.toLowerCase();
  if (ct.includes('text/event-stream')) return true;
  // Some gateways mislabel SSE as text/plain.
  if (ct.includes('text/plain')) return true;
  return false;
}

/**
 * Wrap fetch so Chat Completions thinking content survives the agents SDK.
 * Pass-through for non-chat-completions URLs.
 */
export function createReasoningContentCompatFetch(
  baseFetch: CompatFetch = globalThis.fetch.bind(globalThis),
): CompatFetch {
  let lastIncomingReasoning = '';
  // Stream reasoning is collected while the consumer reads the body. Snapshot
  // into lastIncomingReasoning when the next chat-completions request starts
  // (tool-loop continuation) or when the stream completes/cancels.
  let pendingStreamReasoning: (() => string) | null = null;

  return async (input, init) => {
    const url = urlOf(input);
    if (!isChatCompletionsUrl(url)) {
      return baseFetch(input, init);
    }
    if (pendingStreamReasoning) {
      const caught = pendingStreamReasoning();
      if (caught) lastIncomingReasoning = caught;
      pendingStreamReasoning = null;
    }
    const nextInit = await rewriteOutgoingInit(init, lastIncomingReasoning);
    const response = await baseFetch(input, nextInit);
    const contentType = response.headers.get('content-type') ?? '';

    if (looksLikeSseContentType(contentType) && response.body) {
      const headers = new Headers(response.headers);
      headers.delete('content-length');
      if (!contentType.toLowerCase().includes('text/event-stream')) {
        headers.set('content-type', 'text/event-stream; charset=utf-8');
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      const encoder = new TextEncoder();
      let pending = '';
      let collectedReasoning = '';
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          const { done, value } = await reader.read();
          if (done) {
            if (pending) {
              const rewritten = rewriteIncomingSseText(pending);
              collectedReasoning += rewritten.reasoning;
              controller.enqueue(encoder.encode(rewritten.text));
            }
            if (collectedReasoning) lastIncomingReasoning = collectedReasoning;
            controller.close();
            return;
          }
          pending += decoder.decode(value, { stream: true });
          const parts = pending.split('\n');
          pending = parts.pop() ?? '';
          if (parts.length === 0) return;
          const chunk = `${parts.join('\n')}\n`;
          const rewritten = rewriteIncomingSseText(chunk);
          collectedReasoning += rewritten.reasoning;
          controller.enqueue(encoder.encode(rewritten.text));
        },
        cancel(reason) {
          if (collectedReasoning) lastIncomingReasoning = collectedReasoning;
          return reader.cancel(reason);
        },
      });
      pendingStreamReasoning = () => collectedReasoning;
      return new Response(stream, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    }

    if (contentType.includes('application/json')) {
      const text = await response.text();
      let next = text;
      try {
        const parsed = JSON.parse(text);
        const reasoning = extractReasoningFromChatCompletionJson(parsed);
        if (reasoning) lastIncomingReasoning = reasoning;
        next = JSON.stringify(rewriteIncomingChatCompletionJson(parsed));
      } catch {
        next = text;
      }
      const headers = new Headers(response.headers);
      headers.delete('content-length');
      return new Response(next, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    }

    return response;
  };
}
