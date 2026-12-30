// The providers' transports for a server (or any place with fetch): the same request rules and error sentences as the
// app's Rust commands (desktop/src-tauri/src/ai.rs and providers.rs), so the providers' retries read them the same way.
// The app itself never uses these: its keys stay in Rust, and a test keeps this file out of the app.
import { CancelledError } from './types';
import type { AnthropicIO } from './anthropic';
import { isEditmameiAiBase, type OpenAIIO } from './openai';

type Body = Record<string, unknown>;
type Fetch = typeof fetch;

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';
const DEFAULT_MAX_TOKENS = 4096;
const MAX_TOKENS_CAP = 16_000;
/** The largest answer read; a bigger one is refused, not read whole. */
export const MAX_ANSWER_BYTES = 4 * 1024 * 1024;
/** How long one request may take, answer included. */
export const REQUEST_TIMEOUT_MS = 300_000;
/** The beta features a request may ask for (as `betas` in the body; sent as the `anthropic-beta` header). */
export const ANTHROPIC_BETAS = ['thinking-display-updates-2026-08-18', 'thinking-binding-controls-2026-08-01', 'server-side-fallback-2026-07-01'];
/** Editmamei AI answers this when every model it runs is at capacity: worth one more try after a short wait. */
const EDITMAMEI_AI_RETRY_MS = 5000;
const REASONING_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'];

const ANTHROPIC_FIELDS = ['model', 'max_tokens', 'system', 'messages', 'tools', 'temperature', 'thinking', 'output_config', 'fallbacks'];
const CHAT_FIELDS = ['model', 'messages', 'tools', 'tool_choice', 'max_tokens', 'max_completion_tokens', 'temperature', 'reasoning_effort', 'prompt_cache_key'];
const RESPONSES_FIELDS = ['model', 'instructions', 'input', 'tools', 'tool_choice', 'parallel_tool_calls', 'max_output_tokens', 'temperature', 'reasoning', 'include', 'prompt_cache_key'];

const asObject = (v: unknown): Body => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Body) : {});
const pick = (body: unknown, keys: string[]): Body => {
  const src = asObject(body);
  const out: Body = {};
  for (const k of keys) if (Object.prototype.hasOwnProperty.call(src, k)) out[k] = src[k];
  return out;
};
const clampTokens = (out: Body, k: string, fallback?: number) => {
  const n = out[k];
  if (typeof n === 'number' && Number.isInteger(n) && n >= 0) out[k] = Math.min(Math.max(n, 1), MAX_TOKENS_CAP);
  else if (fallback !== undefined) out[k] = fallback;
  else delete out[k];
};
/** The first `max` characters (whole code points), as Rust's `truncate`. */
const truncate = (s: string, max: number) => Array.from(s).slice(0, max).join('');
const scrub = (s: string, key: string | undefined) => (key ? s.split(key).join('***') : s);

/** The provider's own message in an error body, if it has one. */
function providerMessage(text: string, arrays: boolean): string {
  try {
    const v = JSON.parse(text) as unknown;
    const one = arrays && Array.isArray(v) ? v[0] : v;
    const m = asObject(asObject(one).error).message;
    return typeof m === 'string' ? m : '';
  } catch {
    return '';
  }
}

const errorField = (text: string, k: 'code' | 'type'): string => {
  try {
    const c = asObject(asObject(JSON.parse(text)).error)[k];
    return typeof c === 'string' ? c : '';
  } catch {
    return '';
  }
};

/** An address as saved providers have it: https, or http to this computer; no user, query or fragment. */
export function checkedBase(raw: string): string {
  const text = raw.trim();
  if (text.length > 300) throw new Error('The address is too long.');
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error('The address is not a valid URL.');
  }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.protocol === 'http:' && !loopback) throw new Error('http:// is only allowed for this computer (127.0.0.1, localhost or ::1). Use https://.');
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('The address must start with https://.');
  if (!url.hostname) throw new Error('The address needs a host.');
  if (url.username || url.password) throw new Error('The address must not contain a user name or password.');
  if (url.search || url.hash || /[?#]/.test(text)) throw new Error('The address must not have a query or fragment.');
  return url.href.replace(/\/+$/, '');
}

class TimedOut extends Error {}
class ConnectionBroke extends Error {
  constructor() {
    super('The connection broke.');
  }
}

/** One POST with the request time limit, no redirects, and the answer read up to MAX_ANSWER_BYTES. */
async function post(
  f: Fetch,
  url: string,
  headers: Record<string, string>,
  body: Body,
  signal: AbortSignal,
  timeoutMs: number
): Promise<{ status: number; text: string }> {
  const limit = AbortSignal.timeout(timeoutMs);
  const both = AbortSignal.any([signal, limit]);
  let res: Response;
  try {
    res = await f(url, { method: 'POST', headers, body: JSON.stringify(body), signal: both, redirect: 'manual' });
  } catch {
    if (signal.aborted) throw new CancelledError();
    if (limit.aborted) throw new TimedOut();
    throw new Unsent();
  }
  try {
    return { status: res.status, text: await readCapped(res) };
  } catch (e) {
    if (signal.aborted) throw new CancelledError();
    if (limit.aborted) throw new TimedOut();
    if (e instanceof AnswerTooBig) throw e;
    throw new ConnectionBroke();
  }
}

class Unsent extends Error {}

class AnswerTooBig extends Error {
  constructor() {
    super('The answer was larger than this app accepts.');
  }
}

async function readCapped(res: Response): Promise<string> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_ANSWER_BYTES) {
    await res.body?.cancel();
    throw new AnswerTooBig();
  }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_ANSWER_BYTES) {
      await reader.cancel();
      throw new AnswerTooBig();
    }
    parts.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.byteLength;
  }
  return new TextDecoder().decode(all);
}

/** The Messages request for a body the Anthropic provider built: known fields only, `betas` as the header, no streaming. */
export function anthropicRequest(apiKey: string, body: unknown): { headers: Record<string, string>; body: Body } {
  const asked = asObject(body).betas;
  const out = pick(body, ANTHROPIC_FIELDS);
  if (typeof out.model !== 'string' || !Array.isArray(out.messages)) throw new Error('The chat request needs a model and messages.');
  clampTokens(out, 'max_tokens', DEFAULT_MAX_TOKENS);
  out.stream = false;
  const headers: Record<string, string> = { 'x-api-key': apiKey, 'anthropic-version': ANTHROPIC_VERSION, 'content-type': 'application/json' };
  const betas = ANTHROPIC_BETAS.filter((b) => Array.isArray(asked) && asked.includes(b));
  if (betas.length) headers['anthropic-beta'] = betas.join(',');
  return { headers, body: out };
}

export interface FetchAnthropicOptions {
  apiKey: string;
  fetch?: Fetch;
  /** How long one request may take; left out, REQUEST_TIMEOUT_MS. */
  timeoutMs?: number;
}

export function fetchAnthropicIO(o: FetchAnthropicOptions): AnthropicIO {
  const f = o.fetch ?? fetch;
  return {
    async chat(_id, body, signal) {
      const req = anthropicRequest(o.apiKey, body);
      let res;
      try {
        res = await post(f, ANTHROPIC_URL, req.headers, req.body, signal, o.timeoutMs ?? REQUEST_TIMEOUT_MS);
      } catch (e) {
        if (e instanceof Unsent) throw new Error('The request to Anthropic could not be sent.');
        if (e instanceof TimedOut) throw new Error('Anthropic did not answer in time.');
        if (e instanceof AnswerTooBig || e instanceof ConnectionBroke) throw new Error('Anthropic sent an unreadable answer.');
        throw e;
      }
      if (res.status !== 200) {
        const msg = truncate(scrub(providerMessage(res.text, false), o.apiKey), 300);
        if (res.status === 401 || res.status === 403) throw new Error('Anthropic did not accept the API key.');
        if (res.status === 429) throw new Error(`Anthropic says the rate limit was reached. ${msg}`);
        throw new Error(`Anthropic answered with status ${res.status}. ${msg}`);
      }
      try {
        return JSON.parse(res.text) as unknown;
      } catch {
        throw new Error('Anthropic sent an unreadable answer.');
      }
    }
  };
}

/** A Responses function tool with only its own fields; anything else (a hosted tool) is dropped. */
function functionTool(t: unknown): Body | null {
  const o = asObject(t);
  if (o.type !== 'function' || typeof o.name !== 'string') return null;
  const out: Body = { type: 'function', name: o.name };
  if (typeof o.description === 'string') out.description = o.description;
  if (o.parameters && typeof o.parameters === 'object' && !Array.isArray(o.parameters)) out.parameters = o.parameters;
  if (typeof o.strict === 'boolean') out.strict = o.strict;
  return out;
}

const isToolChoice = (v: unknown): boolean =>
  typeof v === 'string'
    ? ['auto', 'none', 'required'].includes(v)
    : Object.keys(asObject(v)).length === 2 && asObject(v).type === 'function' && typeof asObject(v).name === 'string';

/** The Chat Completions or Responses body for one the OpenAI provider built: known fields only, no streaming, nothing stored at the provider. */
export function openaiBody(body: unknown, api: 'chat' | 'responses'): Body {
  const out = pick(body, api === 'chat' ? CHAT_FIELDS : RESPONSES_FIELDS);
  const key = out.prompt_cache_key;
  if (key !== undefined && !(typeof key === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(key))) delete out.prompt_cache_key;
  if (out.temperature !== undefined && typeof out.temperature !== 'number') delete out.temperature;
  if (api === 'chat') {
    if (typeof out.model !== 'string' || !Array.isArray(out.messages)) throw new Error('The chat request needs a model and messages.');
    clampTokens(out, 'max_tokens');
    clampTokens(out, 'max_completion_tokens');
    if (!(typeof out.reasoning_effort === 'string' && REASONING_EFFORTS.includes(out.reasoning_effort))) delete out.reasoning_effort;
  } else {
    if (typeof out.model !== 'string' || !Array.isArray(out.input)) throw new Error('The chat request needs a model and input.');
    if (out.instructions !== undefined && typeof out.instructions !== 'string') delete out.instructions;
    // Function tools only, rebuilt field by field: Responses also takes hosted tools that would send the conversation
    // somewhere other than the provider.
    const tools = Array.isArray(out.tools) ? out.tools.map(functionTool).filter((t): t is Body => t !== null) : [];
    if (tools.length) {
      out.tools = tools;
      if (out.tool_choice !== undefined && !isToolChoice(out.tool_choice)) delete out.tool_choice;
    } else {
      delete out.tools;
      delete out.tool_choice;
    }
    if (out.parallel_tool_calls !== undefined && typeof out.parallel_tool_calls !== 'boolean') delete out.parallel_tool_calls;
    clampTokens(out, 'max_output_tokens');
    const effort = asObject(out.reasoning).effort;
    if (typeof effort === 'string' && REASONING_EFFORTS.includes(effort)) out.reasoning = { effort };
    else delete out.reasoning;
    if (Array.isArray(out.include) && out.include.includes('reasoning.encrypted_content')) out.include = ['reasoning.encrypted_content'];
    else delete out.include;
    out.store = false;
  }
  out.stream = false;
  return out;
}

export interface FetchOpenAIOptions {
  /** The provider's name, as error sentences say it. */
  name: string;
  /** The address up to and including the version (https://api.example.com/v1): https, or http to this computer. */
  baseUrl: string;
  apiKey?: string;
  /** With Editmamei AI: a signed-in person's requests, which may go to the Responses API. A prepaid key's may not. */
  signedIn?: boolean;
  /** More headers for every request (a sign-in the provider takes in place of a key). Ignored with `apiKey`: authorization. */
  headers?: Record<string, string>;
  fetch?: Fetch;
  /** Waits before Editmamei AI's one retry; tests pass a short one. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** How long one request may take; left out, REQUEST_TIMEOUT_MS. */
  timeoutMs?: number;
}

/** Editmamei AI's own wording for the answers the person can act on (the same as the app's). */
function editmameiAiFailure(status: number, text: string): string | undefined {
  const code = errorField(text, 'code');
  if (status === 402 || errorField(text, 'type') === 'insufficient_balance' || code === 'insufficient_balance') return 'Out of Editmamei AI balance. Ask Editmamei for a top-up.';
  if (status === 401) return "The Editmamei AI key isn't valid.";
  if (status === 503 && code === 'service_disabled') return 'Editmamei AI is paused for now (status 503). Try again later.';
  if (status === 503) return 'Editmamei AI is busy right now (status 503). Try again in a minute.';
  if (status === 429) return "Editmamei AI's rate limit was reached: too many requests at once. Wait a moment, then try again.";
  if (status === 400 && code === 'invalid_image') return "Editmamei AI couldn't use the photo preview it was sent. Try again with a new preview.";
  return undefined;
}

const abortableSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((done) => {
    if (signal.aborted) return done();
    const t = setTimeout(finish, ms);
    function finish() {
      clearTimeout(t);
      signal.removeEventListener('abort', finish);
      done();
    }
    signal.addEventListener('abort', finish);
  });

export function fetchOpenAIIO(o: FetchOpenAIOptions): OpenAIIO {
  const f = o.fetch ?? fetch;
  const sleep = o.sleep ?? abortableSleep;
  const base = checkedBase(o.baseUrl);
  const hosted = isEditmameiAiBase(base);
  return {
    async chat(_id, _providerId, body, signal, api = 'chat') {
      if (hosted && api === 'responses' && !o.signedIn) throw new Error('Editmamei AI takes Chat Completions only.');
      const headers: Record<string, string> = { ...(o.headers ?? {}) };
      const drop = (name: string) => {
        for (const k of Object.keys(headers)) if (k.toLowerCase() === name) delete headers[k];
      };
      drop('content-type');
      headers['content-type'] = 'application/json';
      if (o.apiKey) {
        drop('authorization');
        headers.authorization = `Bearer ${o.apiKey}`;
      }
      const url = `${base}/${api === 'responses' ? 'responses' : 'chat/completions'}`;
      const out = openaiBody(body, api);
      const send = async () => {
        try {
          return await post(f, url, headers, out, signal, o.timeoutMs ?? REQUEST_TIMEOUT_MS);
        } catch (e) {
          if (e instanceof Unsent) throw new Error(`${o.name}: The request could not be sent.`);
          if (e instanceof TimedOut) throw new Error(`${o.name} did not answer in time.`);
          if (e instanceof AnswerTooBig || e instanceof ConnectionBroke) throw new Error(`${o.name}: ${e.message}`);
          throw e;
        }
      };
      let res = await send();
      if (hosted && res.status === 503 && errorField(res.text, 'code') === 'upstream_unavailable') {
        await sleep(EDITMAMEI_AI_RETRY_MS, signal);
        if (signal.aborted) throw new CancelledError();
        res = await send();
      }
      if (res.status !== 200) {
        const own = hosted ? editmameiAiFailure(res.status, res.text) : undefined;
        if (own) throw new Error(own);
        const msg = truncate(scrub(providerMessage(res.text, true), o.apiKey).trim(), 300);
        if (res.status === 401 || res.status === 403) throw new Error(`${o.name} did not accept the API key (status ${res.status}). ${msg}`.trim());
        if (res.status === 429) throw new Error(`${o.name} says the rate limit was reached (status 429). ${msg}`.trim());
        throw new Error(`${o.name} answered with status ${res.status}. ${msg}`.trim());
      }
      try {
        return JSON.parse(res.text) as unknown;
      } catch {
        throw new Error(`${o.name} sent an unreadable answer.`);
      }
    }
  };
}
