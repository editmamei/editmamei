// Editmamei AI on the person's own Editmamei account: signed in, the chat has these models with no key to paste, and their
// credits pay. The requests go through Rust (account_ai.rs), which holds the sign-in; this decides what an answer means:
// wait and ask again, or end the turn with a sentence.
import { errorCode, errorText } from '../errors';
import { anthropicProvider } from './anthropic';
import { PAY_TEXT, type PayProblem } from './credits';
import { TurnHalt } from './loop';
import { EDITMAMEI_AI_BASE, EDITMAMEI_AI_MAX_IMAGES, LUNA_OPTIONS, openaiProvider, promptCacheFor } from './openai';
import { CancelledError, type ChatMsg, type Provider } from './types';

/** The models, in the picker's order. The first is the one a new sign-in starts on. */
export const ACCOUNT_MODELS = [
  { id: 'inkling', label: 'Inkling' },
  { id: 'haiku', label: 'Claude Haiku' },
  { id: 'luna', label: 'GPT-6 Luna' }
] as const;
export type AccountModelId = (typeof ACCOUNT_MODELS)[number]['id'];
export const isAccountModel = (id: unknown): id is AccountModelId => ACCOUNT_MODELS.some((m) => m.id === id);

/** Claude Haiku as the core knows it: which request features it takes. The service sets the model itself. */
const HAIKU = 'claude-haiku-5-5';
/** How much Claude thinks here; the core asks for medium. */
const HAIKU_EFFORT = 'high';

/** One answer of the service, whatever its status. */
export interface AccountAnswer {
  status: number;
  body: unknown;
  credits_left: number | null;
}

/** The way to the service: the Rust commands in the app, fakes in the tests. */
export interface AccountIO {
  chat(id: string, model: AccountModelId, body: unknown): Promise<AccountAnswer>;
  cancel(id: string): void;
  /** Waits, or rejects at once when the signal fires. */
  wait(ms: number, signal: AbortSignal): Promise<void>;
}

/** What the screens hear while an answer is on its way. */
export interface AccountEvents {
  /** The credits left after an answer. */
  left(credits: number): void;
  /** The model is busy and this call waits for its turn; `people` share it (0: not known). Null once it no longer waits. */
  waiting(people: number | null): void;
  /** The sign-in is over. */
  signedOut(): void;
}

export const SIGNED_OUT_TEXT = 'Your sign-in has ended. Sign in again to keep editing.';
export const MODEL_BUSY_TEXT =
  'Inkling is very busy right now. Say "continue" to pick up where this stopped, or switch to Claude Haiku at the top of the chat.';
export const RATE_TEXT = 'Editmamei AI is busy right now. Say "continue" in a minute to pick up where this stopped.';
export const DAY_CAP_TEXT = 'Editmamei AI has reached its limit for today. Try again tomorrow, or choose another AI provider.';
export const TOO_LONG_TEXT = 'This is more than Editmamei AI can read at once. Start a new chat, or attach less.';
export const DOWN_TEXT = 'Editmamei AI is not available right now. Try again in a few minutes.';

/** What the chat says while an answer waits for its turn. */
export const queuedText = (people: number): string =>
  people > 1
    ? `Busy right now. ${people} people are sharing Inkling, so this takes a little longer`
    : 'Inkling is busy. Your edit goes on in a moment';

/** Refusals that pass by themselves, and how long to wait before each new try. */
const PASSING: Record<string, readonly number[]> = {
  rate_limited: [5_000, 10_000, 20_000, 30_000],
  upstream_unavailable: [3_000, 10_000]
};
/** The model's limit is shared: people take turns, and the service says when the next one comes. This long at most for one answer. */
const IN_LINE_MS = 4 * 60_000;
/** The wait the service names, within reason; without one, a few seconds. */
const turnIn = (ms: unknown): number => (typeof ms === 'number' && ms > 0 ? Math.min(Math.max(ms, 1_000), 60_000) : 5_000);

interface Refusal {
  code: string;
  message: string;
  wait_ms?: unknown;
  people?: unknown;
}
function refusalOf(body: unknown): Refusal {
  const e = ((body as { error?: unknown } | null)?.error ?? {}) as Record<string, unknown>;
  return {
    code: typeof e.code === 'string' ? e.code : '',
    message: typeof e.message === 'string' ? e.message.slice(0, 300) : '',
    wait_ms: e.wait_ms,
    people: e.people
  };
}

/** How a refusal that will not pass by waiting ends the turn. */
function ending(model: AccountModelId, status: number, r: Refusal): Error {
  if (Object.hasOwn(PAY_TEXT, r.code)) return new TurnHalt(PAY_TEXT[r.code as PayProblem], r.code);
  if (r.code === 'model_busy') return new TurnHalt(MODEL_BUSY_TEXT, r.code);
  if (r.code === 'rate_limited') return new TurnHalt(RATE_TEXT, r.code);
  if (r.code === 'day_cap') return new TurnHalt(DAY_CAP_TEXT, r.code);
  // Too many pictures in one chat has the code of any refused request, and every later message would be refused as well.
  if (r.code === 'too_long' || (status === 400 && r.message === 'Too many images.')) return new TurnHalt(TOO_LONG_TEXT, r.code);
  if (status >= 500) return new Error(DOWN_TEXT);
  // The core reads the status and the words after it: a part of the request that was refused is left out and asked again.
  return new Error(`${model === 'haiku' ? 'Anthropic' : 'Editmamei AI'} answered with status ${status}. ${r.message}`.trim());
}

/** One model request on the person's account: its answer, after any wait the service asks for. */
export async function askAccount(
  model: AccountModelId,
  body: unknown,
  signal: AbortSignal,
  io: AccountIO,
  on: AccountEvents
): Promise<unknown> {
  const send = async (): Promise<AccountAnswer> => {
    if (signal.aborted) throw new CancelledError();
    const id = crypto.randomUUID();
    const onAbort = () => io.cancel(id);
    signal.addEventListener('abort', onAbort);
    try {
      return await io.chat(id, model, body);
    } catch (e) {
      if (errorCode(e) === 'cancelled' || signal.aborted) throw new CancelledError();
      if (errorCode(e) === 'signed_out') {
        on.signedOut();
        throw new TurnHalt(SIGNED_OUT_TEXT, 'signed_out');
      }
      throw new Error(errorText(e));
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  };
  const tries: Record<string, number> = {};
  let inLine = 0;
  let waiting = false;
  try {
    for (;;) {
      const a = await send();
      if (typeof a.credits_left === 'number') on.left(a.credits_left);
      if (a.status === 200) return a.body;
      // Rust renewed the sign-in and the service still refused it: the fault is not the person's, and the sign-in stands.
      // One that ended comes as an error with the code `signed_out`.
      if (a.status === 401) throw new Error(DOWN_TEXT);
      const r = refusalOf(a.body);
      let again: number | undefined;
      if (r.code !== 'model_busy') again = PASSING[r.code]?.[(tries[r.code] = (tries[r.code] ?? 0) + 1) - 1];
      else if (inLine < IN_LINE_MS) inLine += again = turnIn(r.wait_ms);
      if (again === undefined) throw ending(model, a.status, r);
      if (r.code === 'model_busy') {
        waiting = true;
        on.waiting(typeof r.people === 'number' ? r.people : 0);
      }
      try {
        await io.wait(again, signal);
      } catch {
        throw new CancelledError();
      }
    }
  } finally {
    if (waiting) on.waiting(null);
  }
}

/** The request at this app's effort; one that asks for none stays so (the core leaves it out for a model that refused it). */
const thinkingHard = (body: unknown): unknown =>
  typeof body === 'object' && body && 'output_config' in body ? { ...body, output_config: { effort: HAIKU_EFFORT } } : body;

/** The service takes text and images. A PDF's text is in the message already, so the file itself stays out. */
const withoutFiles = (messages: ChatMsg[]): ChatMsg[] =>
  messages.map((m) => (m.role === 'user' && m.documents ? { ...m, documents: undefined } : m));

/** The chat's model on the person's account. `chat` names this chat alone: Luna's calls of one chat find what is cached of it by this. */
export function accountProvider(model: AccountModelId, io: AccountIO, on: AccountEvents, chat?: string): Provider {
  const core = coreProvider(model, io, on, chat);
  return {
    ...core,
    async complete(req) {
      try {
        return await core.complete({ ...req, messages: withoutFiles(req.messages) });
      } catch (e) {
        // The core knows Claude's refusals by this name; the person uses Editmamei AI.
        if (e instanceof Error && e.message.startsWith(CLAUDE_SAID)) throw new Error(`Editmamei AI${e.message.slice('Anthropic'.length)}`);
        throw e;
      }
    }
  };
}

const CLAUDE_SAID = 'Anthropic answered with status ';

function coreProvider(model: AccountModelId, io: AccountIO, on: AccountEvents, chat?: string): Provider {
  if (model === 'haiku')
    return anthropicProvider({ chat: (_id, body, signal) => askAccount('haiku', thinkingHard(body), signal, io, on) }, HAIKU);
  if (model === 'luna')
    return openaiProvider(
      { chat: (_id, _provider, body, signal) => askAccount('luna', body, signal, io, on) },
      { ...LUNA_OPTIONS, providerId: 'editmamei-ai', ...(chat ? { cache: { key: chat } } : {}) }
    );
  return openaiProvider(
    { chat: (_id, _provider, body, signal) => askAccount('inkling', body, signal, io, on) },
    {
      providerId: 'editmamei-ai',
      model: 'editmamei-ai',
      sendsImages: true,
      // The newest previews stay in place: cache-friendly, and the model keeps its "before".
      maxImages: EDITMAMEI_AI_MAX_IMAGES,
      cache: promptCacheFor(EDITMAMEI_AI_BASE, 'editmamei-ai')
    }
  );
}
