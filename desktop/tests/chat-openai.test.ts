import { describe, expect, it } from 'vitest';
import {
  MAX_OPENAI_TOOLS,
  asksReasoningOff,
  PROVIDER_PRESETS,
  isLocalBase,
  openaiProvider,
  parseOpenAIReply,
  toOpenAIMessages,
  toOpenAITools,
  type OpenAIIO
} from '../src/lib/chat/openai';
import { runTurn } from '../src/lib/chat/loop';
import { parseSettings, DEFAULT_SETTINGS } from '../src/lib/chat/settings.svelte';
import type { ChatMsg } from '../src/lib/chat/types';

const IMG = { data: 'aGVsbG8=', mimeType: 'image/png' };
const NEW = { data: 'bmV3', mimeType: 'image/jpeg' };

const convo: ChatMsg[] = [
  { role: 'user', text: 'brighten it' },
  {
    role: 'assistant',
    text: '',
    toolCalls: [
      { id: 'a', name: 'ps_document', args: { op: 'list' } },
      { id: 'b', name: 'ps_get_preview', args: { id: 1 } }
    ]
  },
  { role: 'tool', callId: 'a', name: 'ps_document', args: {}, text: '1 document', images: [], isError: false },
  { role: 'tool', callId: 'b', name: 'ps_get_preview', args: {}, text: 'preview', images: [IMG], isError: false },
  { role: 'notice', text: 'ignored' }
];

describe('OpenAI messages', () => {
  it('puts the system message first, JSON-string arguments on tool calls and ids on results', () => {
    const out = toOpenAIMessages('SYS', convo, true);
    expect(out[0]).toEqual({ role: 'system', content: 'SYS' });
    expect(out[1]).toEqual({ role: 'user', content: 'brighten it' });
    expect(out[2]).toEqual({
      role: 'assistant',
      content: null,
      tool_calls: [
        { id: 'a', type: 'function', function: { name: 'ps_document', arguments: '{"op":"list"}' } },
        { id: 'b', type: 'function', function: { name: 'ps_get_preview', arguments: '{"id":1}' } }
      ]
    });
    expect(out[3]).toEqual({ role: 'tool', tool_call_id: 'a', content: '1 document' });
    expect(out[4]).toEqual({ role: 'tool', tool_call_id: 'b', content: 'preview' });
  });

  it('sends tool-result images in a user message after the whole group of results', () => {
    const out = toOpenAIMessages('SYS', convo, true);
    const last = out[out.length - 1];
    expect(out[out.length - 2].role).toBe('tool');
    expect(last).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: 'Image returned by ps_get_preview.' },
        { type: 'image_url', image_url: { url: `data:image/png;base64,${IMG.data}` } }
      ]
    });
  });

  it('keeps only the newest images and sends none to a text-only model', () => {
    const longer: ChatMsg[] = [...convo, { role: 'assistant', text: 'ok', toolCalls: [] }, { role: 'user', text: 'marked', images: [NEW], fromPanel: true }];
    const json = JSON.stringify(toOpenAIMessages('S', longer, true));
    expect(json).not.toContain(IMG.data);
    expect(json).toContain(`data:image/jpeg;base64,${NEW.data}`);
    expect(json).toContain('earlier image was left out');
    const plain = JSON.stringify(toOpenAIMessages('S', longer, false));
    expect(plain).not.toContain('image_url');
    expect(plain).not.toContain(NEW.data);
    expect(plain).toContain('cannot see images');
  });

  it('skips images of a type the providers do not take', () => {
    const out = toOpenAIMessages('S', [{ role: 'user', text: 'hi', images: [{ data: 'x', mimeType: 'image/tiff' }] }], true);
    expect(out[1]).toEqual({ role: 'user', content: 'hi' });
  });
});

describe('OpenAI reply', () => {
  it('reads text and tool calls', () => {
    const r = parseOpenAIReply({
      choices: [
        {
          finish_reason: 'tool_calls',
          message: {
            content: 'Looking.',
            tool_calls: [{ id: 'c1', type: 'function', function: { name: 'ps_document', arguments: '{"op":"list"}' } }]
          }
        }
      ]
    });
    expect(r).toEqual({ text: 'Looking.', toolCalls: [{ id: 'c1', name: 'ps_document', args: { op: 'list' } }] });
  });

  it('turns malformed arguments into a call the model is told about', () => {
    const r = parseOpenAIReply({
      choices: [{ message: { content: null, tool_calls: [{ id: 'x', function: { name: 'ps_ping', arguments: '{"op":' } }, { id: 'y', function: { name: 'ps_ping', arguments: '[1]' } }, { function: { name: 'ps_ping', arguments: '' } }] } }]
    });
    expect(r.toolCalls).toHaveLength(3);
    expect(r.toolCalls[0].invalid).toMatch(/not valid JSON/);
    expect(r.toolCalls[1].invalid).toMatch(/not a JSON object/);
    expect(r.toolCalls[2]).toMatchObject({ args: {} });
    expect(r.toolCalls[2].invalid).toBeUndefined();
    expect(r.toolCalls[2].id).toBeTruthy();
  });

  it('maps finish_reason length to the length stop', () => {
    expect(parseOpenAIReply({ choices: [{ finish_reason: 'length', message: { content: '' } }] }).stopReason).toBe('length');
    expect(parseOpenAIReply({ choices: [{ finish_reason: 'stop', message: { content: 'a' } }] }).stopReason).toBeUndefined();
  });

  it('rejects a reply with no message', () => {
    expect(() => parseOpenAIReply({})).toThrow();
    expect(() => parseOpenAIReply({ choices: [] })).toThrow();
  });

  it('the loop reports a malformed call to the model instead of running it', async () => {
    const io: OpenAIIO = {
      async chat() {
        return { choices: [{ message: { content: null, tool_calls: [{ id: 'x', function: { name: 'ps_ping', arguments: 'nope' } }] } }] };
      }
    };
    const history: ChatMsg[] = [{ role: 'user', text: 'go' }];
    let ran = 0;
    await runTurn(
      history,
      {
        provider: openaiProvider(io, { providerId: 'p', model: 'm', sendsImages: true }),
        system: 's',
        tools: [{ name: 'ps_ping', description: 'd', inputSchema: {} }],
        runTool: async () => {
          ran++;
          return { text: 'ok', images: [], isError: false };
        },
        maxSteps: 1
      },
      new AbortController().signal
    );
    expect(ran).toBe(0);
    expect(history.find((m) => m.role === 'tool')).toMatchObject({ isError: true, text: expect.stringContaining('not valid JSON') });
  });
});

describe('OpenAI request', () => {
  it('lists function tools, at most 128, and sends no key or address', async () => {
    const many = Array.from({ length: 200 }, (_, i) => ({ name: `t${i}`, description: 'd', inputSchema: { type: 'object' } }));
    expect(toOpenAITools(many)).toHaveLength(MAX_OPENAI_TOOLS);
    expect(toOpenAITools(many.slice(0, 1))[0]).toEqual({ type: 'function', function: { name: 't0', description: 'd', parameters: { type: 'object' } } });
    const calls: unknown[][] = [];
    const io: OpenAIIO = {
      async chat(_id, providerId, body) {
        calls.push([providerId, body]);
        return { choices: [{ message: { content: 'hi' } }] };
      }
    };
    const texts: string[] = [];
    const reply = await openaiProvider(io, { providerId: 'abc', model: 'gpt-x', sendsImages: true }).complete({
      system: 'SYS',
      messages: [{ role: 'user', text: 'hello' }],
      tools: many,
      signal: new AbortController().signal,
      onText: (d) => texts.push(d)
    });
    expect(reply.text).toBe('hi');
    expect(texts).toEqual(['hi']);
    const [pid, body] = calls[0] as [string, any];
    expect(pid).toBe('abc');
    expect(body.model).toBe('gpt-x');
    expect(body.tools).toHaveLength(MAX_OPENAI_TOOLS);
    expect(JSON.stringify(body)).not.toMatch(/api[-_]?key|authorization|base_url/i);
  });

  it('knows the presets and which addresses are this computer', () => {
    expect(PROVIDER_PRESETS.map((p) => p.baseUrl)).toEqual([
      'https://ai.editmamei.com/v1',
      'https://api.openai.com/v1',
      'https://generativelanguage.googleapis.com/v1beta/openai',
      'https://openrouter.ai/api/v1'
    ]);
    expect(isLocalBase('http://127.0.0.1:11434/v1')).toBe(true);
    expect(isLocalBase('http://localhost:1234')).toBe(true);
    expect(isLocalBase('https://api.openai.com/v1')).toBe(false);
    expect(isLocalBase('nonsense')).toBe(false);
  });
});

describe('settings with saved providers', () => {
  it('keeps a valid provider id and kind, and drops junk', () => {
    const ok = parseSettings(JSON.stringify({ provider: 'openai-compatible', providerId: '0123456789abcdef' }));
    expect(ok.provider).toBe('openai-compatible');
    expect(ok.providerId).toBe('0123456789abcdef');
    const bad = parseSettings(JSON.stringify({ provider: 'openai-compatible', providerId: '../../etc' }));
    expect(bad.providerId).toBe(DEFAULT_SETTINGS.providerId);
    expect(parseSettings(JSON.stringify({ provider: 'nope' })).provider).toBe('ollama');
  });
});

describe('provider fields that must go back unchanged', () => {
  it("keeps Gemini's thought signature on a tool call and sends it with the next request", () => {
    const sig = { google: { thought_signature: 'c2ln' } };
    const reply = parseOpenAIReply({
      choices: [
        {
          message: {
            content: null,
            tool_calls: [
              { id: 'call_1', type: 'function', function: { name: 'ps_ping', arguments: '{}' }, extra_content: sig }
            ],
            reasoning_details: [{ type: 'reasoning.encrypted', data: 'xyz' }]
          }
        }
      ]
    });
    expect(reply.toolCalls[0].extra).toEqual({ extra_content: sig });
    expect(reply.extra).toEqual({ reasoning_details: [{ type: 'reasoning.encrypted', data: 'xyz' }] });
    const from = 'aaaaaaaaaaaaaaaa';
    const history: ChatMsg[] = [
      { role: 'user', text: 'ping' },
      {
        role: 'assistant',
        text: '',
        toolCalls: reply.toolCalls.map((c) => ({ ...c, extraFrom: from })),
        extra: reply.extra,
        extraFrom: from
      },
      { role: 'tool', callId: 'call_1', name: 'ps_ping', args: {}, text: 'ok', images: [], isError: false }
    ];
    const assistant = (toOpenAIMessages('sys', history, true, from) as any[]).find((m) => m.role === 'assistant');
    expect(assistant.tool_calls[0].extra_content).toEqual(sig);
    expect(assistant.tool_calls[0].function).toEqual({ name: 'ps_ping', arguments: '{}' });
    expect(assistant.reasoning_details).toEqual([{ type: 'reasoning.encrypted', data: 'xyz' }]);
    // Switched to another provider mid-conversation: the fields stay behind.
    const other = (toOpenAIMessages('sys', history, true, 'bbbbbbbbbbbbbbbb') as any[]).find(
      (m) => m.role === 'assistant'
    );
    expect(other.tool_calls[0].extra_content).toBeUndefined();
    expect(other.reasoning_details).toBeUndefined();
  });

  it('tags kept fields with the provider that sent them', async () => {
    const io: OpenAIIO = {
      chat: async () => ({
        choices: [
          {
            message: {
              content: null,
              tool_calls: [
                { id: 'c', type: 'function', function: { name: 'ps_ping', arguments: '{}' }, extra_content: { g: 1 } }
              ]
            }
          }
        ]
      })
    };
    const p = openaiProvider(io, { providerId: 'cccccccccccccccc', model: 'm', sendsImages: true });
    const r = await p.complete({ system: 's', messages: [], tools: [], onText: () => {} } as any);
    expect(r.toolCalls[0].extraFrom).toBe('cccccccccccccccc');
  });

  it('turns reasoning off for a model whose gateway refuses its default effort with tools, then keeps it off', async () => {
    const refusal =
      "Gateway answered with status 400. Function tools with reasoning_effort are not supported for m-sol in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'.";
    expect(asksReasoningOff(refusal)).toBe(true);
    expect(asksReasoningOff('Gateway answered with status 400. Unknown parameter: tools.')).toBe(false);
    expect(asksReasoningOff("Gateway answered with status 500. reasoning_effort 'none'")).toBe(false);

    const sent: any[] = [];
    const io: OpenAIIO = {
      chat: async (_id, _pid, body: any) => {
        sent.push(body);
        if (body.reasoning_effort !== 'none') throw new Error(refusal);
        return { choices: [{ message: { content: 'ok' } }] };
      }
    };
    const req = () => ({ system: 's', messages: [{ role: 'user', text: 'hi' }], tools: [{ name: 'ps_ping', description: 'd', inputSchema: {} }], signal: new AbortController().signal, onText: () => {} }) as any;
    expect((await openaiProvider(io, { providerId: 'gw', model: 'm-sol', sendsImages: true }).complete(req())).text).toBe('ok');
    expect(sent.map((b) => b.reasoning_effort)).toEqual([undefined, 'none']);
    // A new turn (a new provider object) sends it from the start.
    await openaiProvider(io, { providerId: 'gw', model: 'm-sol', sendsImages: true }).complete(req());
    expect(sent.map((b) => b.reasoning_effort)).toEqual([undefined, 'none', 'none']);
    // Another model is not touched, and any other error is shown as it is.
    const other: OpenAIIO = { chat: async () => { throw new Error('Gateway answered with status 400. Bad model.'); } };
    await expect(openaiProvider(other, { providerId: 'gw', model: 'm2', sendsImages: true }).complete(req())).rejects.toThrow('Bad model.');
  });

  it('shows a refusal and an error body in words', () => {
    expect(parseOpenAIReply({ choices: [{ message: { content: null, refusal: 'I cannot help with that.' } }] }).text).toBe(
      'I cannot help with that.'
    );
    expect(() => parseOpenAIReply({ error: { message: 'Upstream model is overloaded' } })).toThrow(
      'The provider said: Upstream model is overloaded'
    );
  });
});
