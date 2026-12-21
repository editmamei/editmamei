// The providers' transports for a server (or any place with fetch): the same request rules and error sentences as the
// app's Rust commands (desktop/src-tauri/src/ai.rs and providers.rs), so the providers' retries read them the same way.
// The app itself never uses these: its keys stay in Rust.
import { CancelledError } from './types';
import type { AnthropicIO } from './anthropic';
import { isEditmameiAiBase, type OpenAIIO } from './openai';

type Body = Record<string, unknown>;
type Fetch = typeof fetch;

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_VERSION = '2023-06-01';
const DEFAULT_MAX_TOKENS = 4096;
const MAX_TOKENS_CAP = 16_000;
/** The beta features a request may ask for (as `betas` in the body; sent as the `anthropic-beta` header). */
export const ANTHROPIC_BETAS = ['thinking-display-updates-2026-08-18', 'thinking-binding-controls-2026-08-01', 'server-side-fallback-2026-07-01'];
/** Editmamei AI answers this when every model it runs is at capacity: worth one more try after a short wait. */
const EDITMAMEI_AI_RETRY_MS = 5000;

const asObject = (v: unknown): Body => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Body) : {});
const clampTokens = (out: Body, k: string, fallback?: number) => {
  const n = out[k];
  if (typeof n === 'number' && Number.isInteger(n) && n >= 0) out[k] = Math.min(Math.max(n, 1), MAX_TOKENS_CAP);
  else if (fallback !== undefined) out[k] = fallback;
  else delete out[k];
};
const truncate = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}…` : s);
const scrub = (s: string, key: string | undefined) => (key ? s.split(key).join('***') : s);

/** The provider's own message in an error body, if it has one. */
function providerMessage(text: string): string {
  try {
    const v = JSON.parse(text) as unknown;
    const one = Array.isArray(v) ? v[0] : v;
    const m = (asObject(asObject(one).error).message as unknown) ?? '';
    return typeof m === 'string' ? m : '';
  } catch {
    return '';
  }
}

const errorCodeOf = (text: string): string => {
  try {
    const c = asObject(asObject(JSON.parse(text)).error).code;
    return typeof c === 'string' ? c : '';
  } catch {
    return '';
  }
};

async function send(f: Fetch, url: string, headers: Record<string, string>, body: Body, signal: AbortSignal): Promise<Response> {
  try {
    return await f(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
  } catch (e) {
    if (signal.aborted || (e instanceof Error && e.name === 'AbortError')) throw new CancelledError();
    throw e;
  }
}

/** The Messages request for a body the Anthropic provider built: `betas` become the header, no streaming. */
export function anthropicRequest(apiKey: string, body: unknown): { headers: Record<string, string>; body: Body } {
  const out = { ...asObject(body) };
  const asked = Array.isArray(out.betas) ? out.betas : [];
  delete out.betas;
  clampTokens(out, 'max_tokens', DEFAULT_MAX_TOKENS);
  out.stream = false;
  const headers: Record<string, string> = { 'x-api-key': apiKey, 'anthropic-version': ANTHROPIC_VERSION, 'content-type': 'application/json' };
  const betas = ANTHROPIC_BETAS.filter((b) => asked.includes(b));
  if (betas.length) headers['anthropic-beta'] = betas.join(',');
  return { headers, body: out };
}

export interface FetchAnthropicOptions {
  apiKey: string;
  /** Left out: Anthropic's Messages address. */
  url?: string;
  fetch?: Fetch;
}

export function fetchAnthropicIO(o: FetchAnthropicOptions): AnthropicIO {
  const f = o.fetch ?? fetch;
  return {
    async chat(_id, body, signal) {
      const req = anthropicRequest(o.apiKey, body);
      const res = await send(f, o.url ?? ANTHROPIC_URL, req.headers, req.body, signal);
      const text = await res.text();
      if (res.status !== 200) {
        const msg = truncate(scrub(providerMessage(text), o.apiKey), 300);
        if (res.status === 401 || res.status === 403) throw new Error('Anthropic did not accept the API key.');
        if (res.status === 429) throw new Error(`Anthropic says the rate limit was reached. ${msg}`.trim());
        throw new Error(`Anthropic answered with status ${res.status}. ${msg}`.trim());
      }
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw new Error('Anthropic sent an unreadable answer.');
      }
    }
  };
}

/** The Chat Completions or Responses body for one the OpenAI provider built: no streaming, nothing stored at the provider. */
export function openaiBody(body: unknown, api: 'chat' | 'responses'): Body {
  const out = { ...asObject(body) };
  const key = out.prompt_cache_key;
  if (key !== undefined && !(typeof key === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(key))) delete out.prompt_cache_key;
  if (api === 'chat') {
    clampTokens(out, 'max_tokens');
    clampTokens(out, 'max_completion_tokens');
  } else {
    clampTokens(out, 'max_output_tokens');
    // Function tools only: Responses also takes hosted tools that would send the conversation somewhere else.
    if (Array.isArray(out.tools)) out.tools = out.tools.filter((t) => asObject(t).type === 'function');
    out.store = false;
  }
  out.stream = false;
  return out;
}

export interface FetchOpenAIOptions {
  /** The provider's name, as error sentences say it. */
  name: string;
  /** The address up to and including the version, as saved providers have it (https://api.example.com/v1). */
  baseUrl: string;
  apiKey?: string;
  /** More headers for every request (a sign-in the provider takes in place of a key). */
  headers?: Record<string, string>;
  fetch?: Fetch;
  /** Waits before Editmamei AI's one retry; tests pass a short one. */
  sleep?: (ms: number) => Promise<void>;
}

/** Editmamei AI's own wording for the answers the person can act on (the same as the app's). */
function editmameiAiFailure(status: number, text: string): string | undefined {
  const code = errorCodeOf(text);
  let type = '';
  try {
    const t = asObject(asObject(JSON.parse(text)).error).type;
    type = typeof t === 'string' ? t : '';
  } catch {
    /* not JSON */
  }
  if (status === 402 || type === 'insufficient_balance' || code === 'insufficient_balance') return 'Out of Editmamei AI balance. Ask Editmamei for a top-up.';
  if (status === 401) return "The Editmamei AI key isn't valid.";
  if (status === 503 && code === 'service_disabled') return 'Editmamei AI is paused for now (status 503). Try again later.';
  if (status === 503) return 'Editmamei AI is busy right now (status 503). Try again in a minute.';
  if (status === 429) return "Editmamei AI's rate limit was reached: too many requests at once. Wait a moment, then try again.";
  if (status === 400 && code === 'invalid_image') return "Editmamei AI couldn't use the photo preview it was sent. Try again with a new preview.";
  return undefined;
}

export function fetchOpenAIIO(o: FetchOpenAIOptions): OpenAIIO {
  const f = o.fetch ?? fetch;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const base = o.baseUrl.trim().replace(/\/+$/, '');
  const hosted = isEditmameiAiBase(base);
  return {
    async chat(_id, _providerId, body, signal, api = 'chat') {
      const headers: Record<string, string> = { 'content-type': 'application/json', ...(o.headers ?? {}) };
      if (o.apiKey) headers.authorization = `Bearer ${o.apiKey}`;
      const url = `${base}/${api === 'responses' ? 'responses' : 'chat/completions'}`;
      const out = openaiBody(body, api);
      let res = await send(f, url, headers, out, signal);
      let text = await res.text();
      if (hosted && res.status === 503 && errorCodeOf(text) === 'upstream_unavailable') {
        await sleep(EDITMAMEI_AI_RETRY_MS);
        if (signal.aborted) throw new CancelledError();
        res = await send(f, url, headers, out, signal);
        text = await res.text();
      }
      if (res.status !== 200) {
        const own = hosted ? editmameiAiFailure(res.status, text) : undefined;
        if (own) throw new Error(own);
        const msg = truncate(scrub(providerMessage(text), o.apiKey).trim(), 300);
        if (res.status === 401 || res.status === 403) throw new Error(`${o.name} did not accept the API key (status ${res.status}). ${msg}`.trim());
        if (res.status === 429) throw new Error(`${o.name} says the rate limit was reached (status 429). ${msg}`.trim());
        throw new Error(`${o.name} answered with status ${res.status}. ${msg}`.trim());
      }
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw new Error(`${o.name} sent an unreadable answer.`);
      }
    }
  };
}
