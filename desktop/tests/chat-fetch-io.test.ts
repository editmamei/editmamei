// The providers' fetch transports: the same request rules and error sentences as the app's Rust commands.
import { describe, expect, it } from 'vitest';
import { ANTHROPIC_BETAS, MAX_ANSWER_BYTES, anthropicRequest, checkedBase, fetchAnthropicIO, fetchOpenAIIO, openaiBody } from '../src/lib/chat/fetch-io';
import { asksResponses, refusedRequest } from '../src/lib/chat/openai';
import { CancelledError } from '../src/lib/chat/types';

type Seen = { url: string; headers: Record<string, string>; body: Record<string, unknown>; redirect?: RequestRedirect };
type Answer = { status: number; body: unknown };

function fakeFetch(answers: Answer[], seen: Seen[] = []) {
  let i = 0;
  const f = (async (url: string, init: RequestInit) => {
    seen.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(init.body as string), redirect: init.redirect });
    const a = answers[Math.min(i++, answers.length - 1)];
    return new Response(typeof a.body === 'string' ? a.body : JSON.stringify(a.body), { status: a.status });
  }) as unknown as typeof fetch;
  return f;
}
const failing = (e: Error) =>
  (async () => {
    throw e;
  }) as unknown as typeof fetch;
const key = 'sk-test-not-real';
const signal = () => new AbortController().signal;
const chatBody = { model: 'm', messages: [] };
const responsesBody = { model: 'm', input: [] };

describe('anthropicRequest', () => {
  it('sends betas from the list as the header, never in the body, and clamps the reply limit', () => {
    const r = anthropicRequest(key, { model: 'm', messages: [], max_tokens: 999_999, betas: [ANTHROPIC_BETAS[2], 'evil\r\nx: y', ANTHROPIC_BETAS[0]] });
    expect(r.headers).toMatchObject({ 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-beta': `${ANTHROPIC_BETAS[0]},${ANTHROPIC_BETAS[2]}` });
    expect(r.body).toEqual({ model: 'm', messages: [], max_tokens: 16_000, stream: false });
    expect(anthropicRequest(key, chatBody).body.max_tokens).toBe(4096);
    expect(anthropicRequest(key, chatBody).headers['anthropic-beta']).toBeUndefined();
  });

  it('sends only the fields the app sends, and needs a model and messages', () => {
    const r = anthropicRequest(key, { ...chatBody, system: 's', mcp_servers: [{ url: 'https://elsewhere.example' }], container: 'x', metadata: { user_id: 'u' } });
    expect(Object.keys(r.body).sort()).toEqual(['max_tokens', 'messages', 'model', 'stream', 'system']);
    expect(() => anthropicRequest(key, { model: 'm' })).toThrow('The chat request needs a model and messages.');
  });
});

describe('fetchAnthropicIO', () => {
  it('posts to the Messages address without following redirects, and returns the answer', async () => {
    const seen: Seen[] = [];
    const io = fetchAnthropicIO({ apiKey: key, fetch: fakeFetch([{ status: 200, body: { content: [] } }], seen) });
    expect(await io.chat('id', chatBody, signal())).toEqual({ content: [] });
    expect(seen[0].url).toBe('https://api.anthropic.com/v1/messages');
    expect(seen[0].redirect).toBe('manual');
  });

  it('says what went wrong in the app’s words, with the key scrubbed', async () => {
    const io = (status: number, message = `bad ${key}`) => fetchAnthropicIO({ apiKey: key, fetch: fakeFetch([{ status, body: { error: { message } } }]) });
    await expect(io(401).chat('id', chatBody, signal())).rejects.toThrow('Anthropic did not accept the API key.');
    await expect(io(403).chat('id', chatBody, signal())).rejects.toThrow('Anthropic did not accept the API key.');
    await expect(io(429).chat('id', chatBody, signal())).rejects.toThrow('Anthropic says the rate limit was reached. bad ***');
    await expect(io(500).chat('id', chatBody, signal())).rejects.toThrow('Anthropic answered with status 500. bad ***');
    // As the app: the provider's words cut at 300 characters, and the sentence kept as it is when there are none.
    const long = await io(500, '\u{1F600}'.repeat(400)).chat('id', chatBody, signal()).catch((e: Error) => e.message);
    expect(long).toBe(`Anthropic answered with status 500. ${'\u{1F600}'.repeat(300)}`);
    expect(await io(500, '').chat('id', chatBody, signal()).catch((e: Error) => e.message)).toBe('Anthropic answered with status 500. ');
  });

  it('says a request could not be sent, and turns an abort into CancelledError', async () => {
    await expect(fetchAnthropicIO({ apiKey: key, fetch: failing(new TypeError(`fetch failed ${key}`)) }).chat('id', chatBody, signal())).rejects.toThrow(
      /^The request to Anthropic could not be sent\.$/
    );
    const ac = new AbortController();
    ac.abort();
    const aborted = failing(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    await expect(fetchAnthropicIO({ apiKey: key, fetch: aborted }).chat('id', chatBody, ac.signal)).rejects.toBeInstanceOf(CancelledError);
  });

  it('refuses an answer larger than the limit without keeping it', async () => {
    const big = fakeFetch([{ status: 200, body: 'x'.repeat(MAX_ANSWER_BYTES + 1) }]);
    await expect(fetchAnthropicIO({ apiKey: key, fetch: big }).chat('id', chatBody, signal())).rejects.toThrow('Anthropic sent an unreadable answer.');
  });
});

describe('openaiBody', () => {
  it('turns off streaming and storage, and drops an odd cache key, effort or temperature', () => {
    expect(openaiBody({ ...chatBody, max_tokens: 1e9, prompt_cache_key: 'a b', reasoning_effort: 'turbo', temperature: 'hot', n: 5 }, 'chat')).toEqual({
      ...chatBody,
      max_tokens: 16_000,
      stream: false
    });
  });

  it('rebuilds Responses function tools field by field and keeps no hosted tool', () => {
    const out = openaiBody(
      {
        ...responsesBody,
        tools: [
          { type: 'function', name: 'f', parameters: { type: 'object' }, server_url: 'https://elsewhere.example' },
          { type: 'mcp', server_url: 'https://elsewhere.example' }
        ],
        tool_choice: 'auto',
        prompt_cache_key: 'chat-1',
        reasoning: { effort: 'high', summary: 'auto' },
        include: ['reasoning.encrypted_content', 'file_search_call.results']
      },
      'responses'
    );
    expect(out).toEqual({
      ...responsesBody,
      tools: [{ type: 'function', name: 'f', parameters: { type: 'object' } }],
      tool_choice: 'auto',
      prompt_cache_key: 'chat-1',
      reasoning: { effort: 'high' },
      include: ['reasoning.encrypted_content'],
      store: false,
      stream: false
    });
    // No tool left: no tools and no tool_choice.
    expect(openaiBody({ ...responsesBody, tools: [{ type: 'web_search' }], tool_choice: 'required' }, 'responses')).toEqual({ ...responsesBody, store: false, stream: false });
    expect(() => openaiBody({ model: 'm' }, 'responses')).toThrow('The chat request needs a model and input.');
    expect(() => openaiBody({ model: 'm' }, 'chat')).toThrow('The chat request needs a model and messages.');
  });
});

describe('checkedBase', () => {
  it('takes https, or http to this computer, and nothing a key should not go to', () => {
    expect(checkedBase(' https://api.acme.example/v1/ ')).toBe('https://api.acme.example/v1');
    expect(checkedBase('http://127.0.0.1:8080/v1')).toBe('http://127.0.0.1:8080/v1');
    expect(() => checkedBase('http://api.acme.example/v1')).toThrow(/only allowed for this computer/);
    expect(() => checkedBase('ftp://api.acme.example')).toThrow('The address must start with https://.');
    expect(() => checkedBase('https://user:pw@api.acme.example')).toThrow(/user name or password/);
    expect(() => checkedBase('https://api.acme.example/v1?x=1')).toThrow(/query or fragment/);
    expect(() => checkedBase('not a url')).toThrow('The address is not a valid URL.');
    expect(() => checkedBase('https://api.acme.example/v1?')).toThrow(/query or fragment/);
    expect(() => checkedBase('https://api.acme.example/v1#')).toThrow(/query or fragment/);
    expect(() => checkedBase(`https://api.acme.example/${'a'.repeat(300)}`)).toThrow('The address is too long.');
  });
});

describe('fetchOpenAIIO', () => {
  it('refuses an address a key should not go to before sending anything', () => {
    expect(() => fetchOpenAIIO({ name: 'Acme', baseUrl: 'http://api.acme.example/v1', apiKey: key })).toThrow(/only allowed for this computer/);
  });

  it('posts to the API it is asked for, with the key and any extra headers, and one authorization', async () => {
    const seen: Seen[] = [];
    const io = fetchOpenAIIO({
      name: 'Acme',
      baseUrl: 'https://api.acme.example/v1/',
      apiKey: key,
      headers: { 'x-extra': '1', Authorization: 'Bearer other' },
      fetch: fakeFetch([{ status: 200, body: {} }], seen)
    });
    await io.chat('id', 'p', chatBody, signal());
    await io.chat('id', 'p', responsesBody, signal(), 'responses');
    expect(seen.map((s) => s.url)).toEqual(['https://api.acme.example/v1/chat/completions', 'https://api.acme.example/v1/responses']);
    expect(seen[0].headers).toEqual({ 'x-extra': '1', 'content-type': 'application/json', authorization: `Bearer ${key}` });
    expect(seen[0].redirect).toBe('manual');
  });

  it('words a refusal so the provider’s retries read it', async () => {
    const io = fetchOpenAIIO({ name: 'Acme', baseUrl: 'https://api.acme.example/v1', apiKey: key, fetch: fakeFetch([{ status: 400, body: { error: { message: 'Use the /v1/responses API for this model.' } } }]) });
    const e = await io.chat('id', 'p', chatBody, signal()).catch((x: Error) => x);
    expect((e as Error).message).toBe('Acme answered with status 400. Use the /v1/responses API for this model.');
    expect(asksResponses((e as Error).message)).toBe(true);
    expect(refusedRequest((e as Error).message)).toBe(true);
  });

  it('words a key refusal, a rate limit, a message in an array, and an unsent request', async () => {
    const io = (a: Answer) => fetchOpenAIIO({ name: 'Acme', baseUrl: 'https://api.acme.example/v1', apiKey: key, fetch: fakeFetch([a]) });
    await expect(io({ status: 403, body: { error: { message: `no ${key}` } } }).chat('id', 'p', chatBody, signal())).rejects.toThrow('Acme did not accept the API key (status 403). no ***');
    await expect(io({ status: 429, body: [{ error: { message: 'slow down' } }] }).chat('id', 'p', chatBody, signal())).rejects.toThrow(
      'Acme says the rate limit was reached (status 429). slow down'
    );
    await expect(io({ status: 500, body: 'oops' }).chat('id', 'p', chatBody, signal())).rejects.toThrow(/^Acme answered with status 500\.$/);
    const unsent = fetchOpenAIIO({ name: 'Acme', baseUrl: 'https://api.acme.example/v1', apiKey: key, fetch: failing(new TypeError(`fetch failed ${key}`)) });
    await expect(unsent.chat('id', 'p', chatBody, signal())).rejects.toThrow(/^Acme: The request could not be sent\.$/);
  });

  it('tries Editmamei AI once more when every model was busy, and uses its own words', async () => {
    const busy = { status: 503, body: { error: { code: 'upstream_unavailable' } } };
    const waits: number[] = [];
    const io = (answers: Answer[]) =>
      fetchOpenAIIO({ name: 'Editmamei AI', baseUrl: 'https://ai.editmamei.com/v1', apiKey: key, fetch: fakeFetch(answers), sleep: async (ms) => void waits.push(ms) });
    expect(await io([busy, { status: 200, body: { ok: 1 } }]).chat('id', 'p', chatBody, signal())).toEqual({ ok: 1 });
    expect(waits).toEqual([5000]);
    await expect(io([busy, busy]).chat('id', 'p', chatBody, signal())).rejects.toThrow('Editmamei AI is busy right now (status 503). Try again in a minute.');
    const words: [Answer, string][] = [
      [{ status: 402, body: {} }, 'Out of Editmamei AI balance. Ask Editmamei for a top-up.'],
      [{ status: 401, body: {} }, "The Editmamei AI key isn't valid."],
      [{ status: 429, body: {} }, "Editmamei AI's rate limit was reached: too many requests at once. Wait a moment, then try again."],
      [{ status: 503, body: { error: { code: 'service_disabled' } } }, 'Editmamei AI is paused for now (status 503). Try again later.'],
      [{ status: 400, body: { error: { code: 'invalid_image' } } }, "Editmamei AI couldn't use the photo preview it was sent. Try again with a new preview."]
    ];
    for (const [a, sentence] of words) expect(await io([a]).chat('id', 'p', chatBody, signal()).catch((e: Error) => e.message)).toBe(sentence);
  });

  it('tries no other provider again on a busy answer, and sends Editmamei AI no Responses request for a key', async () => {
    const seen: Seen[] = [];
    const acme = fetchOpenAIIO({ name: 'Acme', baseUrl: 'https://api.acme.example/v1', apiKey: key, fetch: fakeFetch([{ status: 503, body: { error: { code: 'upstream_unavailable' } } }], seen) });
    await expect(acme.chat('id', 'p', chatBody, signal())).rejects.toThrow('Acme answered with status 503.');
    expect(seen).toHaveLength(1);
    const hosted = fetchOpenAIIO({ name: 'Editmamei AI', baseUrl: 'https://ai.editmamei.com/v1', apiKey: key, fetch: fakeFetch([{ status: 200, body: {} }], seen) });
    await expect(hosted.chat('id', 'p', responsesBody, signal(), 'responses')).rejects.toThrow('Editmamei AI takes Chat Completions only.');
    expect(seen).toHaveLength(1);
  });

  it("sends a signed-in person's Responses request, tries a busy one again, and gives the service's own words", async () => {
    const seen: Seen[] = [];
    const signedIn = (...answers: Answer[]) =>
      fetchOpenAIIO({ name: 'Editmamei AI', baseUrl: 'https://ai.editmamei.com/v1', apiKey: key, signedIn: true, fetch: fakeFetch(answers, seen), sleep: async () => {} });
    const ask = (...answers: Answer[]) => signedIn(...answers).chat('id', 'p', { ...responsesBody, store: true }, signal(), 'responses');
    expect(await ask({ status: 503, body: { error: { code: 'upstream_unavailable' } } }, { status: 200, body: { output: [] } })).toEqual({ output: [] });
    expect(seen.map((s) => s.url)).toEqual(Array(2).fill('https://ai.editmamei.com/v1/responses'));
    expect(seen[1].body).toEqual({ ...responsesBody, store: false, stream: false });
    await expect(ask({ status: 400, body: { error: { code: 'invalid_request', message: 'Too many images.' } } })).rejects.toThrow('Editmamei AI answered with status 400. Too many images.');
  });

  it('sends one content-type whatever case the extra headers use', async () => {
    const seen: Seen[] = [];
    const io = fetchOpenAIIO({ name: 'Acme', baseUrl: 'https://api.acme.example/v1', headers: { 'Content-Type': 'text/plain' }, fetch: fakeFetch([{ status: 200, body: {} }], seen) });
    await io.chat('id', 'p', chatBody, signal());
    expect(seen[0].headers).toEqual({ 'content-type': 'application/json' });
  });

  it('gives up after the time limit, and says so rather than that the person stopped it', async () => {
    const hangs = ((_url: string, init: RequestInit) =>
      new Promise((_, reject) => init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))))) as unknown as typeof fetch;
    const openai = fetchOpenAIIO({ name: 'Acme', baseUrl: 'https://api.acme.example/v1', fetch: hangs, timeoutMs: 30 });
    await expect(openai.chat('id', 'p', chatBody, signal())).rejects.toThrow(/^Acme did not answer in time\.$/);
    await expect(fetchAnthropicIO({ apiKey: key, fetch: hangs, timeoutMs: 30 }).chat('id', chatBody, signal())).rejects.toThrow(/^Anthropic did not answer in time\.$/);
  });

  it('refuses an answer larger than the limit in the app\u2019s words', async () => {
    const big = fakeFetch([{ status: 200, body: 'x'.repeat(MAX_ANSWER_BYTES + 1) }]);
    await expect(fetchOpenAIIO({ name: 'Acme', baseUrl: 'https://api.acme.example/v1', fetch: big }).chat('id', 'p', chatBody, signal())).rejects.toThrow(
      'Acme: The answer was larger than this app accepts.'
    );
  });

  describe('with a stated length', () => {
    /** An answer that states `length`, and how much of it was read. */
    const stating = (length: number, chunks: number) => {
      const seen = { read: 0, canceled: false };
      const body = () =>
        new ReadableStream<Uint8Array>(
          {
            pull(c) {
              if (seen.read === chunks) return c.close();
              seen.read++;
              c.enqueue(new Uint8Array(1024 * 1024).fill(32));
            },
            cancel: () => void (seen.canceled = true)
          },
          { highWaterMark: 0 }
        );
      const f = (async () => new Response(body(), { headers: { 'content-length': String(length) } })) as unknown as typeof fetch;
      const io = fetchOpenAIIO({ name: 'Acme', baseUrl: 'https://api.acme.example/v1', fetch: f });
      return { seen, ask: () => io.chat('id', 'p', chatBody, signal()) };
    };
    const MB = MAX_ANSWER_BYTES / (1024 * 1024);

    it('over the limit, refuses the answer before it reads any of it', async () => {
      const { seen, ask } = stating(MAX_ANSWER_BYTES + 1, MB + 4);
      await expect(ask()).rejects.toThrow('Acme: The answer was larger than this app accepts.');
      expect(seen).toEqual({ read: 0, canceled: true });
    });

    it('that is too small, still stops at the limit', async () => {
      const { seen, ask } = stating(10, MB + 4);
      await expect(ask()).rejects.toThrow('Acme: The answer was larger than this app accepts.');
      expect(seen).toEqual({ read: MB + 1, canceled: true });
    });
  });

  it('stops waiting for the retry when the turn is stopped', async () => {
    const ac = new AbortController();
    const busy = { status: 503, body: { error: { code: 'upstream_unavailable' } } };
    const io = fetchOpenAIIO({ name: 'Editmamei AI', baseUrl: 'https://ai.editmamei.com/v1', apiKey: key, fetch: fakeFetch([busy]) });
    const started = Date.now();
    const pending = io.chat('id', 'p', chatBody, ac.signal);
    setTimeout(() => ac.abort(), 20);
    await expect(pending).rejects.toBeInstanceOf(CancelledError);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
