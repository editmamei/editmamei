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

/** A prompt-cache breakpoint: the request up to and including this block is cached (for five minutes, renewed on each hit). */
const CACHE = { type: 'ephemeral' } as const;
type CacheMark = { cache_control?: typeof CACHE };

/**
 * Claude models that take adaptive thinking and the effort setting: Opus and Sonnet 4.6 and later, and every model of
 * generation 5 or later. Older models get the request the app always sent.
 */
export function isCurrentClaude(model: string): boolean {
  return /^claude-(?:(?:opus|sonnet)-4-[6-9]|(?:opus|sonnet|haiku|fable|mythos)-(?:[5-9]|\d{2,}))(?:-|$)/.test(model);
}

/**
 * The optional parts of a request to a current model, each of which a model may refuse (an older or unusual model, a
 * beta that ended). A refused part is dropped and the request sent again, and the app remembers the refusal for that
 * model until it restarts, so one model never fails a chat over a field it does not take.
 * - thinking: adaptive thinking, sent explicitly so the two thinking options below can ride on it.
 * - display: the model's short notes between tool calls come back readable (Sonnet 5.5 and later put them in
 *   thinking blocks, empty by default), so the chat can show them.
 * - binding: if an earlier turn differs from when the model reasoned about it, the API drops that reasoning instead of
 *   refusing the request.
 * - replay: the model's own reasoning goes back with the conversation, unchanged, so it keeps its train of thought
 *   across tool calls.
 * - effort: medium, the guidance for multi-step tool use (Sonnet 5.5 defaults to high).
 * - fallbacks: a request the model's safety checks decline is answered by the model Anthropic recommends instead.
 * - inline: with tools that load by family, every tool is declared up front and the unloaded ones are deferred; a load
 *   surfaces its tools with a message in the conversation, so the start of the request (and its cache) never changes.
 *   Without it, the loaded tools are simply added to the list.
 */
export type AnthropicFeature = 'thinking' | 'display' | 'binding' | 'replay' | 'effort' | 'fallbacks' | 'inline';

const BETAS: Partial<Record<AnthropicFeature, string>> = {
  display: 'thinking-display-updates-2026-08-18',
  binding: 'thinking-binding-controls-2026-08-01',
  fallbacks: 'server-side-fallback-2026-07-01',
  inline: 'inline-tools-2026-09-15'
};

/** How a 400 names each part, checked in this order: the narrowest first, so "thinking.display" drops only display. */
const REFUSED: [AnthropicFeature, RegExp][] = [
  ['inline', /tool_addition|tool_reference|defer_loading|inline-tools|role.{0,80}system|system.{0,80}role/i],
  ['display', /display/i],
  ['binding', /block_binding|prefix_mismatch|thinking-binding/i],
  ['fallbacks', /fallback/i],
  ['effort', /effort|output_config/i],
  ['replay', /signature|thinking block|redacted/i],
  ['thinking', /thinking|adaptive/i]
];

/** Parts each model has refused since the app started. */
const refusedBy = new Map<string, Set<AnthropicFeature>>();

/**
 * Models that take tool changes in the conversation (inline-tools): Opus 4.8, Opus 5 and later, Sonnet 5.5, Haiku 5.5,
 * Fable and Mythos, and any later generation. Not Sonnet 5.
 */
export function takesInlineTools(model: string): boolean {
  return /^claude-(?:opus-4-8|opus-5|sonnet-5-5|haiku-5-5|fable|mythos|(?:opus|sonnet|haiku)-(?:[6-9]|\d{2,}))(?:-|$)/.test(model);
}

/** The parts a request to this model carries. */
export function featuresFor(model: string): Set<AnthropicFeature> {
  if (!isCurrentClaude(model)) return new Set();
  const all: AnthropicFeature[] = ['thinking', 'display', 'binding', 'replay', 'effort'];
  // Haiku has no fallback model: the field would do nothing there.
  if (!/^claude-haiku-/.test(model)) all.push('fallbacks');
  if (takesInlineTools(model)) all.push('inline');
  const refused = refusedBy.get(model);
  return new Set(all.filter((f) => !refused?.has(f)));
}

/**
 * The part a 400 refusal names, if the request carried it; undefined for any other error. `replay` counts only when
 * the request sent reasoning back.
 */
export function refusedFeature(e: unknown, features: Set<AnthropicFeature>, replayed: boolean): AnthropicFeature | undefined {
  const message = e instanceof Error ? e.message : '';
  const m = /status 400\.?\s*([\s\S]*)$/.exec(message);
  if (!m) return undefined;
  for (const [f, re] of REFUSED) {
    if (!features.has(f) || (f === 'replay' && !replayed)) continue;
    if (re.test(m[1])) return f;
  }
  return undefined;
}

/** For tests: forget what models refused. */
export function resetRefusedFeatures(): void {
  refusedBy.clear();
}

/** Where an Anthropic reply's content blocks are kept on the assistant message, to go back unchanged. */
const RAW = 'anthropic_content';
const RAW_FROM = 'anthropic';
/** The model that wrote those blocks: they go back only to that model (another model may refuse its reasoning). */
const RAW_MODEL = 'anthropic_model';
/** The block types that go back; anything else in a kept reply (or an edited saved chat) is left out. */
const KEPT_TYPES = new Set(['thinking', 'redacted_thinking', 'text', 'tool_use']);

type Block = (
  | { type: 'text'; text: string }
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }
  | { type: 'document'; source: { type: 'base64'; media_type: 'application/pdf'; data: string }; title: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: Block[]; is_error?: boolean }
  | { type: 'tool_addition'; tool: { type: 'tool_reference'; name: string } }
) &
  CacheMark;

/** A `system` message in the conversation carries tool additions (inline-tools); it is never a prompt. */
type AMsg = { role: 'user' | 'assistant' | 'system'; content: Block[] };

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

const imageBlock = (i: { data: string; mimeType: string }): Block => ({
  type: 'image',
  source: { type: 'base64', media_type: i.mimeType, data: i.data }
});

/**
 * An assistant message's content exactly as Anthropic sent it (thinking included), when it was kept: only the tool
 * calls the app kept go back (a stuck or oversized step drops some, and each call needs its result). Copies, so a cache
 * mark never lands on the stored blocks. Null when the message has none, or another model wrote them.
 */
function keptBlocks(m: Extract<ChatMsg, { role: 'assistant' }>, model: string): Block[] | null {
  const raw = m.extraFrom === RAW_FROM && m.extra?.[RAW_MODEL] === model ? m.extra?.[RAW] : undefined;
  if (!Array.isArray(raw)) return null;
  const calls = new Set(m.toolCalls.map((c) => c.id));
  const blocks = raw.filter(
    (b): b is Record<string, unknown> =>
      !!b && typeof b === 'object' && KEPT_TYPES.has((b as { type?: unknown }).type as string) && ((b as { type: string }).type !== 'tool_use' || calls.has((b as { id?: unknown }).id as string))
  );
  // Reasoning alone is not a turn: rebuild from the text instead.
  if (!blocks.some((b) => b.type === 'text' || b.type === 'tool_use')) return null;
  return blocks.map((b) => ({ ...b }) as unknown as Block);
}

/**
 * `replayTo`: the model the request goes to, when its own earlier replies go back as they arrived. `deferred`: the
 * tools declared up front but hidden (inline-tools); each load in the conversation surfaces its tools with a
 * `tool_addition` message right after the tool results of that step, at the same place in every later request.
 */
export function toAnthropicMessages(messages: ChatMsg[], replayTo?: string, deferred?: ReadonlySet<string>): AMsg[] {
  const out: AMsg[] = [];
  const add = (role: AMsg['role'], blocks: Block[]) => {
    if (!blocks.length) return;
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...blocks);
    else out.push({ role, content: [...blocks] });
  };
  const surfaced = new Set<string>();
  let waiting: string[] = [];
  // After the whole user turn that holds the load's result: every tool result must sit right after its tool call.
  const flush = () => {
    if (!waiting.length) return;
    out.push({ role: 'system', content: waiting.map((name) => ({ type: 'tool_addition' as const, tool: { type: 'tool_reference' as const, name } })) });
    waiting = [];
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
      flush();
      const kept = replayTo ? keptBlocks(m, replayTo) : null;
      if (kept) {
        add('assistant', kept);
        continue;
      }
      const blocks: Block[] = [];
      if (m.text.trim()) blocks.push({ type: 'text', text: m.text });
      for (const c of m.toolCalls) blocks.push({ type: 'tool_use', id: c.id, name: c.name, input: c.args });
      add('assistant', blocks);
    } else if (m.role === 'tool') {
      const content: Block[] = [{ type: 'text', text: m.text || '(no output)' }];
      for (const i of m.images) if (IMAGE_TYPES.has(i.mimeType)) content.push(imageBlock(i));
      add('user', [{ type: 'tool_result', tool_use_id: m.callId, content, ...(m.isError ? { is_error: true } : {}) }]);
      for (const name of Array.isArray(m.loaded) ? m.loaded : []) {
        if (!deferred?.has(name) || surfaced.has(name)) continue;
        surfaced.add(name);
        waiting.push(name);
      }
    }
  }
  flush();
  return out;
}

export function toAnthropicTools(tools: ToolSpec[]) {
  return tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema }));
}

/**
 * The Messages request body, with three prompt-cache breakpoints: after the tools, after the system prompt, and on the
 * newest message's last block. The tools and system prompt are the same on every round of a turn, and the tools are
 * most of the request, so each later round reads them from the cache instead of paying for them again; the mark on the
 * newest message lets the next round read the conversation so far too. A prefix below the model's minimum is simply
 * not cached.
 */
export function anthropicBody(
  model: string,
  req: Pick<ProviderRequest, 'system' | 'messages' | 'tools' | 'toolSet'>,
  features: Set<AnthropicFeature> = new Set()
) {
  // Tools that load by family: all declared, the unloaded ones deferred (the list never changes during the chat).
  const deferred = features.has('inline') && req.toolSet?.deferred.size ? req.toolSet.deferred : undefined;
  const tools: (ReturnType<typeof toAnthropicTools>[number] & CacheMark & { defer_loading?: true })[] = deferred
    ? toAnthropicTools(req.toolSet!.all).map((t) => (deferred.has(t.name) ? { ...t, defer_loading: true as const } : t))
    : toAnthropicTools(req.tools);
  // With deferred tools the last one is hidden: the system prompt's breakpoint caches the tools instead.
  if (tools.length && !deferred) tools[tools.length - 1].cache_control = CACHE;
  const messages = toAnthropicMessages(req.messages, features.has('replay') ? model : undefined, deferred);
  // The newest user or assistant message: a tool addition at the end is not a place for a breakpoint.
  const last = [...messages].reverse().find((m) => m.role !== 'system')?.content;
  if (last?.length) last[last.length - 1].cache_control = CACHE;
  const thinking = features.has('thinking');
  const betas = [...features].flatMap((f) =>
    BETAS[f] && (thinking || (f !== 'display' && f !== 'binding')) && (f !== 'inline' || deferred) ? [BETAS[f]!] : []
  );
  return {
    model,
    // Thinking counts toward the limit, so a current model gets the room the guidance gives a request that doesn't stream.
    max_tokens: isCurrentClaude(model) ? 16000 : 4096,
    // An empty text block is refused, so an empty prompt stays a plain string.
    system: req.system ? [{ type: 'text' as const, text: req.system, cache_control: CACHE }] : req.system,
    messages,
    ...(tools.length ? { tools } : {}),
    ...(thinking
      ? {
          thinking: {
            type: 'adaptive' as const,
            ...(features.has('display') ? { display: 'updates' as const } : {}),
            ...(features.has('binding') ? { block_binding: { prefix_mismatch_behavior: 'drop_block' as const } } : {})
          }
        }
      : {}),
    ...(features.has('effort') ? { output_config: { effort: 'medium' as const } } : {}),
    ...(features.has('fallbacks') ? { fallbacks: 'default' as const } : {}),
    // Not part of the Messages body: Rust sends these as the anthropic-beta header.
    ...(betas.length ? { betas } : {})
  };
}

/**
 * Text and tool calls out of a Messages API response. The short notes a current model writes between tool calls come
 * back as thinking blocks with text (display "updates"); they are shown in order with the reply's text. The content
 * blocks are kept as they arrived, to go back unchanged with the next request. A declined request keeps nothing.
 */
export function parseAnthropicReply(res: unknown): ProviderReply {
  const r = res as { content?: unknown; stop_reason?: unknown; usage?: unknown };
  const content = r?.content;
  if (!Array.isArray(content)) throw new Error('Anthropic sent a reply the app does not understand.');
  const usage = anthropicUsage(r.usage);
  if (r.stop_reason === 'refusal') return { text: '', toolCalls: [], stopReason: 'refusal', ...(usage ? { usage } : {}) };
  const parts: string[] = [];
  const toolCalls: ToolCall[] = [];
  for (const b of content as Record<string, unknown>[]) {
    if (!b || typeof b !== 'object') continue;
    if (b.type === 'text' && typeof b.text === 'string') parts.push(b.text);
    else if (b.type === 'thinking' && typeof b.thinking === 'string' && b.thinking.trim()) parts.push(b.thinking.trim());
    else if (b.type === 'tool_use' && typeof b.id === 'string' && typeof b.name === 'string') {
      const input = b.input && typeof b.input === 'object' && !Array.isArray(b.input) ? (b.input as Record<string, unknown>) : {};
      toolCalls.push({ id: b.id, name: b.name, args: input });
    }
  }
  return {
    text: parts.filter((p) => p.trim()).join('\n\n'),
    toolCalls,
    ...(r.stop_reason === 'max_tokens' ? { stopReason: 'length' as const } : {}),
    extra: { [RAW]: content, ...(typeof (r as { model?: unknown }).model === 'string' ? { [RAW_MODEL]: (r as { model: string }).model } : {}) },
    extraFrom: RAW_FROM,
    ...(usage ? { usage } : {})
  };
}

/**
 * The model that answered, when Anthropic's fallback answered for the chosen one (its safety checks declined the
 * request); undefined when the chosen model answered.
 */
export function fallbackModel(res: unknown): string | undefined {
  const r = res as { model?: unknown; stop_reason?: unknown; usage?: { iterations?: unknown } };
  if (r?.stop_reason === 'refusal') return undefined;
  const its = r?.usage?.iterations;
  const fellBack = Array.isArray(its) && its.some((i) => !!i && typeof i === 'object' && (i as { type?: unknown }).type === 'fallback_message');
  return fellBack && typeof r.model === 'string' ? r.model : undefined;
}

const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);

/** The prompt counts cached input too: it all sits in the context. */
export function anthropicUsage(u: unknown): Usage | undefined {
  if (!u || typeof u !== 'object') return undefined;
  const o = u as Record<string, unknown>;
  if (typeof o.input_tokens !== 'number') return undefined;
  return {
    input: count(o.input_tokens) + count(o.cache_creation_input_tokens) + count(o.cache_read_input_tokens),
    output: count(o.output_tokens),
    ...(typeof o.cache_read_input_tokens === 'number' ? { cached: count(o.cache_read_input_tokens) } : {})
  };
}

export function anthropicProvider(io: AnthropicIO, model: string): Provider {
  /**
   * The model that answered last in this turn (the chat makes a provider per turn), so the chat says once per turn
   * when Anthropic's fallback took over, not on every reply.
   */
  let answeredBy = model;
  return {
    id: 'anthropic',
    sendsImages: true,
    async complete(req: ProviderRequest): Promise<ProviderReply> {
      const features = featuresFor(model);
      for (;;) {
        const body = anthropicBody(model, req, features);
        const replayed = body.messages.some((m) => m.role === 'assistant' && m.content.some((b) => /^(redacted_)?thinking$/.test((b as { type: string }).type)));
        let res: unknown;
        try {
          res = await io.chat(crypto.randomUUID(), body, req.signal);
        } catch (e) {
          const drop = refusedFeature(e, features, replayed);
          if (!drop) throw e;
          features.delete(drop);
          if (!refusedBy.has(model)) refusedBy.set(model, new Set());
          refusedBy.get(model)!.add(drop);
          continue;
        }
        const reply = parseAnthropicReply(res);
        const by = fallbackModel(res) ?? model;
        // Tagged with the model as the request named it (Anthropic may answer an alias with a dated id), or the fallback
        // model that answered: only that model gets these blocks back.
        if (reply.extra) reply.extra[RAW_MODEL] = by;
        if (by !== answeredBy && reply.stopReason !== 'refusal') {
          reply.notice =
            by === model
              ? `${model} is answering again.`
              : `${model} declined this request, so ${by} answered it (Anthropic's fallback for requests its safety checks decline).`;
          answeredBy = by;
        }
        if (reply.text) req.onText(reply.text);
        return reply;
      }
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
