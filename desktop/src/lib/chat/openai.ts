// OpenAI-compatible provider (Chat Completions or Responses). The app reaches it through the Rust command
// (openai-tauri.ts), so the key and the address stay in Rust; a server reaches it with fetchOpenAIIO.
import { getsWholeChat, IMAGES, imagesLeftOut, imagesOf, NO_IMAGE_NOTE, OLDER_IMAGE_NOTE, olderNote, newestImageIndex } from './images';
import {
  type ChatMsg,
  type Provider,
  type ProviderReply,
  type ProviderRequest,
  type ToolCall,
  type DocumentPart,
  type ToolSpec,
  type Usage
} from './types';
import { newestDocIndex, sendable, textWithoutPdfText } from './documents';
import { REASONING_MODEL_KEY, parseResponsesReply, reasoningToSend, toResponsesInput, toResponsesTools } from './responses';

/** The most tools a request lists; several providers refuse more. */
export const MAX_OPENAI_TOOLS = 128;

/** A provider the user saved. The list is kept by Rust; the key is never part of it. */
export interface SavedProvider {
  id: string;
  kind: 'openai-compatible';
  name: string;
  base_url: string;
  model: string;
  sends_images: boolean;
  api: ApiChoice;
  reasoning: ReasoningSetting;
  /** The models switched on for the chat (Rust gives an older one-model entry its model here). */
  models: ProviderModel[];
}

/** What is known about a model. Each fact is absent until the provider's list or the person says. */
export interface ModelInfo {
  context_window?: number;
  max_output?: number;
  tools?: boolean;
  images?: boolean;
  reasoning?: boolean;
}

/** A model switched on for a saved provider: what the list reported, what the person set (wins), and its API and effort. */
export interface ProviderModel {
  id: string;
  reported: ModelInfo;
  own: ModelInfo;
  api: ApiChoice;
  effort: ReasoningSetting;
}

/** One entry of a provider's model list, with what the list said about it. */
export interface ModelListing {
  id: string;
  name?: string;
  info: ModelInfo;
}

/** Which OpenAI API the chat uses. Automatic starts on Chat Completions and moves to Responses when asked to. */
export type ApiChoice = 'auto' | 'chat' | 'responses';
export type ReasoningSetting = 'default' | 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';

export const API_CHOICES: { value: ApiChoice; label: string }[] = [
  { value: 'auto', label: 'Automatic' },
  { value: 'chat', label: 'Chat Completions' },
  { value: 'responses', label: 'Responses' }
];

export const REASONING_SETTINGS: { value: ReasoningSetting; label: string }[] = [
  { value: 'default', label: "The provider's default" },
  { value: 'none', label: 'Off' },
  { value: 'minimal', label: 'Minimal' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'Extra high' }
];

export interface ProviderPreset {
  id: string;
  name: string;
  baseUrl: string;
  /** Filled in when the preset is chosen (otherwise the person picks a model). */
  model?: string;
  /** Defaults to on. */
  sendsImages?: boolean;
}

/** The hosted Editmamei AI address. Its key is kept by Rust in a file, and it gets the shorter tool list. */
export const EDITMAMEI_AI_BASE = 'https://ai.editmamei.com/v1';
/** The model a key for Editmamei AI starts with. */
export const EDITMAMEI_AI_MODEL = 'editmamei-ai';

/** Whether a saved provider's address is Editmamei AI (Rust applies the same exact rule to the key). */
export const isEditmameiAiBase = (baseUrl: string): boolean => baseUrl.trim().replace(/\/+$/, '') === EDITMAMEI_AI_BASE;

export const PROVIDER_PRESETS: ProviderPreset[] = [
  { id: 'editmamei-ai', name: 'Editmamei AI', baseUrl: EDITMAMEI_AI_BASE, model: EDITMAMEI_AI_MODEL, sendsImages: true },
  { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1' },
  { id: 'gemini', name: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai' },
  { id: 'openrouter', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1' }
];

/** Whether the address is this computer (a provider there may need no key). Rust enforces the real rule. */
export function isLocalBase(baseUrl: string): boolean {
  try {
    return ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(baseUrl).hostname);
  } catch {
    return false;
  }
}

export interface OpenAIIO {
  /** One request to the saved provider (Chat Completions unless `api` says Responses); resolves with the response JSON. */
  chat(id: string, providerId: string, body: unknown, signal: AbortSignal, api?: 'chat' | 'responses'): Promise<unknown>;
}

export interface OpenAIOptions {
  providerId: string;
  model: string;
  /** Images are sent to the model (off for a text-only model). */
  sendsImages: boolean;
  /** How many images a request may carry (imageBudget says which go); left out, only the newest message's go (the default). */
  maxImages?: number;
  /** Try PDFs as files (OpenAI's file input); a provider that refuses them gets their text from then on. */
  sendsFiles?: boolean;
  /** Left out: Chat Completions only (Editmamei AI with a key, and its open models). */
  api?: ApiChoice;
  /** Left out or 'default': no effort is sent. */
  reasoning?: ReasoningSetting;
  /** How this provider's prompt cache is helped (promptCacheFor); left out, nothing is sent for it. */
  cache?: PromptCache;
  /**
   * The provider is known to take every field that is sent, so a refusal is about this one request: it says nothing about
   * the next, or about another person's chat in the same process. Refused reasoning is left out alone, and stays out.
   */
  takesAll?: boolean;
}

/**
 * Prompt caching beyond what a provider does on its own. `marks`: cache breakpoints on the system prompt and the newest
 * user message, for a provider that caches only where told (Claude models through OpenRouter). `key`: a routing hint that
 * sends a person's requests to the machine that holds their cached prefix, for providers that document the field.
 */
export interface PromptCache {
  marks?: boolean;
  key?: string;
}

/** One key for every chat of this app: a person sends far fewer requests than one key's share of a cache machine. */
export const PROMPT_CACHE_KEY = 'editmamei-desktop';

/** Hosts that document `prompt_cache_key` (OpenAI, xAI, Together, Mistral). Others may refuse a field they don't know. */
const PROMPT_CACHE_KEY_HOSTS = new Set(['api.openai.com', 'api.x.ai', 'api.together.xyz', 'api.together.ai', 'api.mistral.ai']);

/**
 * What a saved provider gets for prompt caching. Every other provider (Gemini, DeepSeek, Groq, a local server,
 * Editmamei AI with a key) caches a repeated prefix on its own or not at all, so it gets nothing new: the request's
 * tools and system prompt already come first and unchanged on every round.
 */
export function promptCacheFor(baseUrl: string, model: string): PromptCache | undefined {
  let host = '';
  try {
    host = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return undefined;
  }
  if (host === 'openrouter.ai') return model.toLowerCase().startsWith('anthropic/') ? { marks: true } : undefined;
  return PROMPT_CACHE_KEY_HOSTS.has(host) ? { key: PROMPT_CACHE_KEY } : undefined;
}

/** A prompt-cache breakpoint on a content part (Anthropic's form, which OpenRouter passes on for Claude models). */
const CACHE = { type: 'ephemeral' } as const;

type Part = (
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }
  | { type: 'file'; file: { filename: string; file_data: string } }
) & { cache_control?: typeof CACHE };

const filePart = (d: DocumentPart): Part => ({
  type: 'file',
  file: { filename: d.name, file_data: `data:application/pdf;base64,${d.data}` }
});

type OMsg =
  | { role: 'system'; content: string | Part[] }
  | { role: 'user'; content: string | Part[] }
  | {
      role: 'assistant';
      content: string | null;
      tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[];
      [extra: string]: unknown;
    }
  | { role: 'tool'; tool_call_id: string; content: string };

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

const imagePart = (i: { data: string; mimeType: string }): Part => ({
  type: 'image_url',
  image_url: { url: `data:${i.mimeType};base64,${i.data}` }
});

/**
 * System message first, then the conversation. Tool messages carry text only, so images from tool results follow
 * the group of results as one user message. Only the newest message with images keeps them; older ones become a note.
 */
export function toOpenAIMessages(
  system: string,
  messages: ChatMsg[],
  sendsImages: boolean,
  providerId = '',
  maxImages?: number,
  sendsFiles = false
): OMsg[] {
  // Kept provider fields go back only to the provider that sent them; another one may reject unknown fields.
  const mine = (from: string | undefined) => !!providerId && from === providerId;
  const out: OMsg[] = [{ role: 'system', content: system }];
  const kept = !sendsImages
    ? new Set<number>()
    : maxImages === undefined
      ? new Set([newestImageIndex(messages)])
      : imageBudget(messages, maxImages);
  const wholeChat = maxImages !== undefined && getsWholeChat(maxImages);
  const docsAt = sendsFiles ? newestDocIndex(messages) : -1;
  let held: Part[] = [];
  let heldBy = '';
  const flush = () => {
    if (held.length) out.push({ role: 'user', content: [{ type: 'text', text: `Image returned by ${heldBy}.` }, ...held] });
    held = [];
  };
  for (const [idx, m] of messages.entries()) {
    if (m.role !== 'tool') flush();
    const note = !sendsImages ? NO_IMAGE_NOTE : kept.has(idx) ? '' : wholeChat ? olderNote(m) : OLDER_IMAGE_NOTE;
    if (m.role === 'user') {
      const docs = idx === docsAt ? sendable(m.documents ?? []) : [];
      const text = docs.length ? textWithoutPdfText(m.text, docs) : m.text;
      const images = (m.images ?? []).filter((i) => IMAGE_TYPES.has(i.mimeType));
      const shown = images.length && !note ? images.map(imagePart) : [];
      const said = m.images?.length && note ? `${text}\n${note}` : text;
      if (!shown.length && !docs.length) {
        out.push({ role: 'user', content: said });
      } else {
        out.push({ role: 'user', content: [{ type: 'text', text: said }, ...shown, ...docs.map(filePart)] });
      }
    } else if (m.role === 'assistant') {
      if (!m.text.trim() && !m.toolCalls.length) continue;
      out.push({
        role: 'assistant',
        content: m.text.trim() ? m.text : null,
        ...(mine(m.extraFrom) ? (pickFields(m.extra ?? {}, REPLY_EXTRA_FIELDS) ?? {}) : {}),
        ...(m.toolCalls.length
          ? {
              tool_calls: m.toolCalls.map((c) => ({
                id: c.id,
                type: 'function' as const,
                function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) },
                ...(mine(c.extraFrom) ? (pickFields(c.extra ?? {}, CALL_EXTRA_FIELDS) ?? {}) : {})
              }))
            }
          : {})
      });
    } else if (m.role === 'tool') {
      out.push({
        role: 'tool',
        tool_call_id: m.callId,
        content: (m.text || '(no output)') + (m.images.length && note ? `\n${note}` : '')
      });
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

/**
 * Adds cache breakpoints to built messages: on the system prompt (which, after the tools, is most of every request) and
 * on the newest message when it is the person's. A tool result's content is plain text, so a round that ends in tool
 * results keeps only the system breakpoint. Empty text is never marked (an empty block is refused).
 */
export function withCacheMarks(messages: OMsg[]): OMsg[] {
  const out = messages.map((m) => ({ ...m })) as OMsg[];
  const sys = out[0];
  if (sys?.role === 'system' && typeof sys.content === 'string' && sys.content) {
    sys.content = [{ type: 'text', text: sys.content, cache_control: CACHE }];
  }
  const last = out[out.length - 1];
  if (out.length > 1 && last.role === 'user') {
    if (typeof last.content === 'string') {
      if (last.content) last.content = [{ type: 'text', text: last.content, cache_control: CACHE }];
    } else if (last.content.length) {
      last.content = [...last.content.slice(0, -1), { ...last.content[last.content.length - 1], cache_control: CACHE }];
    }
  }
  return out;
}

/**
 * The messages whose images are sent. A model with room for those of a whole chat (getsWholeChat) gets them all, up to
 * what one request can hold (imagesLeftOut). Any other gets the newest, as many whole messages as fit in `max` images and
 * in one request (always the newest one). Earlier images stay in place instead of turning into notes each time a new one
 * arrives, so the conversation's start doesn't change from call to call: the provider's prompt cache keeps working, and
 * the model still has the "before" to compare with.
 */
export function imageBudget(messages: ChatMsg[], max: number): Set<number> {
  const kept = new Set<number>();
  if (getsWholeChat(max)) {
    const leftOut = imagesLeftOut(messages);
    for (const [i, m] of messages.entries()) if (imagesOf(m).length && !leftOut.has(i)) kept.add(i);
    return kept;
  }
  let used = 0;
  let size = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== 'user' && m.role !== 'tool') continue;
    const images = imagesOf(m);
    if (!images.length) continue;
    used += images.length;
    size += images.reduce((sum, im) => sum + im.data.length, 0);
    if (kept.size && (used > max || size > IMAGES.FULL.size)) break;
    kept.add(i);
  }
  return kept;
}

/**
 * No message with more than `max` images: the first ones stay, and the model is told about the others. A request with
 * more is refused, and the message would be sent again with every later one.
 */
export function withinImageLimit(messages: ChatMsg[], max: number): ChatMsg[] {
  return messages.map((m) => {
    if (m.role !== 'user' && m.role !== 'tool') return m;
    const images = (m.images ?? []).filter((i) => IMAGE_TYPES.has(i.mimeType));
    if (images.length <= max) return m;
    const note = `[You see the first ${max} of these ${images.length} images. Tell the person, and ask for the others in another message if you need them.]`;
    return { ...m, images: images.slice(0, max), text: m.text ? `${m.text}\n${note}` : note };
  });
}

/** Editmamei AI takes up to 4 images a request (its MAX_IMAGES): the newest previews stay in the conversation. */
export const EDITMAMEI_AI_MAX_IMAGES = 4;

export function toOpenAITools(tools: ToolSpec[]) {
  return capTools(tools).map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.inputSchema }
  }));
}

export const capTools = <T>(tools: T[]): T[] => tools.slice(0, MAX_OPENAI_TOOLS);

/** `arguments` is a JSON string; anything that is not an object is reported back to the model, not run. */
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

/** Reply fields some providers require back unchanged on the next request (OpenRouter reasoning models). */
const REPLY_EXTRA_FIELDS = ['reasoning_details'];
/** Call fields some providers require back unchanged (Gemini's thought signature is in `extra_content`). */
const CALL_EXTRA_FIELDS = ['extra_content'];

function pickFields(o: Record<string, unknown>, keys: string[]): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {};
  for (const k of keys) if (o[k] !== undefined && o[k] !== null) out[k] = o[k];
  return Object.keys(out).length ? out : undefined;
}

/** Text and tool calls out of a Chat Completions response. */
export function parseOpenAIReply(res: unknown): ProviderReply {
  const choice = (res as { choices?: unknown })?.choices;
  // Some routers answer 200 with an error body and no choices when the model behind them failed.
  const err = (res as { error?: { message?: unknown } } | null)?.error;
  if (!Array.isArray(choice) && err && typeof err.message === 'string') {
    throw new Error(`The provider said: ${err.message.slice(0, 300)}`);
  }
  const first = Array.isArray(choice) ? (choice[0] as Record<string, any> | undefined) : undefined;
  const msg = first?.message;
  if (!msg || typeof msg !== 'object') throw new Error('The provider sent a reply the app does not understand.');
  let text = '';
  if (typeof msg.content === 'string') text = msg.content;
  else if (Array.isArray(msg.content)) {
    text = msg.content.map((p: any) => (p?.type === 'text' && typeof p.text === 'string' ? p.text : '')).join('');
  }
  if (!text.trim() && typeof msg.refusal === 'string') text = msg.refusal;
  const toolCalls: ToolCall[] = [];
  for (const c of Array.isArray(msg.tool_calls) ? msg.tool_calls : []) {
    const name = c?.function?.name;
    if (typeof name !== 'string' || !name) continue;
    const { args, invalid } = parseArguments(c.function.arguments);
    const extra = pickFields(c, CALL_EXTRA_FIELDS);
    toolCalls.push({
      id: typeof c.id === 'string' && c.id ? c.id : crypto.randomUUID(),
      name,
      args,
      ...(invalid ? { invalid } : {}),
      ...(extra ? { extra } : {})
    });
  }
  const extra = pickFields(msg, REPLY_EXTRA_FIELDS);
  const usage = openaiUsage((res as { usage?: unknown }).usage);
  return {
    text,
    toolCalls,
    ...(first?.finish_reason === 'length' ? { stopReason: 'length' as const } : {}),
    ...(extra ? { extra } : {}),
    ...(usage ? { usage } : {})
  };
}

const tokens = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);

/**
 * Chat Completions usage: prompt_tokens and completion_tokens, and the cached part of the prompt where the provider
 * reports it (`prompt_tokens_details.cached_tokens`; DeepSeek's `prompt_cache_hit_tokens`).
 */
export function openaiUsage(u: unknown): Usage | undefined {
  if (!u || typeof u !== 'object') return undefined;
  const o = u as Record<string, unknown>;
  const input = tokens(o.prompt_tokens);
  if (input === undefined) return undefined;
  const details = o.prompt_tokens_details as Record<string, unknown> | null | undefined;
  const cached = tokens(details && typeof details === 'object' ? details.cached_tokens : undefined) ?? tokens(o.prompt_cache_hit_tokens);
  return { input, output: tokens(o.completion_tokens) ?? 0, ...(cached !== undefined ? { cached: Math.min(cached, input) } : {}) };
}

/**
 * A refusal that asks for reasoning to be turned off: some gateways give a reasoning model a default effort, then refuse
 * that effort together with tools on /chat/completions ("Function tools with reasoning_effort are not supported ... set
 * reasoning_effort to 'none'").
 */
export const asksReasoningOff = (message: string): boolean =>
  /status 400\b/.test(message) && /reasoning_effort/i.test(providerSaid(message)) && /\bnone\b/i.test(providerSaid(message));

/** The provider's own words in an error ("<name> answered with status 400. <words>"), so the provider's name never matches. */
const providerSaid = (message: string): string => {
  const m = /status \d{3}\.?/.exec(message);
  return m ? message.slice(m.index + m[0].length) : '';
};

/** A refusal of the request as sent (bad request, too large, unsupported content), as opposed to a failure to reach it. */
export const refusedRequest = (message: string): boolean => /status (400|413|415|422)\b/.test(message);

/** A refusal that points to the Responses API ("use /v1/responses"), as some gateways answer a newer model's tools. */
export const asksResponses = (message: string): boolean =>
  /status 400\b/.test(message) && /(\/responses\b|responses api)/i.test(providerSaid(message));

/** The address has no such API (a provider without Responses). */
const noSuchApi = (message: string): boolean => /status (404|405|501)\b/.test(message);

/** A refusal of the kept reasoning or of asking for it. */
const refusesReasoningItems = (message: string): boolean =>
  refusedRequest(message) && /(include|encrypted|reasoning)/i.test(providerSaid(message));

// What each provider and model pair turned out to need, for the rest of this run (Test connection saves the API).
/** Refused a default reasoning effort with tools on Chat Completions: sent `reasoning_effort: "none"`. */
const reasoningOff = new Set<string>();
/** Refused PDFs as files: they get the PDFs' text instead. */
const filesOff = new Set<string>();
/** On Automatic, asked for the Responses API and took it. */
const toResponses = new Set<string>();
/** On Automatic, asked for the Responses API but has none. */
const responsesMissing = new Set<string>();
/** Refused encrypted reasoning items on the Responses API. */
const reasoningItemsOff = new Set<string>();
/** The kept reasoning that a provider with `takesAll` refused: the lists themselves, as the messages hold them. */
const unreadable = new WeakSet<object>();
/** Refused the prompt-cache key: requests go without it. */
const cacheKeyOff = new Set<string>();

/** An OpenAI-compatible provider; `usedApi` says which API the last request went through. */
export type OpenAIProvider = Provider & { usedApi(): 'chat' | 'responses' };

export function openaiProvider(io: OpenAIIO, opts: OpenAIOptions): OpenAIProvider {
  const pair = `${opts.providerId}|${opts.model}`;
  const choice: ApiChoice = opts.api ?? 'chat';
  let last: 'chat' | 'responses' = choice === 'responses' ? 'responses' : 'chat';
  return {
    id: 'openai-compatible',
    sendsImages: opts.sendsImages,
    usedApi: () => last,
    async complete(asked: ProviderRequest): Promise<ProviderReply> {
      const req = opts.maxImages === undefined ? asked : { ...asked, messages: withinImageLimit(asked.messages, opts.maxImages) };
      let api: 'chat' | 'responses' = choice === 'responses' || (choice === 'auto' && toResponses.has(pair)) ? 'responses' : 'chat';
      let switched = false;
      let missing = false;
      let files = !!opts.sendsFiles && !filesOff.has(pair) && newestDocIndex(req.messages) >= 0;
      let droppedFiles = false;
      let noReasoning = reasoningOff.has(pair);
      let carryReasoning = !reasoningItemsOff.has(pair);
      let droppedReasoning = false;
      let cacheKey = opts.cache?.key && !cacheKeyOff.has(pair) ? opts.cache.key : undefined;
      let droppedKey = false;
      const chosen = opts.reasoning && opts.reasoning !== 'default' ? opts.reasoning : undefined;
      const tools = capTools(req.tools);
      const body = (): Record<string, unknown> => {
        if (api === 'chat') {
          const effort = chosen ?? (noReasoning ? 'none' : undefined);
          const messages = toOpenAIMessages(req.system, req.messages, opts.sendsImages, opts.providerId, opts.maxImages, files);
          return {
            model: opts.model,
            messages: opts.cache?.marks ? withCacheMarks(messages) : messages,
            ...(tools.length ? { tools: toOpenAITools(tools) } : {}),
            ...(effort ? { reasoning_effort: effort } : {}),
            ...(cacheKey ? { prompt_cache_key: cacheKey } : {})
          };
        }
        const keptImages = !opts.sendsImages
          ? new Set<number>()
          : opts.maxImages === undefined
            ? new Set([newestImageIndex(req.messages)])
            : imageBudget(req.messages, opts.maxImages);
        return {
          model: opts.model,
          instructions: req.system,
          input: toResponsesInput(req.messages, { keptImages, wholeChat: opts.maxImages !== undefined && getsWholeChat(opts.maxImages), sendsImages: opts.sendsImages, providerId: opts.providerId, model: opts.model, sendsFiles: files, carryReasoning, unreadable }),
          ...(tools.length ? { tools: toResponsesTools(tools) } : {}),
          ...(chosen ? { reasoning: { effort: chosen } } : {}),
          ...(carryReasoning ? { include: ['reasoning.encrypted_content'] } : {}),
          ...(cacheKey ? { prompt_cache_key: cacheKey } : {})
        };
      };
      /** The kept reasoning in this request. */
      const reasoningSent = () => req.messages.flatMap((m) => {
        const kept = reasoningToSend(m, { providerId: opts.providerId, model: opts.model, unreadable });
        return kept ? [kept] : [];
      });
      let raw: unknown;
      for (let attempt = 0; ; attempt++) {
        try {
          raw = await io.chat(crypto.randomUUID(), opts.providerId, body(), req.signal, api);
          break;
        } catch (e) {
          if (attempt >= 4 || !(e instanceof Error)) throw e;
          const msg = e.message;
          if (api === 'chat' && choice === 'auto' && asksResponses(msg) && !missing && !responsesMissing.has(pair)) {
            api = 'responses';
            switched = true;
          } else if (api === 'responses' && switched && noSuchApi(msg)) {
            // The hint was wrong for this address: back to Chat Completions, where turning reasoning off may still help.
            missing = true;
            api = 'chat';
            switched = false;
          } else if (api === 'chat' && !chosen && !noReasoning && asksReasoningOff(msg)) {
            reasoningOff.add(pair);
            noReasoning = true;
          } else if (api === 'responses' && opts.takesAll) {
            const sent = refusesReasoningItems(msg) ? reasoningSent() : [];
            if (!sent.length) throw e;
            for (const kept of sent) unreadable.add(kept);
          } else if (api === 'responses' && carryReasoning && refusesReasoningItems(msg)) {
            carryReasoning = false;
            droppedReasoning = true;
          } else if (files && refusedRequest(msg)) {
            files = false;
            droppedFiles = true;
          } else if (cacheKey && refusedRequest(msg)) {
            // A provider that checks fields strictly may not take the key, which is only a hint: go on without it.
            cacheKey = undefined;
            droppedKey = true;
          } else {
            throw e;
          }
        }
      }
      // Remembered only once the request without them went through, so an unrelated refusal doesn't turn them off.
      if (droppedFiles) filesOff.add(pair);
      if (droppedReasoning) reasoningItemsOff.add(pair);
      if (droppedKey) cacheKeyOff.add(pair);
      if (switched) toResponses.add(pair);
      if (missing) responsesMissing.add(pair);
      last = api;
      const reply = api === 'responses' ? parseResponsesReply(raw) : parseOpenAIReply(raw);
      if (api === 'responses' && reply.extra) reply.extra[REASONING_MODEL_KEY] = opts.model;
      if (reply.extra) reply.extraFrom = opts.providerId;
      for (const c of reply.toolCalls) if (c.extra) c.extraFrom = opts.providerId;
      if (reply.text) req.onText(reply.text);
      return reply;
    }
  };
}

/** What Test connection found: the API that answered, and the reply. */
export interface ConnectionCheck {
  api: 'chat' | 'responses';
  text: string;
  calledTool: boolean;
}

/**
 * One small request with one tool, the way the chat sends them, through the saved provider's address and key: it
 * finds out whether the model takes tools, and on which API.
 */
export async function testConnection(
  io: OpenAIIO,
  o: { providerId: string; model: string; api: ApiChoice; reasoning: ReasoningSetting }
): Promise<ConnectionCheck> {
  const p = openaiProvider(io, { providerId: o.providerId, model: o.model, sendsImages: false, api: o.api, reasoning: o.reasoning });
  const reply = await p.complete({
    system: 'You are checking a connection. Answer in one word.',
    messages: [{ role: 'user', text: 'Reply with the word OK.' }],
    tools: [{ name: 'check_connection', description: 'Says the connection works. You may call it or just answer.', inputSchema: { type: 'object', properties: {} } }],
    signal: new AbortController().signal,
    onText: () => {}
  } as ProviderRequest);
  return { api: p.usedApi(), text: reply.text.trim().slice(0, 80), calledTool: reply.toolCalls.length > 0 };
}

export interface ProviderDraft {
  id?: string;
  name: string;
  base_url: string;
  model: string;
  sends_images: boolean;
  api: ApiChoice;
  reasoning: ReasoningSetting;
  /** When present, replaces the models switched on. */
  models?: ProviderModel[];
}

export interface ProviderBalance {
  balance_usd: number;
  spent_today_usd: number | null;
}

/** Below this the footer says the balance is running low (a few edits left). */
export const LOW_BALANCE_USD = 0.25;

/** "Editmamei AI balance: $2.61", with a top-up hint once it runs low or out. */
export const balanceLabel = (usd: number): string => {
  const left = Math.max(usd, 0);
  const label = `Editmamei AI balance: $${left.toFixed(2)}`;
  if (left <= 0) return `${label}. Ask Editmamei for a top-up.`;
  return left < LOW_BALANCE_USD ? `${label}, running low. Ask Editmamei for a top-up.` : label;
};
