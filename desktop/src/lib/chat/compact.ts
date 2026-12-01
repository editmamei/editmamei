// Shortens the conversation sent to a small-context local model. The conversation shown on screen is never touched.
import { summarize } from './results';
import type { ChatMsg } from './types';

/** Compaction starts when the prompt takes more than this share of the context. */
export const COMPACT_AT = 0.6;
/** Older assistant text longer than this is cut to its first paragraph. */
export const KEEP_ASSISTANT_CHARS = 600;
const CHARS_PER_TOKEN = 3.5;
const TOKENS_PER_IMAGE = 1500;

/** A rough prompt size when the model has not reported one yet. `extraChars` is the tool definitions. */
export function estimateTokens(system: string, messages: ChatMsg[], extraChars = 0): number {
  let chars = system.length + extraChars;
  let images = 0;
  for (const m of messages) {
    if (m.role === 'user') {
      chars += m.text.length;
      images += m.images?.length ?? 0;
    } else if (m.role === 'assistant') {
      chars += m.text.length + JSON.stringify(m.toolCalls).length;
    } else if (m.role === 'tool') {
      chars += m.text.length + JSON.stringify(m.args).length;
      images += m.images.length;
    }
  }
  return Math.ceil(chars / CHARS_PER_TOKEN) + Math.min(images, 1) * TOKENS_PER_IMAGE;
}

function firstParagraph(text: string): string {
  const first = text.trim().split(/\n\s*\n/)[0];
  return first.length > KEEP_ASSISTANT_CHARS ? first.slice(0, KEEP_ASSISTANT_CHARS - 3).trimEnd() + '...' : first;
}

/**
 * A shorter copy of the conversation: older tool results become their one-line summary and older long assistant text
 * keeps its first paragraph. The last two user turns and everything after them stay word for word.
 */
export function compactMessages(messages: ChatMsg[]): { messages: ChatMsg[]; changed: boolean } {
  const turns: number[] = [];
  messages.forEach((m, i) => {
    if (m.role === 'user' && !m.fromPanel) turns.push(i);
  });
  if (turns.length < 2) return { messages, changed: false };
  const cutoff = turns[turns.length - 2];
  let changed = false;
  const out = messages.map((m, i) => {
    if (i >= cutoff) return m;
    if (m.role === 'tool' && !m.pending) {
      const text = summarize(m);
      if (text === m.text && !m.images.length) return m;
      changed = true;
      return { ...m, text, images: [], panel: undefined };
    }
    if (m.role === 'assistant' && m.text.length > KEEP_ASSISTANT_CHARS) {
      const text = firstParagraph(m.text);
      if (text === m.text) return m;
      changed = true;
      return { ...m, text };
    }
    return m;
  });
  return { messages: changed ? out : messages, changed };
}

/** Tracks one chat's prompt size and decides when to shorten what is sent. Lives as long as the chat does. */
export class ContextBudget {
  /** The prompt token count the model reported for its last reply. */
  lastPromptTokens: number | undefined = undefined;
  /** Once a chat has been shortened it stays shortened: the measure then reflects the short version. */
  compacting = false;

  constructor(public numCtx: number) {}

  record(promptTokens: number | undefined): void {
    if (typeof promptTokens === 'number' && promptTokens > 0) this.lastPromptTokens = promptTokens;
  }

  /** `started` is true once per chat, on the first request that was shortened. */
  prepare(system: string, messages: ChatMsg[], toolChars = 0): { messages: ChatMsg[]; started: boolean } {
    const used = this.lastPromptTokens ?? estimateTokens(system, messages, toolChars);
    if (!this.compacting && used <= this.numCtx * COMPACT_AT) return { messages, started: false };
    const r = compactMessages(messages);
    if (!r.changed) return { messages, started: false };
    const started = !this.compacting;
    this.compacting = true;
    return { messages: r.messages, started };
  }
}

export const COMPACT_NOTICE = "Older steps were shortened to fit the model's memory.";
