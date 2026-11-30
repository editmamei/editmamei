// Ollama provider: message conversion, stream parsing, and the Tauri-backed transport.
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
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
}

type OllamaMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  images?: string[];
  tool_calls?: { function: { name: string; arguments: Record<string, unknown> } }[];
  tool_name?: string;
};

const NO_IMAGE_NOTE = '[An image was returned, but this model cannot see images. Use the numbers and text instead.]';

export function toOllamaMessages(system: string, messages: ChatMsg[], vision: boolean): OllamaMessage[] {
  const out: OllamaMessage[] = [{ role: 'system', content: system }];
  let held: string[] = [];
  let heldBy = '';
  const flush = () => {
    if (held.length) out.push({ role: 'user', content: `Image returned by ${heldBy}.`, images: held });
    held = [];
  };
  for (const m of messages) {
    if (m.role !== 'tool') flush();
    if (m.role === 'user') {
      const hasImages = !!m.images?.length;
      const text = hasImages && !vision ? `${m.text}\n${NO_IMAGE_NOTE}` : m.text;
      out.push({ role: 'user', content: text, ...(hasImages && vision ? { images: m.images!.map((i) => i.data) } : {}) });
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
      const note = m.images.length && !vision ? `\n${NO_IMAGE_NOTE}` : '';
      out.push({ role: 'tool', tool_name: m.name, content: m.text + note });
      if (m.images.length && vision) {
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

/** Folds the streamed lines of one reply into text and tool calls. */
export class OllamaStreamParser {
  text = '';
  toolCalls: ToolCall[] = [];
  done = false;

  constructor(private onText: (delta: string) => void) {}

  push(line: string): void {
    let v: Record<string, any>;
    try {
      v = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof v.error === 'string') throw new Error(v.error);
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
      this.toolCalls.push({ id: `call_${this.toolCalls.length + 1}`, name, args });
    }
    if (v.done === true) this.done = true;
  }
}

export function ollamaProvider(io: OllamaIO, opts: OllamaOptions): Provider {
  return {
    id: 'ollama',
    sendsImages: opts.vision,
    async complete(req: ProviderRequest): Promise<ProviderReply> {
      const parser = new OllamaStreamParser(req.onText);
      const body = {
        model: opts.model,
        messages: toOllamaMessages(req.system, req.messages, opts.vision),
        ...(req.tools.length ? { tools: toOllamaTools(req.tools) } : {}),
        options: { num_ctx: opts.numCtx },
        ...(opts.thinking ? { think: false } : {})
      };
      await io.chat(crypto.randomUUID(), body, (l) => parser.push(l), req.signal);
      return { text: parser.text, toolCalls: parser.toolCalls };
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
      const unlistenEnd = await listen<{ id: string }>('ai://end', (e) => {
        if (e.payload.id === id) ended();
      });
      const unlisten = await listen<{ id: string; line: string }>('ai://chunk', (e) => {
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
        if (String(e) === 'cancelled') throw new CancelledError();
        throw new Error(String(e));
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

export const ollamaShow = (baseUrl: string, model: string) => invoke<string[]>('ollama_show', { baseUrl, model });

/** Tells Rust whether the Ollama address may be a host other than this computer (kept there, not sent per call). */
export const setAllowRemote = (allow: boolean) => invoke<void>('ai_set_allow_remote', { allow });
