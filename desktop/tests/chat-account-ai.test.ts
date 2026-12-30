// Editmamei AI on the person's account: what each answer of the service does to the turn.
import { describe, expect, it, vi } from 'vitest';
import {
  ACCOUNT_MODELS,
  accountProvider,
  askAccount,
  DAY_CAP_TEXT,
  DOWN_TEXT,
  MODEL_BUSY_TEXT,
  queuedText,
  RATE_TEXT,
  SIGNED_OUT_TEXT,
  TOO_LONG_TEXT,
  type AccountAnswer,
  type AskedModel
} from '../src/lib/chat/account-ai';
import { PAY_TEXT } from '../src/lib/chat/credits';
import { TurnHalt } from '../src/lib/chat/loop';
import { CancelledError } from '../src/lib/chat/types';

const ok = (body: unknown = { fine: true }): AccountAnswer => ({ status: 200, body, credits_left: 41.5 });
const refused = (status: number, code: string, more: object = {}): AccountAnswer => ({
  status,
  body: { error: { code, message: `about ${code}`, ...more } },
  credits_left: null
});

/** A service that gives these answers in turn, the last one again and again; an Error is thrown. */
function service(...answers: (AccountAnswer | unknown)[]) {
  const asked: { id: string; model: AskedModel; body: unknown }[] = [];
  const waits: number[] = [];
  const cancelled: string[] = [];
  const on = { left: vi.fn(), waiting: vi.fn(), signedOut: vi.fn() };
  const io = {
    chat: async (id: string, model: AskedModel, body: unknown) => {
      asked.push({ id, model, body });
      const a = answers.length > 1 ? answers.shift() : answers[0];
      if (typeof a === 'object' && a && 'status' in a) return a as AccountAnswer;
      throw a;
    },
    cancel: (id: string) => void cancelled.push(id),
    wait: async (ms: number, signal: AbortSignal) => {
      waits.push(ms);
      if (signal.aborted) throw new Error('stopped');
    }
  };
  return { io, on, asked, waits, cancelled };
}
const ask = (s: ReturnType<typeof service>, signal = new AbortController().signal, model: AskedModel = 'inkling') =>
  askAccount(model, { q: 1 }, signal, s.io, s.on);

describe('askAccount', () => {
  it('gives back the answer and tells how many credits are left', async () => {
    const s = service(ok());
    expect(await ask(s)).toEqual({ fine: true });
    expect(s.on.left).toHaveBeenCalledWith(41.5);
    expect(s.on.waiting).not.toHaveBeenCalled();
    expect(s.asked[0]).toMatchObject({ model: 'inkling', body: { q: 1 } });
  });

  it.each([
    [402, 'no_credits', PAY_TEXT.no_credits],
    [402, 'free_paused', PAY_TEXT.free_paused],
    [429, 'credits_busy', PAY_TEXT.credits_busy],
    [403, 'not_allowed', PAY_TEXT.not_allowed],
    [503, 'day_cap', DAY_CAP_TEXT],
    [413, 'too_long', TOO_LONG_TEXT]
  ])('ends the turn at once on %i %s', async (status, code, text) => {
    const s = service(refused(status, code));
    const e = await ask(s).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(TurnHalt);
    expect((e as Error).message).toBe(text);
    expect(s.asked).toHaveLength(1);
    expect(s.waits).toEqual([]);
  });

  it('says to start a new chat when one holds more pictures than the service takes', async () => {
    const s = service({ status: 400, body: { error: { code: 'invalid_request', message: 'Too many images.' } }, credits_left: null });
    const e = await ask(s, undefined, 'haiku').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(TurnHalt);
    expect((e as Error).message).toBe(TOO_LONG_TEXT);
  });

  it('waits its turn when the model is busy, for as long as the service says, and then goes on', async () => {
    const s = service(refused(429, 'model_busy', { wait_ms: 7_000, people: 12 }), refused(429, 'model_busy', { wait_ms: 5 }), ok());
    expect(await ask(s)).toEqual({ fine: true });
    expect(s.waits).toEqual([7_000, 1_000]);
    expect(s.on.waiting.mock.calls).toEqual([[12], [0], [null]]);
    // Each try is a call of its own, so Stop reaches the one that is running.
    expect(new Set(s.asked.map((a) => a.id)).size).toBe(3);
  });

  it('stops waiting for a busy model after a few minutes', async () => {
    const s = service(refused(429, 'model_busy', { wait_ms: 999_999 }));
    await expect(ask(s)).rejects.toThrow(MODEL_BUSY_TEXT);
    expect(s.waits).toEqual([60_000, 60_000, 60_000, 60_000]);
    expect(s.on.waiting).toHaveBeenLastCalledWith(null);
  });

  it('tries again a few times when there are too many requests or the model does not answer', async () => {
    const rate = service(refused(429, 'rate_limited'));
    await expect(ask(rate)).rejects.toThrow(RATE_TEXT);
    expect(rate.waits).toEqual([5_000, 10_000, 20_000, 30_000]);
    const down = service(refused(503, 'upstream_unavailable'));
    await expect(ask(down)).rejects.toThrow(DOWN_TEXT);
    expect(down.waits).toEqual([3_000, 10_000]);
  });

  it('does not ask again when the service is off or answers with something unknown', async () => {
    for (const a of [refused(503, 'service_disabled'), { status: 502, body: '<html>', credits_left: null }]) {
      const s = service(a);
      await expect(ask(s)).rejects.toThrow(DOWN_TEXT);
      expect(s.asked).toHaveLength(1);
    }
  });

  it('says the sign-in ended when the app found out that it did', async () => {
    const s = service({ code: 'signed_out', message: 'x' });
    const e = await ask(s).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(TurnHalt);
    expect((e as Error).message).toBe(SIGNED_OUT_TEXT);
    expect(s.on.signedOut).toHaveBeenCalledOnce();
  });

  it('does not tell a signed-in person to sign in again when the service refuses a sign-in that was just renewed', async () => {
    const s = service(refused(401, 'invalid_key'));
    await expect(ask(s)).rejects.toThrow(DOWN_TEXT);
    expect(s.on.signedOut).not.toHaveBeenCalled();
    expect(s.asked).toHaveLength(1);
  });

  it('counts the tries of each kind of refusal on its own', async () => {
    const rate = refused(429, 'rate_limited');
    const s = service(rate, rate, refused(503, 'upstream_unavailable'), ok());
    expect(await ask(s)).toEqual({ fine: true });
    expect(s.waits).toEqual([5_000, 10_000, 3_000]);
  });

  it('keeps the status and the reason of a refused request, which the core reads', async () => {
    const s = service(refused(400, 'invalid_request'));
    await expect(ask(s)).rejects.toThrow('Editmamei AI answered with status 400. about invalid_request');
    await expect(ask(s, undefined, 'haiku')).rejects.toThrow('Anthropic answered with status 400. about invalid_request');
  });

  it('stops: a running call is cancelled, a waiting one does not ask again', async () => {
    const running = new AbortController();
    const s = service(ok());
    s.io.chat = async (id) => {
      s.asked.push({ id, model: 'inkling', body: null });
      running.abort();
      throw { code: 'cancelled', message: 'Stopped.' };
    };
    await expect(ask(s, running.signal)).rejects.toBeInstanceOf(CancelledError);
    expect(s.cancelled).toEqual([s.asked[0].id]);

    const waiting = new AbortController();
    const w = service(refused(429, 'model_busy', { people: 3 }));
    w.io.wait = async () => {
      waiting.abort();
      throw new Error('stopped');
    };
    await expect(ask(w, waiting.signal)).rejects.toBeInstanceOf(CancelledError);
    expect(w.asked).toHaveLength(1);
    expect(w.on.waiting).toHaveBeenLastCalledWith(null);
  });
});

describe('the two models', () => {
  const messages = [{ role: 'user' as const, text: 'Warm this up' }];
  const signal = () => new AbortController().signal;

  it('asks Inkling in the shape the service reads', async () => {
    const s = service(ok({ choices: [{ message: { role: 'assistant', content: 'Done.' }, finish_reason: 'stop' }] }));
    const r = await accountProvider('inkling', s.io, s.on).complete({ system: 'S', messages, tools: [], signal: signal(), onText: () => {} });
    expect(r.text).toBe('Done.');
    expect(s.asked[0].model).toBe('inkling');
    expect(s.asked[0].body).toMatchObject({ model: 'editmamei-ai' });
  });

  const jpeg = (n: number) => ({ data: `AAA${n}`, mimeType: 'image/jpeg' });
  const pdf = { name: 'brief.pdf', mimeType: 'application/pdf', data: 'JVBERi0x', text: 'Warm tones' };

  it.each(['inkling', 'haiku'] as const)('gives %s the text of a PDF and never the file, which the service refuses', async (model) => {
    const reply =
      model === 'haiku'
        ? { content: [{ type: 'text', text: 'Done.' }], stop_reason: 'end_turn' }
        : { choices: [{ message: { role: 'assistant', content: 'Done.' }, finish_reason: 'stop' }] };
    const s = service(ok(reply));
    const withPdf = [{ role: 'user' as const, text: 'Follow this.\n\nbrief.pdf:\nWarm tones', documents: [pdf] }];
    await accountProvider(model, s.io, s.on).complete({ system: 'S', messages: withPdf as never, tools: [], signal: signal(), onText: () => {} });
    const sent = JSON.stringify(s.asked[0].body);
    expect(sent).toContain('Warm tones');
    expect(sent).not.toContain('JVBERi0x');
    expect(sent).not.toMatch(/"type":"(document|file)"/);
    // The chat keeps it, for another provider.
    expect(withPdf[0].documents).toEqual([pdf]);
  });

  it('shows Inkling the first four photos of a message and tells it about the others, so the chat goes on', async () => {
    const s = service(ok({ choices: [{ message: { role: 'assistant', content: 'Done.' }, finish_reason: 'stop' }] }));
    const ask = async (count: number) => {
      const photos = [{ role: 'user' as const, text: 'Match these', images: Array.from({ length: count }, (_, i) => jpeg(i)) }];
      await accountProvider('inkling', s.io, s.on).complete({ system: 'S', messages: photos, tools: [], signal: signal(), onText: () => {} });
      const sent = JSON.stringify(s.asked.at(-1)!.body);
      return { photos: sent.match(/data:image\/jpeg/g)?.length, told: /You see the first 4 of these \d images/.exec(sent)?.[0] };
    };
    expect(await ask(4)).toEqual({ photos: 4, told: undefined });
    expect(await ask(5)).toEqual({ photos: 4, told: 'You see the first 4 of these 5 images' });
    expect(await ask(8)).toEqual({ photos: 4, told: 'You see the first 4 of these 8 images' });
  });

  it('names Editmamei AI, not the company behind the model, when a request is refused', async () => {
    const s = service(refused(400, 'invalid_request'));
    await expect(
      accountProvider('haiku', s.io, s.on).complete({ system: 'S', messages, tools: [], signal: signal(), onText: () => {} })
    ).rejects.toThrow(/^Editmamei AI answered with status 400\. about invalid_request/);
  });

  it('asks Claude Haiku to think hard', async () => {
    const s = service(ok({ content: [{ type: 'text', text: 'Done.' }], stop_reason: 'end_turn' }));
    const r = await accountProvider('haiku', s.io, s.on).complete({ system: 'S', messages, tools: [], signal: signal(), onText: () => {} });
    expect(r.text).toBe('Done.');
    expect(s.asked[0].model).toBe('haiku');
    expect(s.asked[0].body).toMatchObject({ output_config: { effort: 'high' } });
  });
});

describe('GPT-6 Luna', () => {
  const thought = { type: 'reasoning', id: 'r1', summary: [], encrypted_content: 'sealed' };
  const said = (text: string, more: object[] = []) => ok({ status: 'completed', output: [...more, { type: 'message', content: [{ type: 'output_text', text }] }] });
  const run = (s: ReturnType<typeof service>, messages: unknown) =>
    accountProvider('luna', s.io, s.on).complete({ system: 'S', messages: messages as never, tools: [], signal: new AbortController().signal, onText: () => {} });
  const first = { role: 'user', text: 'Warm this up' };
  /** The chat with one answer of `from` in it. */
  const after = (extra: object | undefined) => [first, { role: 'assistant', text: 'Done.', toolCalls: [], extra, extraFrom: 'editmamei-ai' }, { role: 'user', text: 'Warmer' }];

  it('is asked on the Responses API, and is not in the picker', async () => {
    const s = service(said('Done.'));
    expect((await run(s, [first])).text).toBe('Done.');
    expect(s.asked[0].model).toBe('luna');
    expect(s.asked[0].body).toMatchObject({ instructions: 'S', input: [{ role: 'user', content: 'Warm this up' }], reasoning: { effort: 'high' }, include: ['reasoning.encrypted_content'] });
    expect(ACCOUNT_MODELS.map((m) => m.id)).toEqual(['inkling', 'haiku']);
  });

  it('gets its own thinking back, and never that of another model', async () => {
    const s = service(said('Done.', [thought]));
    const { extra } = await run(s, [first]);
    await run(s, after(extra));
    expect(JSON.stringify(s.asked[1].body)).toContain('sealed');
    await run(s, after({ ...extra, responses_reasoning_model: 'another' }));
    expect(JSON.stringify(s.asked[2].body)).not.toContain('sealed');
    await accountProvider('inkling', s.io, s.on)
      .complete({ system: 'S', messages: after(extra) as never, tools: [], signal: new AbortController().signal, onText: () => {} })
      .catch(() => undefined);
    expect(s.asked[3].model).toBe('inkling');
    expect(JSON.stringify(s.asked[3].body)).not.toContain('sealed');
  });

  it('goes on without thinking that the service can no longer read', async () => {
    const refusal = { status: 400, body: { error: { code: 'invalid_request', message: 'The encrypted reasoning could not be read.' } }, credits_left: null };
    const s = service(refusal, said('Warmer.'));
    const kept = { responses_reasoning: [thought], responses_reasoning_model: 'gpt-6-luna' };
    expect((await run(s, after(kept))).text).toBe('Warmer.');
    expect(JSON.stringify(s.asked[0].body)).toContain('sealed');
    expect(JSON.stringify(s.asked[1].body)).not.toContain('sealed');
  });
});

it('says how many people share a busy model, when that is known', () => {
  expect(queuedText(12)).toContain('12 people');
  for (const n of [0, 1]) expect(queuedText(n)).not.toMatch(/\d/);
});
