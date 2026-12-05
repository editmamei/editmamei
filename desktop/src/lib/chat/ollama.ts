// Ollama provider: message conversion, stream parsing, and the Tauri-backed transport.
import { invoke } from '@tauri-apps/api/core';
import { errorCode, errorText } from '../errors';
import { listenHere } from '../window-events';
import type { ContextBudget } from './compact';
import {
  CancelledError,
  type ChatMsg,
  type Provider,
  type ProviderReply,
  type ProviderRequest,
  type ToolCall,
  type ToolSpec
} from './types';

export interface OllamaModelInfo {
  name: string;
  size: number;
}

/** What the provider needs from the outside: one streamed chat. Lines are the NDJSON lines Ollama sent. */
export interface OllamaIO {
  chat(id: string, body: unknown, onLine: (line: string) => void, signal: AbortSignal): Promise<void>;
}

export interface OllamaOptions {
  model: string;
  numCtx: number;
  /** The model reports `vision`: images in tool results are sent along. */
  vision: boolean;
  /** The model reports `thinking`: it is asked not to (faster, and the thoughts are not shown). */
  thinking: boolean;
  /** Shortens what is sent when the prompt nears the context size; kept for the whole chat. */
  budget?: ContextBudget;
  /** Called once, when the budget first shortens the conversation. */
  onCompacted?: () => void;
}

type OllamaMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  images?: string[];
  tool_calls?: { function: { name: string; arguments: Record<string, unknown> } }[];
  tool_name?: string;
};

export const NO_IMAGE_NOTE = '[An image was returned, but this model cannot see images. Use the numbers and text instead.]';
export const OLDER_IMAGE_NOTE = '[An earlier image was left out to save the model\'s memory. Ask for a new preview if you need to see it again.]';

/** Index of the last message that carries images, or -1. Only that one keeps its images for a vision model. */
export function newestImageIndex(messages: ChatMsg[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if ((m.role === 'user' || m.role === 'tool') && m.images?.length) return i;
  }
  return -1;
}

/**
 * Local models have a small context and each image costs thousands of tokens, so a vision model is sent only the
 * images of the newest message that has any. Older images become a one-line note.
 */
export function toOllamaMessages(system: string, messages: ChatMsg[], vision: boolean): OllamaMessage[] {
  const out: OllamaMessage[] = [{ role: 'system', content: system }];
  const newest = vision ? newestImageIndex(messages) : -1;
  let held: string[] = [];
  let heldBy = '';
  const flush = () => {
    if (held.length) out.push({ role: 'user', content: `Image returned by ${heldBy}.`, images: held });
    held = [];
  };
  for (const [idx, m] of messages.entries()) {
    if (m.role !== 'tool') flush();
    const note = !vision ? NO_IMAGE_NOTE : idx === newest ? '' : OLDER_IMAGE_NOTE;
    if (m.role === 'user') {
      const hasImages = !!m.images?.length;
      const text = hasImages && note ? `${m.text}\n${note}` : m.text;
      out.push({ role: 'user', content: text, ...(hasImages && !note ? { images: m.images!.map((i) => i.data) } : {}) });
    } else if (m.role === 'assistant') {
      if (!m.text && !m.toolCalls.length) continue;
      out.push({
        role: 'assistant',
        content: m.text,
        ...(m.toolCalls.length
          ? { tool_calls: m.toolCalls.map((c) => ({ function: { name: c.name, arguments: c.args } })) }
          : {})
      });
    } else if (m.role === 'tool') {
      out.push({ role: 'tool', tool_name: m.name, content: m.images.length && note ? `${m.text}\n${note}` : m.text });
      if (m.images.length && !note) {
        held.push(...m.images.map((i) => i.data));
        heldBy = m.name;
      }
    }
  }
  flush();
  return out;
}

export function toOllamaTools(tools: ToolSpec[]) {
  return tools.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.inputSchema }
  }));
}

/** Ollama's context-overflow error, in words a person can act on. Other errors pass through unchanged. */
export function friendlyOllamaError(raw: string): string {
  if (/exceeds the available context size|context length exceeded/i.test(raw)) {
    return 'This conversation no longer fits in the model\'s memory. Start a new chat, or raise the context size in Settings → AI providers (Ollama).';
  }
  return raw;
}

/** Folds the streamed lines of one reply into text and tool calls. */
export class OllamaStreamParser {
  text = '';
  toolCalls: ToolCall[] = [];
  done = false;
  stopReason: 'length' | undefined = undefined;
  /** The size of the prompt Ollama read, from the final line. */
  promptTokens: number | undefined = undefined;
  /** The tokens of the reply, from the final line. */
  replyTokens: number | undefined = undefined;

  constructor(private onText: (delta: string) => void) {}

  push(line: string): void {
    let v: Record<string, any>;
    try {
      v = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof v.error === 'string') throw new Error(friendlyOllamaError(v.error));
    const msg = v.message ?? {};
    if (typeof msg.content === 'string' && msg.content) {
      this.text += msg.content;
      this.onText(msg.content);
    }
    for (const c of Array.isArray(msg.tool_calls) ? msg.tool_calls : []) {
      const name = c?.function?.name;
      if (typeof name !== 'string') continue;
      let args = c.function.arguments ?? {};
      if (typeof args === 'string') {
        try {
          args = JSON.parse(args);
        } catch {
          args = {};
        }
      }
      if (typeof args !== 'object' || args === null || Array.isArray(args)) args = {};
      this.toolCalls.push({ id: crypto.randomUUID(), name, args });
    }
    if (v.done === true) {
      this.done = true;
      if (typeof v.prompt_eval_count === 'number') this.promptTokens = v.prompt_eval_count;
      if (typeof v.eval_count === 'number') this.replyTokens = v.eval_count;
      if (v.done_reason === 'length') this.stopReason = 'length';
    }
  }
}

export function ollamaProvider(io: OllamaIO, opts: OllamaOptions): Provider {
  return {
    id: 'ollama',
    sendsImages: opts.vision,
    async complete(req: ProviderRequest): Promise<ProviderReply> {
      const parser = new OllamaStreamParser(req.onText);
      let sent = req.messages;
      if (opts.budget) {
        const prepared = opts.budget.prepare(req.system, req.messages, JSON.stringify(req.tools).length);
        sent = prepared.messages;
        if (prepared.started) opts.onCompacted?.();
      }
      const body = {
        model: opts.model,
        messages: toOllamaMessages(req.system, sent, opts.vision),
        ...(req.tools.length ? { tools: toOllamaTools(req.tools) } : {}),
        options: { num_ctx: opts.numCtx },
        ...(opts.thinking ? { think: false } : {})
      };
      await io.chat(crypto.randomUUID(), body, (l) => parser.push(l), req.signal);
      opts.budget?.record(parser.promptTokens);
      return {
        text: parser.text,
        toolCalls: parser.toolCalls,
        ...(parser.stopReason ? { stopReason: parser.stopReason } : {}),
        ...(parser.promptTokens !== undefined ? { usage: { input: parser.promptTokens, output: parser.replyTokens ?? 0 } } : {})
      };
    }
  };
}

/** The real transport: Rust streams the reply as `ai://chunk` events and `ai_cancel` stops it. */
export function tauriOllamaIO(baseUrl: string): OllamaIO {
  return {
    async chat(id, body, onLine, signal) {
      let failure: unknown = null;
      // Rust says when the last line is out; the reply is not read before that (or a short fallback wait).
      let ended: () => void = () => {};
      const endSeen = new Promise<void>((r) => (ended = r));
      const unlistenEnd = await listenHere<{ id: string }>('ai://end', (e) => {
        if (e.payload.id === id) ended();
      });
      const unlisten = await listenHere<{ id: string; line: string }>('ai://chunk', (e) => {
        if (e.payload.id !== id || failure) return;
        try {
          onLine(e.payload.line);
        } catch (err) {
          failure = err;
          void invoke('ai_cancel', { id });
        }
      });
      const onAbort = () => void invoke('ai_cancel', { id });
      signal.addEventListener('abort', onAbort);
      try {
        await invoke('ollama_chat', { id, baseUrl, body });
        await Promise.race([endSeen, new Promise((r) => setTimeout(r, 2000))]);
      } catch (e) {
        if (failure) throw failure;
        if (errorCode(e) === 'cancelled') throw new CancelledError();
        throw new Error(friendlyOllamaError(errorText(e)));
      } finally {
        signal.removeEventListener('abort', onAbort);
        unlisten();
        unlistenEnd();
      }
      if (failure) throw failure;
    }
  };
}

export const ollamaList = (baseUrl: string) => invoke<OllamaModelInfo[]>('ollama_list', { baseUrl });

/** What Ollama says about a model: its capabilities ("tools", "vision", "thinking") and trained context length. */
export interface OllamaModelDetails {
  capabilities: string[];
  context_length: number | null;
}

export const ollamaShow = (baseUrl: string, model: string) => invoke<OllamaModelDetails>('ollama_show', { baseUrl, model });

/** Tells Rust whether the Ollama address may be a host other than this computer (kept there, not sent per call). */
export const setAllowRemote = (allow: boolean) => invoke<void>('ai_set_allow_remote', { allow });
