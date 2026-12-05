import { describe, expect, it } from 'vitest';
import { asksResponses, openaiProvider, testConnection, toOpenAIMessages, type OpenAIIO } from '../src/lib/chat/openai';
import { REASONING_KEY, REASONING_MODEL_KEY, parseResponsesReply, toResponsesInput, toResponsesTools } from '../src/lib/chat/responses';
import type { ChatMsg } from '../src/lib/chat/types';

const IMG = { data: 'aGVsbG8=', mimeType: 'image/png' };
const REASONING = { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'enc', status: 'completed', junk: 1 };

const convo: ChatMsg[] = [
  { role: 'user', text: 'brighten it', images: [IMG] },
  {
    role: 'assistant',
    text: 'Looking.',
    toolCalls: [{ id: 'call_a', name: 'ps_get_preview', args: { id: 1 } }],
    extra: { [REASONING_KEY]: [REASONING], [REASONING_MODEL_KEY]: 'm1' },
    extraFrom: 'gw'
  },
  { role: 'tool', callId: 'call_a', name: 'ps_get_preview', args: {}, text: 'preview', images: [IMG], isError: false },
  { role: 'notice', text: 'ignored' }
];

const opts = (o: Partial<Parameters<typeof toResponsesInput>[1]> = {}) => ({
  keptImages: new Set([2]),
  sendsImages: true,
  providerId: 'gw',
  model: 'm1',
  sendsFiles: false,
  carryReasoning: true,
  ...o
});

describe('Responses input', () => {
  it('turns the conversation into items, with tool images after the results and reasoning before the calls', () => {
    const items = toResponsesInput(convo, opts()) as any[];
    expect(items[0]).toEqual({ role: 'user', content: expect.stringContaining('brighten it') });
    expect(items[1]).toEqual({ type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'enc' });
    expect(items[2]).toEqual({ role: 'assistant', content: 'Looking.' });
    expect(items[3]).toEqual({ type: 'function_call', call_id: 'call_a', name: 'ps_get_preview', arguments: '{"id":1}' });
    expect(items[4]).toEqual({ type: 'function_call_output', call_id: 'call_a', output: 'preview' });
    expect(items[5].role).toBe('user');
    expect(items[5].content[1]).toEqual({ type: 'input_image', image_url: 'data:image/png;base64,aGVsbG8=' });
    expect(items).toHaveLength(6);
  });

  it('sends kept reasoning only back to the provider that made it, and not once refused', () => {
    expect(JSON.stringify(toResponsesInput(convo, opts({ providerId: 'other' })))).not.toContain('enc');
    expect(JSON.stringify(toResponsesInput(convo, opts({ carryReasoning: false })))).not.toContain('enc');
    // Another model behind the same saved provider can't read it.
    expect(JSON.stringify(toResponsesInput(convo, opts({ model: 'm2' })))).not.toContain('enc');
    // Reasoning with no reply after it (an answer cut off while thinking) is not sent on its own.
    const cut: ChatMsg[] = [{ role: 'user', text: 'hi' }, { role: 'assistant', text: '', toolCalls: [], extra: { [REASONING_KEY]: [REASONING], [REASONING_MODEL_KEY]: 'm1' }, extraFrom: 'gw' }];
    expect(JSON.stringify(toResponsesInput(cut, opts()))).not.toContain('enc');
  });

  it('stamps kept reasoning with the model that made it', async () => {
    const io: OpenAIIO = { chat: async () => ({ output: [REASONING, { type: 'message', content: [{ type: 'output_text', text: 'ok' }] }] }) };
    const r = await openaiProvider(io, { providerId: 'gw', model: 'm1', sendsImages: true, api: 'responses' }).complete(req());
    expect(r.extra?.[REASONING_MODEL_KEY]).toBe('m1');
    expect(r.extraFrom).toBe('gw');
  });

  it("matches the provider's words, not its name", () => {
    expect(asksResponses('My Responses API gateway answered with status 400. Bad model.')).toBe(false);
  });

  it('lists tools as non-strict functions', () => {
    expect(toResponsesTools([{ name: 't', description: 'd', inputSchema: { type: 'object' } }])).toEqual([
      { type: 'function', name: 't', description: 'd', parameters: { type: 'object' }, strict: false }
    ]);
  });

  it('never sends Responses reasoning on Chat Completions', () => {
    const msgs = toOpenAIMessages('s', convo, true, 'gw');
    expect(JSON.stringify(msgs)).not.toContain(REASONING_KEY);
  });
});

describe('Responses reply', () => {
  it('reads text, calls, reasoning and usage', () => {
    const r = parseResponsesReply({
      status: 'completed',
      output: [
        REASONING,
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done.' }] },
        { type: 'function_call', call_id: 'call_b', name: 'ps_ping', arguments: '{"x":2}' },
        { type: 'function_call', call_id: 'call_c', name: 'ps_ping', arguments: 'not json' }
      ],
      usage: { input_tokens: 120, output_tokens: 30 }
    });
    expect(r.text).toBe('Done.');
    expect(r.toolCalls[0]).toEqual({ id: 'call_b', name: 'ps_ping', args: { x: 2 } });
    expect(r.toolCalls[1].invalid).toBeTruthy();
    expect(r.extra).toEqual({ [REASONING_KEY]: [{ type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'enc' }] });
    expect(r.usage).toEqual({ input: 120, output: 30 });
  });

  it('reports a cut answer, a refusal and an error body', () => {
    expect(parseResponsesReply({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [] }).stopReason).toBe('length');
    expect(parseResponsesReply({ output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'No.' }] }] }).text).toBe('No.');
    expect(() => parseResponsesReply({ error: { message: 'overloaded' } })).toThrow('The provider said: overloaded');
    expect(() => parseResponsesReply({})).toThrow('does not understand');
  });
});

const GATEWAY =
  "Gateway answered with status 400. Function tools with reasoning_effort are not supported for m-sol in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'.";
const req = () =>
  ({ system: 'sys', messages: [{ role: 'user', text: 'hi' }], tools: [{ name: 'ps_ping', description: 'd', inputSchema: {} }], signal: new AbortController().signal, onText: () => {} }) as any;
const answer = (api: string) => (api === 'responses' ? { output: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }] } : { choices: [{ message: { content: 'ok' } }] });

describe('choosing the API', () => {
  it('on Automatic, moves to Responses when the gateway asks for it, and starts there next turn', async () => {
    expect(asksResponses(GATEWAY)).toBe(true);
    expect(asksResponses('Gateway answered with status 400. Bad model.')).toBe(false);
    const sent: { api: string; body: any }[] = [];
    const io: OpenAIIO = {
      chat: async (_id, _pid, body: any, _s, api = 'chat') => {
        sent.push({ api, body });
        if (api === 'chat') throw new Error(GATEWAY);
        return answer(api);
      }
    };
    const p = openaiProvider(io, { providerId: 'auto-gw', model: 'm-sol', sendsImages: true, api: 'auto' });
    expect((await p.complete(req())).text).toBe('ok');
    expect(p.usedApi()).toBe('responses');
    expect(sent.map((s) => s.api)).toEqual(['chat', 'responses']);
    const body = sent[1].body;
    expect(body.instructions).toBe('sys');
    expect(body.input).toEqual([{ role: 'user', content: 'hi' }]);
    expect(body.tools[0]).toMatchObject({ type: 'function', name: 'ps_ping', strict: false });
    expect(body.include).toEqual(['reasoning.encrypted_content']);
    expect(body.reasoning).toBeUndefined();
    await openaiProvider(io, { providerId: 'auto-gw', model: 'm-sol', sendsImages: true, api: 'auto' }).complete(req());
    expect(sent.map((s) => s.api)).toEqual(['chat', 'responses', 'responses']);
  });

  it('goes back to Chat Completions with reasoning off when the address has no Responses API', async () => {
    const sent: { api: string; body: any }[] = [];
    const io: OpenAIIO = {
      chat: async (_id, _pid, body: any, _s, api = 'chat') => {
        sent.push({ api, body });
        if (api === 'responses') throw new Error('Gateway answered with status 404. Not found.');
        if (body.reasoning_effort !== 'none') throw new Error(GATEWAY);
        return answer(api);
      }
    };
    const p = openaiProvider(io, { providerId: 'no-resp', model: 'm-sol', sendsImages: true, api: 'auto' });
    expect((await p.complete(req())).text).toBe('ok');
    expect(sent.map((s) => [s.api, s.body.reasoning_effort])).toEqual([
      ['chat', undefined],
      ['responses', undefined],
      ['chat', undefined],
      ['chat', 'none']
    ]);
    expect(p.usedApi()).toBe('chat');
  });

  it('on Chat Completions never tries Responses, and a chosen effort is sent as chosen on each API', async () => {
    const sent: { api: string; body: any }[] = [];
    const io: OpenAIIO = {
      chat: async (_id, _pid, body: any, _s, api = 'chat') => {
        sent.push({ api, body });
        return answer(api);
      }
    };
    await openaiProvider(io, { providerId: 'c', model: 'm', sendsImages: true, api: 'chat', reasoning: 'low' }).complete(req());
    await openaiProvider(io, { providerId: 'r', model: 'm', sendsImages: true, api: 'responses', reasoning: 'high' }).complete(req());
    expect(sent[0]).toMatchObject({ api: 'chat', body: { reasoning_effort: 'low' } });
    expect(sent[1]).toMatchObject({ api: 'responses', body: { reasoning: { effort: 'high' } } });
    const failing: OpenAIIO = { chat: async () => { throw new Error(GATEWAY); } };
    await expect(openaiProvider(failing, { providerId: 'c2', model: 'm', sendsImages: true, api: 'chat', reasoning: 'low' }).complete(req())).rejects.toThrow(
      'not supported'
    );
  });

  it('drops kept reasoning when a Responses provider refuses it, and remembers that', async () => {
    const sent: any[] = [];
    const io: OpenAIIO = {
      chat: async (_id, _pid, body: any) => {
        sent.push(body);
        if (body.include) throw new Error("Gateway answered with status 400. Unknown parameter: 'include'.");
        return answer('responses');
      }
    };
    const o = { providerId: 'no-include', model: 'm', sendsImages: true, api: 'responses' as const };
    await openaiProvider(io, o).complete(req());
    await openaiProvider(io, o).complete(req());
    expect(sent.map((b) => !!b.include)).toEqual([true, false, false]);
  });

  it('Test connection says which API answered', async () => {
    const io: OpenAIIO = {
      chat: async (_id, _pid, _body, _s, api = 'chat') => {
        if (api === 'chat') throw new Error(GATEWAY);
        return { output: [{ type: 'function_call', call_id: 'c', name: 'check_connection', arguments: '{}' }] };
      }
    };
    const r = await testConnection(io, { providerId: 'tc', model: 'm-sol', api: 'auto', reasoning: 'default' });
    expect(r).toEqual({ api: 'responses', text: '', calledTool: true });
  });
});
