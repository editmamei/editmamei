// Anthropic provider (Messages API through the Rust command; the key never reaches this code).
import { errorCode, errorText } from '../errors';
import { invoke } from '@tauri-apps/api/core';
import {
  CancelledError,
  type ChatMsg,
  type Provider,
  type ProviderReply,
  type ProviderRequest,
  type ToolCall,
  type ToolSpec,
  type Usage
} from './types';
import { newestDocIndex, sendable, textWithoutPdfText } from './documents';
import type { ModelListing } from './openai';

/** The model chosen when the user has not picked one. Any model id can be typed in Settings. */
export const DEFAULT_ANTHROPIC_MODEL = 'claude-sonnet-5-5';
export const ANTHROPIC_MODEL_SUGGESTIONS = [DEFAULT_ANTHROPIC_MODEL];

export interface AnthropicIO {
  /** One Messages request; resolves with the response JSON. */
  chat(id: string, body: unknown, signal: AbortSignal): Promise<unknown>;
}

type Block =
  | { type: 'text'; text: string }
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }
  | { type: 'document'; source: { type: 'base64'; media_type: 'application/pdf'; data: string }; title: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: Block[]; is_error?: boolean };

type AMsg = { role: 'user' | 'assistant'; content: Block[] };

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

const imageBlock = (i: { data: string; mimeType: string }): Block => ({
  type: 'image',
  source: { type: 'base64', media_type: i.mimeType, data: i.data }
});

export function toAnthropicMessages(messages: ChatMsg[]): AMsg[] {
  const out: AMsg[] = [];
  const add = (role: AMsg['role'], blocks: Block[]) => {
    if (!blocks.length) return;
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...blocks);
    else out.push({ role, content: [...blocks] });
  };
  // Only the newest message's PDFs go as documents; earlier ones stay as their text.
  const docsAt = newestDocIndex(messages);
  for (const [idx, m] of messages.entries()) {
    if (m.role === 'user') {
      const blocks: Block[] = [];
      const docs = idx === docsAt ? sendable(m.documents ?? []) : [];
      // Documents before the text, as Anthropic advises for PDFs.
      for (const d of docs) {
        blocks.push({ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: d.data }, title: d.name });
      }
      const text = docs.length ? textWithoutPdfText(m.text, docs) : m.text;
      if (text) blocks.push({ type: 'text', text });
      for (const i of m.images ?? []) if (IMAGE_TYPES.has(i.mimeType)) blocks.push(imageBlock(i));
      add('user', blocks);
    } else if (m.role === 'assistant') {
      const blocks: Block[] = [];
      if (m.text.trim()) blocks.push({ type: 'text', text: m.text });
      for (const c of m.toolCalls) blocks.push({ type: 'tool_use', id: c.id, name: c.name, input: c.args });
      add('assistant', blocks);
    } else if (m.role === 'tool') {
      const content: Block[] = [{ type: 'text', text: m.text || '(no output)' }];
      for (const i of m.images) if (IMAGE_TYPES.has(i.mimeType)) content.push(imageBlock(i));
      add('user', [{ type: 'tool_result', tool_use_id: m.callId, content, ...(m.isError ? { is_error: true } : {}) }]);
    }
  }
  return out;
}

export function toAnthropicTools(tools: ToolSpec[]) {
  return tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema }));
}

/** Text and tool calls out of a Messages API response. */
export function parseAnthropicReply(res: unknown): ProviderReply {
  const content = (res as { content?: unknown })?.content;
  if (!Array.isArray(content)) throw new Error('Anthropic sent a reply the app does not understand.');
  let text = '';
  const toolCalls: ToolCall[] = [];
  for (const b of content as Record<string, unknown>[]) {
    if (b.type === 'text' && typeof b.text === 'string') text += b.text;
    else if (b.type === 'tool_use' && typeof b.id === 'string' && typeof b.name === 'string') {
      const input = b.input && typeof b.input === 'object' && !Array.isArray(b.input) ? (b.input as Record<string, unknown>) : {};
      toolCalls.push({ id: b.id, name: b.name, args: input });
    }
  }
  const usage = anthropicUsage((res as { usage?: unknown }).usage);
  return { text, toolCalls, ...(usage ? { usage } : {}) };
}

const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);

/** The prompt counts cached input too: it all sits in the context. */
export function anthropicUsage(u: unknown): Usage | undefined {
  if (!u || typeof u !== 'object') return undefined;
  const o = u as Record<string, unknown>;
  if (typeof o.input_tokens !== 'number') return undefined;
  return {
    input: count(o.input_tokens) + count(o.cache_creation_input_tokens) + count(o.cache_read_input_tokens),
    output: count(o.output_tokens)
  };
}

export function anthropicProvider(io: AnthropicIO, model: string): Provider {
  return {
    id: 'anthropic',
    sendsImages: true,
    async complete(req: ProviderRequest): Promise<ProviderReply> {
      const body = {
        model,
        max_tokens: 4096,
        system: req.system,
        messages: toAnthropicMessages(req.messages),
        ...(req.tools.length ? { tools: toAnthropicTools(req.tools) } : {})
      };
      const reply = parseAnthropicReply(await io.chat(crypto.randomUUID(), body, req.signal));
      if (reply.text) req.onText(reply.text);
      return reply;
    }
  };
}

export function tauriAnthropicIO(): AnthropicIO {
  return {
    async chat(id, body, signal) {
      const onAbort = () => void invoke('ai_cancel', { id });
      signal.addEventListener('abort', onAbort);
      try {
        return await invoke('anthropic_chat', { id, body });
      } catch (e) {
        if (errorCode(e) === 'cancelled') throw new CancelledError();
        throw new Error(errorText(e));
      } finally {
        signal.removeEventListener('abort', onAbort);
      }
    }
  };
}

export const anthropicKeySet = (key: string) => invoke<void>('anthropic_key_set', { key });
export const anthropicKeyClear = () => invoke<void>('anthropic_key_clear');
export const anthropicKeyIsSet = () => invoke<boolean>('anthropic_key_is_set');
export const anthropicModels = () => invoke<ModelListing[]>('anthropic_models');
