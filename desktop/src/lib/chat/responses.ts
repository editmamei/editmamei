// OpenAI's Responses API, for providers whose newer models take tools only there. The request is stateless: the
// provider stores nothing (Rust forces `store: false`), so the whole conversation goes each time, and a reasoning
// model's encrypted reasoning goes back with it to keep its train of thought between tool calls.
import { NO_IMAGE_NOTE, OLDER_IMAGE_NOTE, olderNote } from './images';
import { newestDocIndex, sendable, textWithoutPdfText } from './documents';
import type { ChatMsg, DocumentPart, ProviderReply, ToolCall, ToolSpec, Usage } from './types';

/** Where a reasoning model's kept reasoning items ride on the assistant message. */
export const REASONING_KEY = 'responses_reasoning';
/** The model that made the kept reasoning: another model can't read it (its encrypted content is bound to the model). */
export const REASONING_MODEL_KEY = 'responses_reasoning_model';

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

type InPart =
  | { type: 'input_text'; text: string }
  | { type: 'input_image'; image_url: string }
  | { type: 'input_file'; filename: string; file_data: string };

type Item =
  | { role: 'user'; content: string | InPart[] }
  | { role: 'assistant'; content: string }
  | { type: 'function_call'; call_id: string; name: string; arguments: string }
  | { type: 'function_call_output'; call_id: string; output: string }
  | Record<string, unknown>;

const imagePart = (i: { data: string; mimeType: string }): InPart => ({ type: 'input_image', image_url: `data:${i.mimeType};base64,${i.data}` });
const filePart = (d: DocumentPart): InPart => ({ type: 'input_file', filename: d.name, file_data: `data:application/pdf;base64,${d.data}` });

export interface ResponsesInputOptions {
  /** Messages whose images are sent (the caller's image budget). */
  keptImages: Set<number>;
  /** The model gets the images of the whole chat, so one that stays behind did not fit. */
  wholeChat?: boolean;
  sendsImages: boolean;
  /** The saved provider and model: kept reasoning goes back only to the provider and model that made it. */
  providerId: string;
  model: string;
  sendsFiles: boolean;
  /** Send kept reasoning items back (off once a provider refuses them). */
  carryReasoning: boolean;
  /** Kept reasoning that was refused, and stays out. */
  unreadable?: { has(kept: object): boolean };
}

/** The kept reasoning of an answer that would go back to this provider and model, as it is kept. */
export function reasoningToSend(m: ChatMsg, o: Pick<ResponsesInputOptions, 'providerId' | 'model' | 'unreadable'>): unknown[] | undefined {
  // It only goes back with the reply it led to (on its own it is refused).
  if (m.role !== 'assistant' || !(m.text.trim() || m.toolCalls.length)) return undefined;
  if (!o.providerId || m.extraFrom !== o.providerId || m.extra?.[REASONING_MODEL_KEY] !== o.model) return undefined;
  const kept = m.extra[REASONING_KEY];
  return Array.isArray(kept) && !o.unreadable?.has(kept) ? kept : undefined;
}

/**
 * The conversation as Responses input items. Function outputs carry text only, so images from tool results follow
 * the group of results as one user message, as on Chat Completions.
 */
export function toResponsesInput(messages: ChatMsg[], o: ResponsesInputOptions): Item[] {
  const out: Item[] = [];
  const docsAt = o.sendsFiles ? newestDocIndex(messages) : -1;
  let held: InPart[] = [];
  let heldBy = '';
  const flush = () => {
    if (held.length) out.push({ role: 'user', content: [{ type: 'input_text', text: `Image returned by ${heldBy}.` }, ...held] });
    held = [];
  };
  for (const [idx, m] of messages.entries()) {
    if (m.role !== 'tool') flush();
    const note = !o.sendsImages ? NO_IMAGE_NOTE : o.keptImages.has(idx) ? '' : o.wholeChat ? olderNote(m) : OLDER_IMAGE_NOTE;
    if (m.role === 'user') {
      const docs = idx === docsAt ? sendable(m.documents ?? []) : [];
      const text = docs.length ? textWithoutPdfText(m.text, docs) : m.text;
      const images = (m.images ?? []).filter((i) => IMAGE_TYPES.has(i.mimeType));
      const shown = images.length && !note ? images.map(imagePart) : [];
      const said = m.images?.length && note ? `${text}\n${note}` : text;
      if (!shown.length && !docs.length) out.push({ role: 'user', content: said });
      else out.push({ role: 'user', content: [{ type: 'input_text', text: said }, ...shown, ...docs.map(filePart)] });
    } else if (m.role === 'assistant') {
      if (o.carryReasoning) out.push(...reasoningItems(reasoningToSend(m, o)));
      if (m.text.trim()) out.push({ role: 'assistant', content: m.text });
      for (const c of m.toolCalls) {
        out.push({ type: 'function_call', call_id: c.id, name: c.name, arguments: JSON.stringify(c.args ?? {}) });
      }
    } else if (m.role === 'tool') {
      out.push({ type: 'function_call_output', call_id: m.callId, output: (m.text || '(no output)') + (m.images.length && note ? `\n${note}` : '') });
      const images = m.images.filter((i) => IMAGE_TYPES.has(i.mimeType));
      if (images.length && !note) {
        held.push(...images.map(imagePart));
        heldBy = m.name;
      }
    }
  }
  flush();
  return out;
}

/** Function tools; not strict, since tool schemas don't follow strict mode's rules (every field required, no extras). */
export function toResponsesTools(tools: ToolSpec[]) {
  return tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.inputSchema, strict: false }));
}

/** Reasoning items that can go back: only the fields the API takes, and only with their encrypted content. */
function reasoningItems(raw: unknown): Record<string, unknown>[] {
  if (!Array.isArray(raw)) return [];
  const out: Record<string, unknown>[] = [];
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const o = r as Record<string, unknown>;
    if (o.type !== 'reasoning' || typeof o.encrypted_content !== 'string') continue;
    out.push({
      type: 'reasoning',
      ...(typeof o.id === 'string' ? { id: o.id } : {}),
      summary: Array.isArray(o.summary) ? o.summary : [],
      encrypted_content: o.encrypted_content
    });
  }
  return out;
}

function parseArguments(raw: unknown): { args: Record<string, unknown>; invalid?: string } {
  if (raw === undefined || raw === null || raw === '') return { args: {} };
  let v: unknown = raw;
  if (typeof raw === 'string') {
    try {
      v = JSON.parse(raw);
    } catch {
      return { args: {}, invalid: 'The arguments of this call were not valid JSON, so it was not run. Call the tool again with a JSON object of arguments.' };
    }
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) {
    return { args: {}, invalid: 'The arguments of this call were not a JSON object, so it was not run. Call the tool again with a JSON object of arguments.' };
  }
  return { args: v as Record<string, unknown> };
}

const tokens = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);

export function responsesUsage(u: unknown): Usage | undefined {
  if (!u || typeof u !== 'object') return undefined;
  const o = u as Record<string, unknown>;
  const input = tokens(o.input_tokens);
  if (input === undefined) return undefined;
  const details = o.input_tokens_details as Record<string, unknown> | null | undefined;
  const cached = tokens(details && typeof details === 'object' ? details.cached_tokens : undefined);
  return { input, output: tokens(o.output_tokens) ?? 0, ...(cached !== undefined ? { cached: Math.min(cached, input) } : {}) };
}

/** Text, tool calls and reasoning to keep out of a Responses answer. */
export function parseResponsesReply(res: unknown): ProviderReply {
  const r = (res ?? {}) as Record<string, any>;
  const output = r.output;
  if (!Array.isArray(output)) {
    const msg = r.error?.message;
    if (typeof msg === 'string') throw new Error(`The provider said: ${msg.slice(0, 300)}`);
    throw new Error('The provider sent a reply the app does not understand.');
  }
  let text = '';
  let refusal = '';
  const toolCalls: ToolCall[] = [];
  const reasoning: unknown[] = [];
  for (const item of output) {
    if (!item || typeof item !== 'object') continue;
    if (item.type === 'message' && Array.isArray(item.content)) {
      for (const p of item.content) {
        if (p?.type === 'output_text' && typeof p.text === 'string') text += p.text;
        else if (p?.type === 'refusal' && typeof p.refusal === 'string') refusal += p.refusal;
      }
    } else if (item.type === 'function_call') {
      if (typeof item.name !== 'string' || !item.name) continue;
      const { args, invalid } = parseArguments(item.arguments);
      toolCalls.push({
        id: typeof item.call_id === 'string' && item.call_id ? item.call_id : crypto.randomUUID(),
        name: item.name,
        args,
        ...(invalid ? { invalid } : {})
      });
    } else if (item.type === 'reasoning') {
      reasoning.push(item);
    }
  }
  if (!text.trim() && refusal) text = refusal;
  const kept = reasoningItems(reasoning);
  const usage = responsesUsage(r.usage);
  const cut = r.status === 'incomplete' && r.incomplete_details?.reason === 'max_output_tokens';
  return {
    text,
    toolCalls,
    ...(cut ? { stopReason: 'length' as const } : {}),
    ...(kept.length ? { extra: { [REASONING_KEY]: kept } } : {}),
    ...(usage ? { usage } : {})
  };
}
