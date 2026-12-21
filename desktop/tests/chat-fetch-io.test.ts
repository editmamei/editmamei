// The providers' fetch transports: the same request rules and error sentences as the app's Rust commands.
import { describe, expect, it } from 'vitest';
import { ANTHROPIC_BETAS, anthropicRequest, fetchAnthropicIO, fetchOpenAIIO, openaiBody } from '../src/lib/chat/fetch-io';
import { asksResponses, refusedRequest } from '../src/lib/chat/openai';
import { CancelledError } from '../src/lib/chat/types';

type Seen = { url: string; headers: Record<string, string>; body: Record<string, unknown> };

function fakeFetch(answers: { status: number; body: unknown }[], seen: Seen[] = []) {
  let i = 0;
  const f = (async (url: string, init: RequestInit) => {
    seen.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(init.body as string) });
    const a = answers[Math.min(i++, answers.length - 1)];
    return new Response(typeof a.body === 'string' ? a.body : JSON.stringify(a.body), { status: a.status });
  }) as unknown as typeof fetch;
  return f;
}
const key = 'sk-test-not-real';
const signal = () => new AbortController().signal;

describe('anthropicRequest', () => {
  it('sends betas from the list as the header, never in the body, and clamps the reply limit', () => {
    const r = anthropicRequest(key, { model: 'm', messages: [], max_tokens: 999_999, betas: [ANTHROPIC_BETAS[2], 'evil\r\nx: y', ANTHROPIC_BETAS[0]] });
    expect(r.headers).toMatchObject({ 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-beta': `${ANTHROPIC_BETAS[0]},${ANTHROPIC_BETAS[2]}` });
    expect(r.body).toEqual({ model: 'm', messages: [], max_tokens: 16_000, stream: false });
    expect(anthropicRequest(key, { model: 'm', messages: [] }).body.max_tokens).toBe(4096);
    expect(anthropicRequest(key, { model: 'm', messages: [] }).headers['anthropic-beta']).toBeUndefined();
  });
});

describe('fetchAnthropicIO', () => {
  it('posts to the Messages address and returns the answer', async () => {
    const seen: Seen[] = [];
    const io = fetchAnthropicIO({ apiKey: key, fetch: fakeFetch([{ status: 200, body: { content: [] } }], seen) });
    expect(await io.chat('id', { model: 'm', messages: [] }, signal())).toEqual({ content: [] });
    expect(seen[0].url).toBe('https://api.anthropic.com/v1/messages');
  });

  it('says what went wrong in the app’s words, with the key scrubbed', async () => {
    const io = (status: number) => fetchAnthropicIO({ apiKey: key, fetch: fakeFetch([{ status, body: { error: { message: `bad ${key}` } } }]) });
    await expect(io(401).chat('id', {}, signal())).rejects.toThrow('Anthropic did not accept the API key.');
    await expect(io(429).chat('id', {}, signal())).rejects.toThrow('Anthropic says the rate limit was reached. bad ***');
    await expect(io(500).chat('id', {}, signal())).rejects.toThrow('Anthropic answered with status 500. bad ***');
  });

  it('turns an abort into CancelledError', async () => {
    const ac = new AbortController();
    ac.abort();
    const f = (async () => {
      throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    }) as unknown as typeof fetch;
    await expect(fetchAnthropicIO({ apiKey: key, fetch: f }).chat('id', {}, ac.signal)).rejects.toBeInstanceOf(CancelledError);
  });
});

describe('openaiBody', () => {
  it('turns off streaming and storage, keeps only function tools, and drops an odd cache key', () => {
    expect(openaiBody({ model: 'm', messages: [], max_tokens: 1e9, prompt_cache_key: 'a b' }, 'chat')).toEqual({ model: 'm', messages: [], max_tokens: 16_000, stream: false });
    expect(
      openaiBody({ model: 'm', input: [], tools: [{ type: 'function', name: 'f' }, { type: 'mcp', server_url: 'https://elsewhere.example' }], prompt_cache_key: 'chat-1' }, 'responses')
    ).toEqual({ model: 'm', input: [], tools: [{ type: 'function', name: 'f' }], prompt_cache_key: 'chat-1', store: false, stream: false });
  });
});

describe('fetchOpenAIIO', () => {
  it('posts to the API it is asked for, with the key and any extra headers', async () => {
    const seen: Seen[] = [];
    const io = fetchOpenAIIO({ name: 'Acme', baseUrl: 'https://api.acme.example/v1/', apiKey: key, headers: { 'x-extra': '1' }, fetch: fakeFetch([{ status: 200, body: {} }], seen) });
    await io.chat('id', 'p', { model: 'm', messages: [] }, signal());
    await io.chat('id', 'p', { model: 'm', input: [] }, signal(), 'responses');
    expect(seen.map((s) => s.url)).toEqual(['https://api.acme.example/v1/chat/completions', 'https://api.acme.example/v1/responses']);
    expect(seen[0].headers).toMatchObject({ authorization: `Bearer ${key}`, 'x-extra': '1' });
  });

  it('words a refusal so the provider’s retries read it', async () => {
    const io = fetchOpenAIIO({ name: 'Acme', baseUrl: 'https://api.acme.example/v1', apiKey: key, fetch: fakeFetch([{ status: 400, body: { error: { message: 'Use the /v1/responses API for this model.' } } }]) });
    const e = await io.chat('id', 'p', {}, signal()).catch((x: Error) => x);
    expect((e as Error).message).toBe('Acme answered with status 400. Use the /v1/responses API for this model.');
    expect(asksResponses((e as Error).message)).toBe(true);
    expect(refusedRequest((e as Error).message)).toBe(true);
  });

  it('tries Editmamei AI once more when every model was busy, and uses its own words', async () => {
    const seen: Seen[] = [];
    const busy = { status: 503, body: { error: { code: 'upstream_unavailable' } } };
    const waits: number[] = [];
    const io = (answers: { status: number; body: unknown }[]) =>
      fetchOpenAIIO({ name: 'Editmamei AI', baseUrl: 'https://ai.editmamei.com/v1', apiKey: key, fetch: fakeFetch(answers, seen), sleep: async (ms) => void waits.push(ms) });
    expect(await io([busy, { status: 200, body: { ok: 1 } }]).chat('id', 'p', {}, signal())).toEqual({ ok: 1 });
    expect(waits).toEqual([5000]);
    await expect(io([busy, busy]).chat('id', 'p', {}, signal())).rejects.toThrow('Editmamei AI is busy right now (status 503). Try again in a minute.');
    await expect(io([{ status: 402, body: {} }]).chat('id', 'p', {}, signal())).rejects.toThrow('Out of Editmamei AI balance.');
  });
});
