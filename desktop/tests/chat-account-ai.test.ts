// Editmamei AI on the person's account: what each answer of the service does to the turn.
import { describe, expect, it, vi } from 'vitest';
import {
  accountProvider,
  askAccount,
  DAY_CAP_TEXT,
  DOWN_TEXT,
  MODEL_BUSY_TEXT,
  MODEL_GONE_TEXT,
  queuedText,
  RATE_TEXT,
  SIGNED_OUT_TEXT,
  TOO_LONG_TEXT,
  type AccountAnswer
} from '../src/lib/chat/account-ai';
import { PAY_TEXT } from '../src/lib/chat/credits';
import { OLDER_IMAGE_NOTE, OLDER_PHOTO_NOTE } from '../src/lib/chat/images';
import { TurnHalt } from '../src/lib/chat/loop';
import { CancelledError } from '../src/lib/chat/types';
import type { AccountModel } from '../src/lib/chat/account-models';
import { MODELS, type ListedId } from './account-list';

const ok = (body: unknown = { fine: true }): AccountAnswer => ({ status: 200, body, credits_left: 41.5 });
const refused = (status: number, code: string, more: object = {}): AccountAnswer => ({
  status,
  body: { error: { code, message: `about ${code}`, ...more } },
  credits_left: null
});

/** A service that gives these answers in turn, the last one again and again; an Error is thrown. */
function service(...answers: (AccountAnswer | unknown)[]) {
  const asked: { id: string; model: string; body: unknown }[] = [];
  const waits: number[] = [];
  const cancelled: string[] = [];
  const on = { left: vi.fn(), waiting: vi.fn(), signedOut: vi.fn(), gone: vi.fn() };
  const io = {
    chat: async (id: string, model: AccountModel, body: unknown) => {
      asked.push({ id, model: model.id, body });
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
const ask = (s: ReturnType<typeof service>, signal = new AbortController().signal, model: ListedId = 'inkling') =>
  askAccount(MODELS[model], { q: 1 }, signal, s.io, s.on);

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

  it('says the model is gone, and tells the app so, when it is no longer offered', async () => {
    const s = service(refused(404, 'unknown_model'));
    const e = await ask(s).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(TurnHalt);
    expect((e as Error).message).toBe(MODEL_GONE_TEXT);
    expect(s.on.gone).toHaveBeenCalledOnce();
    expect(s.asked).toHaveLength(1);
    const other = service(refused(402, 'no_credits'));
    await ask(other).catch(() => undefined);
    expect(other.on.gone).not.toHaveBeenCalled();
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

describe('the models', () => {
  const messages = [{ role: 'user' as const, text: 'Warm this up' }];
  const signal = () => new AbortController().signal;

  it('asks Inkling in the shape the service reads', async () => {
    const s = service(ok({ choices: [{ message: { role: 'assistant', content: 'Done.' }, finish_reason: 'stop' }] }));
    const r = await accountProvider(MODELS.inkling, s.io, s.on).complete({ system: 'S', messages, tools: [], signal: signal(), onText: () => {} });
    expect(r.text).toBe('Done.');
    expect(s.asked[0].model).toBe('inkling');
    expect(s.asked[0].body).toMatchObject({ model: 'editmamei-ai' });
  });

  const jpeg = (n: number) => ({ data: `AAA${n}`, mimeType: 'image/jpeg' });
  const pdf = { name: 'brief.pdf', mimeType: 'application/pdf', data: 'JVBERi0x', text: 'Warm tones' };

  it.each(['inkling', 'haiku', 'luna'] as const)('gives %s the text of a PDF and never the file, which the service refuses', async (model) => {
    const reply =
      model === 'haiku'
        ? { content: [{ type: 'text', text: 'Done.' }], stop_reason: 'end_turn' }
        : model === 'luna'
          ? { output: [{ type: 'message', content: [{ type: 'output_text', text: 'Done.' }] }] }
          : { choices: [{ message: { role: 'assistant', content: 'Done.' }, finish_reason: 'stop' }] };
    const s = service(ok(reply));
    const withPdf = [{ role: 'user' as const, text: 'Follow this.\n\nbrief.pdf:\nWarm tones', documents: [pdf] }];
    await accountProvider(MODELS[model], s.io, s.on).complete({ system: 'S', messages: withPdf as never, tools: [], signal: signal(), onText: () => {} });
    const sent = JSON.stringify(s.asked[0].body);
    expect(sent).toContain('Warm tones');
    expect(sent).not.toContain('JVBERi0x');
    expect(sent).not.toMatch(/"type":"(document|file|input_file)"/);
    // The chat keeps it, for another provider.
    expect(withPdf[0].documents).toEqual([pdf]);
  });

  it('shows Inkling the first four photos of a message and tells it about the others, so the chat goes on', async () => {
    const s = service(ok({ choices: [{ message: { role: 'assistant', content: 'Done.' }, finish_reason: 'stop' }] }));
    const ask = async (count: number) => {
      const photos = [{ role: 'user' as const, text: 'Match these', images: Array.from({ length: count }, (_, i) => jpeg(i)) }];
      await accountProvider(MODELS.inkling, s.io, s.on).complete({ system: 'S', messages: photos, tools: [], signal: signal(), onText: () => {} });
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
      accountProvider(MODELS.haiku, s.io, s.on).complete({ system: 'S', messages, tools: [], signal: signal(), onText: () => {} })
    ).rejects.toThrow(/^Editmamei AI answered with status 400\. about invalid_request/);
  });

  it('asks each model by its name and at its effort in the list, and for none where the list has none', async () => {
    const s = service(ok({ content: [{ type: 'text', text: 'Done.' }], stop_reason: 'end_turn' }));
    const go = (model: AccountModel) =>
      accountProvider(model, s.io, s.on).complete({ system: 'S', messages, tools: [], signal: signal(), onText: () => {} });
    await go({ ...MODELS.haiku, effort: 'low' });
    expect(s.asked[0].body).toMatchObject({ model: 'claude-haiku-5-5', output_config: { effort: 'low' } });
    const l = service(ok({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'Done.' }] }] }));
    const { effort: _, ...plain } = MODELS.luna;
    await accountProvider({ ...plain, id: 'nova', model: 'nova-1' }, l.io, l.on).complete({ system: 'S', messages, tools: [], signal: signal(), onText: () => {} });
    expect(l.asked[0]).toMatchObject({ model: 'nova', body: { model: 'nova-1' } });
    expect(JSON.stringify(l.asked[0].body)).not.toContain('"effort"');
  });

  it('asks Claude Haiku to think hard', async () => {
    const s = service(ok({ content: [{ type: 'text', text: 'Done.' }], stop_reason: 'end_turn' }));
    const r = await accountProvider(MODELS.haiku, s.io, s.on).complete({ system: 'S', messages, tools: [], signal: signal(), onText: () => {} });
    expect(r.text).toBe('Done.');
    expect(s.asked[0].model).toBe('haiku');
    expect(s.asked[0].body).toMatchObject({ output_config: { effort: 'high' } });
  });
});

describe('GPT-6 Luna', () => {
  const thought = { type: 'reasoning', id: 'r1', summary: [], encrypted_content: 'sealed' };
  const said = (text: string, more: object[] = []) => ok({ status: 'completed', output: [...more, { type: 'message', content: [{ type: 'output_text', text }] }] });
  const run = (s: ReturnType<typeof service>, messages: unknown) =>
    accountProvider(MODELS.luna, s.io, s.on).complete({ system: 'S', messages: messages as never, tools: [], signal: new AbortController().signal, onText: () => {} });
  const first = { role: 'user', text: 'Warm this up' };
  /** The chat with one answer in it, which kept `extra`. */
  const after = (extra: object | undefined) => [first, { role: 'assistant', text: 'Done.', toolCalls: [], extra, extraFrom: 'editmamei-ai' }, { role: 'user', text: 'Warmer' }];

  it('is asked on the Responses API', async () => {
    const s = service(said('Done.'));
    expect((await run(s, [first])).text).toBe('Done.');
    expect(s.asked[0].model).toBe('luna');
    expect(s.asked[0].body).toMatchObject({ instructions: 'S', input: [{ role: 'user', content: 'Warm this up' }], reasoning: { effort: 'high' }, include: ['reasoning.encrypted_content'] });
  });

  it('gets its own thinking back, and never that of another model', async () => {
    const s = service(said('Done.', [thought]));
    const { extra } = await run(s, [first]);
    await run(s, after(extra));
    expect(JSON.stringify(s.asked[1].body)).toContain('sealed');
    await run(s, after({ ...extra, responses_reasoning_model: 'another' }));
    expect(JSON.stringify(s.asked[2].body)).not.toContain('sealed');
    await accountProvider(MODELS.inkling, s.io, s.on)
      .complete({ system: 'S', messages: after(extra) as never, tools: [], signal: new AbortController().signal, onText: () => {} })
      .catch(() => undefined);
    expect(s.asked[3].model).toBe('inkling');
    expect(JSON.stringify(s.asked[3].body)).not.toContain('sealed');
  });

  it('keeps its thinking to itself when the chat changes to Claude and back', async () => {
    const claude = ok({ content: [{ type: 'thinking', thinking: '', signature: 'signed' }, { type: 'text', text: 'Warmer.' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });
    const s = service(said('Done.', [thought]), claude, said('Done.'));
    const { extra } = await run(s, [first]);
    const chat = after(extra);
    const r = await accountProvider(MODELS.haiku, s.io, s.on).complete({ system: 'S', messages: chat as never, tools: [], signal: new AbortController().signal, onText: () => {} });
    expect(r.text).toBe('Warmer.');
    expect(JSON.stringify(s.asked[1].body)).not.toContain('sealed');
    await run(s, [...chat, { role: 'assistant', text: r.text, toolCalls: [], extra: r.extra, extraFrom: r.extraFrom }, first]);
    const sent = JSON.stringify(s.asked[2].body);
    expect(sent).toContain('sealed');
    expect(sent).not.toContain('signed');
  });

  describe('in a long chat', () => {
    /** The most a request may be with its text, that text, and the images it may carry. */
    const SERVICE = { bytes: 16_777_216, text: 600_000, images: 100 };
    const img = (n: number, size: number) => ({ data: `N${n}N`.padEnd(size, 'A'), mimeType: 'image/jpeg' });
    const photo = (size: number) => ({ role: 'user', text: 'Look', images: [img(0, size)] });
    const steps = (count: number, size: number) =>
      Array.from({ length: count }, (_, i) => i + 1).flatMap((n) => [
        { role: 'assistant', text: '', toolCalls: [{ id: `c${n}`, name: 'preview', args: {} }] },
        { role: 'tool', callId: `c${n}`, name: 'preview', args: {}, text: `preview ${n}`, images: [img(n, size)], isError: false }
      ]);
    /** The request as it goes out. */
    const body = async (messages: unknown[]) => {
      const s = service(said('Done.'));
      await run(s, messages);
      return JSON.stringify(s.asked[0].body);
    };
    const sent = (json: string) => (json.match(/base64,N\d+N/g) ?? []).map((s) => Number(s.slice(8, -1)));
    const upTo = (n: number, from: number) => Array.from({ length: n - from + 1 }, (_, i) => from + i);

    it('gets every picture while the chat is not long', async () => {
      const json = await body([photo(400_000), ...steps(20, 400_000)]);
      expect(sent(json)).toEqual(upTo(20, 0));
      expect(json).not.toContain(JSON.stringify(OLDER_IMAGE_NOTE).slice(1, -1));
    });

    it.each([
      ['large', 60, 412_000],
      ['small', 200, 2_000]
    ])('never outgrows the service with %s previews, and always gets the photo and the newest', async (_, previews, size) => {
      const all = [photo(size), ...steps(previews, size)];
      let cuts = 0;
      let oldest = 1;
      for (let n = 1; n <= previews; n++) {
        const json = await body(all.slice(0, 1 + 2 * n));
        const [attached, ...rest] = sent(json);
        expect(json.length).toBeLessThan(SERVICE.bytes - SERVICE.text);
        expect(rest.length + 1).toBeLessThanOrEqual(SERVICE.images);
        expect(attached).toBe(0);
        expect(rest.at(-1)).toBe(n);
        expect(rest).toEqual(upTo(n, rest[0]!));
        expect(json.split(JSON.stringify(OLDER_IMAGE_NOTE).slice(1, -1)).length - 1).toBe(n - rest.length);
        if (rest[0] !== oldest) cuts++;
        oldest = rest[0]!;
      }
      expect(cuts).toBeGreaterThan(0);
      // Many go at once, so the start of the request seldom changes and the cache keeps working.
      expect(cuts).toBeLessThan(previews / 10);
    });

    it('begins each request like the one before it until the next cut', async () => {
      const all = [photo(412_000), ...steps(40, 412_000)];
      const start = async (n: number) => {
        const s = service(said('Done.'));
        await run(s, all.slice(0, 1 + 2 * n));
        return JSON.stringify((s.asked[0].body as { input: unknown }).input).slice(0, -1);
      };
      let changes = 0;
      let before = await start(1);
      for (let n = 2; n <= 40; n++) {
        const now = await start(n);
        if (!now.startsWith(before)) changes++;
        before = now;
      }
      expect(changes).toBe(1);
    });

    it('is told to ask for a photo that stayed behind, which no preview brings back', async () => {
      const photos = (from: number) => ({ role: 'user', text: 'These', images: [0, 1, 2].map((i) => img(from + i, 3_000_000)) });
      const answer = { role: 'assistant', text: 'Nice.', toolCalls: [] };
      const json = await body([photos(100), answer, photos(200)]);
      expect(sent(json)).toEqual([200, 201, 202]);
      expect(json).toContain(JSON.stringify(OLDER_PHOTO_NOTE).slice(1, -1));
      expect(json).not.toContain(JSON.stringify(OLDER_IMAGE_NOTE).slice(1, -1));
    });

    it('leaves the four newest to Inkling, as in any chat', async () => {
      const s = service(ok({ choices: [{ message: { role: 'assistant', content: 'Done.' } }] }));
      await accountProvider(MODELS.inkling, s.io, s.on).complete({
        system: 'S',
        messages: [photo(412_000), ...steps(40, 412_000)] as never,
        tools: [],
        signal: new AbortController().signal,
        onText: () => {}
      });
      expect(sent(JSON.stringify(s.asked[0].body))).toEqual([37, 38, 39, 40]);
    });
  });

  const refusal = (message: string) => ({ status: 400, body: { error: { code: 'invalid_request_error', message } }, credits_left: null });
  const UNREADABLE = 'The encrypted reasoning could not be read.';
  const keeps = (sealed: string) => ({ responses_reasoning: [{ ...thought, encrypted_content: sealed }], responses_reasoning_model: 'gpt-6-luna' });

  it('goes on without thinking that the service can no longer read, in that chat alone', async () => {
    const s = service(refusal(UNREADABLE), said('Warmer.', [{ ...thought, encrypted_content: 'new' }]), said('Done.'));
    const old = after(keeps('old'));
    const r = await run(s, old);
    expect(r.text).toBe('Warmer.');
    const sent = (n: number) => JSON.stringify(s.asked[n].body);
    expect(sent(0)).toContain('"old"');
    expect(sent(1)).not.toContain('"old"');
    // It is still asked for its thinking, and the new one goes back at the next step, without another refusal.
    expect(s.asked[1].body).toMatchObject({ include: ['reasoning.encrypted_content'] });
    await run(s, [...old, { role: 'assistant', text: 'Warmer.', toolCalls: [], extra: r.extra, extraFrom: r.extraFrom }, first]);
    expect(sent(2)).toContain('"new"');
    expect(sent(2)).not.toContain('"old"');
    // Another chat keeps its own.
    await run(s, after(keeps('theirs')));
    expect(sent(3)).toContain('"theirs"');
    expect(s.asked).toHaveLength(4);
  });

  it('asks once more only where leaving something out can help', async () => {
    for (const [chat, message] of [
      [[first], UNREADABLE],
      [after(keeps('fine')), 'input is required.']
    ] as const) {
      const s = service(refusal(message));
      await expect(run(s, chat)).rejects.toThrow(`Editmamei AI answered with status 400. ${message}`);
      expect(s.asked).toHaveLength(1);
    }
  });

  it('sends the calls, their results and every picture of the edit back', async () => {
    const s = service(said('Done.'));
    const step = (n: number) => [
      { role: 'assistant', text: '', toolCalls: [{ id: `c${n}`, name: 'preview', args: { n } }] },
      { role: 'tool', callId: `c${n}`, name: 'preview', text: 'ok', images: [{ data: `AAA${n}`, mimeType: 'image/jpeg' }], isError: false }
    ];
    await accountProvider(MODELS.luna, s.io, s.on, 'chat-1').complete({
      system: 'S',
      messages: [first, ...[1, 2, 3, 4, 5, 6].flatMap(step)] as never,
      tools: [{ name: 'preview', description: 'Shows it', inputSchema: { type: 'object', properties: {} } }],
      signal: new AbortController().signal,
      onText: () => {}
    });
    const body = s.asked[0].body as { input: Record<string, unknown>[]; tools: unknown; prompt_cache_key: unknown };
    expect(body.input.slice(1, 3)).toEqual([
      { type: 'function_call', call_id: 'c1', name: 'preview', arguments: '{"n":1}' },
      { type: 'function_call_output', call_id: 'c1', output: 'ok' }
    ]);
    expect(JSON.stringify(body.input).match(/"input_image"/g)).toHaveLength(6);
    expect(body.tools).toEqual([{ type: 'function', name: 'preview', description: 'Shows it', parameters: { type: 'object', properties: {} }, strict: false }]);
    expect(body.prompt_cache_key).toBe('chat-1');
  });
});

it('says how many people share a busy model, when that is known', () => {
  expect(queuedText(12)).toContain('12 people');
  for (const n of [0, 1]) expect(queuedText(n)).not.toMatch(/\d/);
});
