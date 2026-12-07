import { describe, expect, it } from 'vitest';
import {
  OllamaStreamParser,
  ollamaProvider,
  toOllamaMessages,
  toOllamaTools,
  type OllamaIO
} from '../src/lib/chat/ollama';
import {
  anthropicBody,
  anthropicProvider,
  fallbackModel,
  featuresFor,
  isCurrentClaude,
  parseAnthropicReply,
  refusedFeature,
  resetRefusedFeatures,
  toAnthropicMessages,
  toAnthropicTools,
  type AnthropicIO
} from '../src/lib/chat/anthropic';
import { parseSettings, DEFAULT_SETTINGS } from '../src/lib/chat/settings.svelte';
import type { ChatMsg } from '../src/lib/chat/types';

const IMG = { data: 'aGVsbG8=', mimeType: 'image/png' };

const convo: ChatMsg[] = [
  { role: 'user', text: 'brighten it' },
  { role: 'assistant', text: 'Looking.', toolCalls: [{ id: 'a', name: 'ps_document', args: { op: 'list' } }, { id: 'b', name: 'ps_get_preview', args: { id: 1 } }] },
  { role: 'tool', callId: 'a', name: 'ps_document', args: {}, text: '1 document', images: [], isError: false },
  { role: 'tool', callId: 'b', name: 'ps_get_preview', args: {}, text: 'preview', images: [IMG], isError: false },
  { role: 'notice', text: 'ignored by providers' }
];

describe('Ollama messages', () => {
  it('sends tool calls and results, and images only to a vision model', () => {
    const plain = toOllamaMessages('SYS', convo, false);
    expect(plain[0]).toEqual({ role: 'system', content: 'SYS' });
    expect(plain[2].tool_calls?.[0].function).toEqual({ name: 'ps_document', arguments: { op: 'list' } });
    expect(plain[3]).toMatchObject({ role: 'tool', tool_name: 'ps_document' });
    expect(plain[4].content).toContain('cannot see images');
    expect(JSON.stringify(plain)).not.toContain(IMG.data);

    const vision = toOllamaMessages('SYS', convo, true);
    const last = vision[vision.length - 1];
    expect(last).toMatchObject({ role: 'user', images: [IMG.data] });
    expect(vision[vision.length - 2].role).toBe('tool'); // images come after the whole group of results
  });
  it('sends a vision model only the newest images; older ones become a note', () => {
    const MARKED = { data: 'bWFya2Vk', mimeType: 'image/png' };
    const longer: ChatMsg[] = [
      ...convo,
      { role: 'assistant', text: 'A yellow circle.', toolCalls: [] },
      { role: 'user', text: 'The user marked image 1.', images: [MARKED], fromPanel: true },
      { role: 'user', text: 'What is in the box?' }
    ];
    const out = toOllamaMessages('SYS', longer, true);
    const json = JSON.stringify(out);
    expect(json).not.toContain(IMG.data);
    expect(out.filter((m) => m.images?.length)).toEqual([expect.objectContaining({ role: 'user', images: [MARKED.data] })]);
    expect(out.find((m) => m.role === 'tool' && m.tool_name === 'ps_get_preview')?.content).toContain('earlier image was left out');
    expect(out.some((m) => m.content.includes('Image returned by'))).toBe(false);
  });
  it('turns a context overflow into words a person can act on', () => {
    const p = new OllamaStreamParser(() => {});
    expect(() => p.push(JSON.stringify({ error: 'request (16969 tokens) exceeds the available context size (16384 tokens), try increasing it' }))).toThrow(/Start a new chat/);
    expect(() => new OllamaStreamParser(() => {}).push(JSON.stringify({ error: 'model not found' }))).toThrow('model not found');
  });
  it('shapes tools as functions', () => {
    expect(toOllamaTools([{ name: 'x', description: 'd', inputSchema: { type: 'object' } }])).toEqual([
      { type: 'function', function: { name: 'x', description: 'd', parameters: { type: 'object' } } }
    ]);
  });
});

describe('Ollama stream', () => {
  const lines = [
    '{"message":{"role":"assistant","content":"Hel"},"done":false}',
    '{"message":{"role":"assistant","content":"lo"},"done":false}',
    '{"message":{"role":"assistant","content":"","tool_calls":[{"function":{"name":"ps_ping","arguments":{}}},{"function":{"name":"ps_document","arguments":"{\\"op\\":\\"list\\"}"}}]},"done":true}'
  ];
  it('collects text and tool calls', () => {
    const got: string[] = [];
    const p = new OllamaStreamParser((d) => got.push(d));
    lines.forEach((l) => p.push(l));
    expect(got).toEqual(['Hel', 'lo']);
    expect(p.text).toBe('Hello');
    expect(p.toolCalls.map((c) => [c.name, c.args])).toEqual([
      ['ps_ping', {}],
      ['ps_document', { op: 'list' }]
    ]);
    expect(p.done).toBe(true);
  });
  it('throws the error Ollama reports', () => {
    expect(() => new OllamaStreamParser(() => {}).push('{"error":"model not found"}')).toThrow('model not found');
  });
  it('provider asks for num_ctx and think:false only when the model thinks', async () => {
    const seen: any[] = [];
    const io: OllamaIO = {
      async chat(_id, body, onLine) {
        seen.push(body);
        lines.forEach(onLine);
      }
    };
    const req = { system: 's', messages: convo, tools: [], signal: new AbortController().signal, onText: () => {} };
    const reply = await ollamaProvider(io, { model: 'm', numCtx: 16384, vision: false, thinking: true }).complete(req);
    await ollamaProvider(io, { model: 'm', numCtx: 8192, vision: false, thinking: false }).complete(req);
    expect(reply.toolCalls).toHaveLength(2);
    expect(seen[0]).toMatchObject({ model: 'm', options: { num_ctx: 16384 }, think: false });
    expect(seen[0].tools).toBeUndefined();
    expect(seen[1].think).toBeUndefined();
    expect(seen[1].options.num_ctx).toBe(8192);
  });
});

describe('Anthropic messages', () => {
  it('puts tool results in one user message, with images inside them', () => {
    const msgs = toAnthropicMessages(convo);
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    const results = msgs[2].content as any[];
    expect(results.map((b) => b.type)).toEqual(['tool_result', 'tool_result']);
    expect(results[1].tool_use_id).toBe('b');
    expect(results[1].content[1]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: IMG.data } });
    expect((msgs[1].content as any[]).map((b) => b.type)).toEqual(['text', 'tool_use', 'tool_use']);
  });
  it('merges panel context after the results and marks errors', () => {
    const msgs = toAnthropicMessages([
      { role: 'assistant', text: '', toolCalls: [{ id: 'a', name: 'x', args: {} }] },
      { role: 'tool', callId: 'a', name: 'x', args: {}, text: 'boom', images: [], isError: true },
      { role: 'user', text: 'marks', images: [IMG], fromPanel: true }
    ]);
    expect(msgs).toHaveLength(2);
    const u = msgs[1].content as any[];
    expect(u[0]).toMatchObject({ type: 'tool_result', is_error: true });
    expect(u.map((b) => b.type)).toEqual(['tool_result', 'text', 'image']);
  });
  it('names input_schema and reads text plus tool_use', () => {
    expect(toAnthropicTools([{ name: 'x', description: 'd', inputSchema: { type: 'object' } }])[0]).toEqual({
      name: 'x',
      description: 'd',
      input_schema: { type: 'object' }
    });
    expect(
      parseAnthropicReply({ content: [{ type: 'text', text: 'ok' }, { type: 'tool_use', id: 't1', name: 'ps_ping', input: { a: 1 } }] })
    ).toMatchObject({ text: 'ok', toolCalls: [{ id: 't1', name: 'ps_ping', args: { a: 1 } }] });
    expect(() => parseAnthropicReply({})).toThrow();
  });
  it('sends the request through the injected transport and nothing else', async () => {
    const calls: any[] = [];
    const io: AnthropicIO = {
      async chat(_id, body) {
        calls.push(body);
        return { content: [{ type: 'text', text: 'hi' }] };
      }
    };
    const texts: string[] = [];
    const reply = await anthropicProvider(io, 'some-model').complete({
      system: 'SYS',
      messages: [{ role: 'user', text: 'hello' }],
      tools: [{ name: 'ps_ping', description: 'd', inputSchema: { type: 'object' } }],
      signal: new AbortController().signal,
      onText: (d) => texts.push(d)
    });
    expect(reply.text).toBe('hi');
    expect(texts).toEqual(['hi']);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      model: 'some-model',
      system: [{ type: 'text', text: 'SYS' }],
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }]
    });
    expect(JSON.stringify(calls[0])).not.toMatch(/api[-_]?key|x-api-key/i);
  });
  it('marks the cache after the tools, the system prompt and the newest message, and nowhere else', () => {
    const tools = ['a', 'b', 'c'].map((name) => ({ name, description: 'd', inputSchema: { type: 'object' } }));
    const body = anthropicBody('m', { system: 'SYS', messages: convo, tools });
    const marked = (x: any) => x.cache_control?.type === 'ephemeral';
    expect(body.tools!.map(marked)).toEqual([false, false, true]);
    expect(body.system).toEqual([{ type: 'text', text: 'SYS', cache_control: { type: 'ephemeral' } }]);
    const blocks = body.messages.flatMap((m) => m.content);
    expect(blocks.map(marked)).toEqual(blocks.map((_, i) => i === blocks.length - 1));
    // Every breakpoint the API allows is four; this uses three.
    expect(JSON.stringify(body).match(/cache_control/g)).toHaveLength(3);
  });
  it('builds the same cached prefix on every round, and no mark when there is nothing to mark', () => {
    const tools = [{ name: 'a', description: 'd', inputSchema: { type: 'object' } }];
    const one = anthropicBody('m', { system: 'SYS', messages: convo.slice(0, 1), tools });
    const two = anthropicBody('m', { system: 'SYS', messages: convo, tools });
    expect(JSON.stringify([one.tools, one.system])).toBe(JSON.stringify([two.tools, two.system]));
    // The marks go on copies: the chat's own messages and tool specs are untouched, so a second round adds no extra mark.
    const before = JSON.stringify([convo, tools]);
    const again = anthropicBody('m', { system: 'SYS', messages: convo, tools });
    expect(JSON.stringify([convo, tools])).toBe(before);
    expect(JSON.stringify(again).match(/cache_control/g)).toHaveLength(3);
    const bare = anthropicBody('m', { system: '', messages: [], tools: [] });
    expect(bare).toEqual({ model: 'm', max_tokens: 4096, system: '', messages: [] });
  });
});

describe('Anthropic requests to current models', () => {
  const raw = [
    { type: 'thinking', thinking: '', signature: 'sig' },
    { type: 'text', text: 'Looking first.' },
    { type: 'tool_use', id: 't1', name: 'ps_ping', input: {} },
    { type: 'tool_use', id: 't2', name: 'ps_overview', input: {} }
  ];
  const withRaw = (toolCalls: string[], from = 'anthropic'): ChatMsg[] => [
    { role: 'user', text: 'hi' },
    {
      role: 'assistant',
      text: 'Looking first.',
      toolCalls: toolCalls.map((id) => ({ id, name: id === 't1' ? 'ps_ping' : 'ps_overview', args: {} })),
      extra: { anthropic_content: raw, anthropic_model: 'claude-sonnet-5-5' },
      extraFrom: from
    },
    ...toolCalls.map((id): ChatMsg => ({ role: 'tool', callId: id, name: 'x', args: {}, text: 'ok', images: [], isError: false }))
  ];

  it('knows which models take thinking and effort', () => {
    for (const m of ['claude-sonnet-5-5', 'claude-opus-4-6', 'claude-sonnet-4-6', 'claude-haiku-5-5', 'claude-fable-5-2', 'claude-opus-5', 'claude-opus-4-8-20260101'])
      expect(isCurrentClaude(m), m).toBe(true);
    for (const m of ['claude-haiku-4-5', 'claude-sonnet-4-5', 'claude-opus-4-5', 'claude-3-5-sonnet-latest', 'some-model', 'claude-sonnet-5x'])
      expect(isCurrentClaude(m), m).toBe(false);
  });

  it('gives a current model thinking with readable notes, medium effort, the fallback and room to think', () => {
    resetRefusedFeatures();
    const f = featuresFor('claude-sonnet-5-5');
    expect([...f].sort()).toEqual(['binding', 'display', 'effort', 'fallbacks', 'inline', 'replay', 'thinking']);
    expect(featuresFor('claude-haiku-5-5').has('fallbacks')).toBe(false);
    expect(featuresFor('claude-haiku-4-5').size).toBe(0);
    const body = anthropicBody('claude-sonnet-5-5', { system: 'S', messages: [{ role: 'user', text: 'hi' }], tools: [] }, f);
    expect(body).toMatchObject({
      max_tokens: 16000,
      thinking: { type: 'adaptive', display: 'updates', block_binding: { prefix_mismatch_behavior: 'drop_block' } },
      output_config: { effort: 'medium' },
      fallbacks: 'default'
    });
    expect([...body.betas!].sort()).toEqual(['server-side-fallback-2026-07-01', 'thinking-binding-controls-2026-08-01', 'thinking-display-updates-2026-08-18']);
    // Without thinking, its two options and their betas go too.
    const noThinking = anthropicBody('claude-sonnet-5-5', { system: 'S', messages: [], tools: [] }, new Set(['display', 'binding', 'fallbacks']));
    expect(noThinking).not.toHaveProperty('thinking');
    expect(noThinking.betas).toEqual(['server-side-fallback-2026-07-01']);
  });

  it('sends the reply back as it arrived, thinking included, without tool calls the app dropped', () => {
    const before = JSON.stringify(raw);
    const one = toAnthropicMessages(withRaw(['t1']), 'claude-sonnet-5-5');
    expect(one[1].content.map((b: any) => b.type + (b.id ? ':' + b.id : ''))).toEqual(['thinking', 'text', 'tool_use:t1']);
    expect((one[1].content[0] as any).signature).toBe('sig');
    // The cache mark goes on a copy, never on the kept blocks.
    anthropicBody('claude-sonnet-5-5', { system: 'S', messages: withRaw(['t1', 't2']).slice(0, 2), tools: [] }, new Set(['replay']));
    expect(JSON.stringify(raw)).toBe(before);
    // Without replay, or from another provider, the turn is rebuilt from its text and calls.
    expect(toAnthropicMessages(withRaw(['t1']))[1].content.map((b: any) => b.type)).toEqual(['text', 'tool_use']);
    expect(toAnthropicMessages(withRaw(['t1'], 'saved-x'), 'claude-sonnet-5-5')[1].content.map((b: any) => b.type)).toEqual(['text', 'tool_use']);
    // Another model (a switch in Settings, or the fallback wrote them) gets the turn rebuilt, never the reasoning.
    expect(toAnthropicMessages(withRaw(['t1']), 'claude-opus-5-5')[1].content.map((b: any) => b.type)).toEqual(['text', 'tool_use']);
  });

  it('rebuilds a turn whose kept blocks would be reasoning alone', () => {
    const msgs: ChatMsg[] = [
      { role: 'user', text: 'hi' },
      { role: 'assistant', text: '', toolCalls: [], extra: { anthropic_content: [raw[0], raw[2], { type: 'mystery', text: 'x' }], anthropic_model: 'm' }, extraFrom: 'anthropic' },
      { role: 'user', text: 'again' }
    ];
    expect(toAnthropicMessages(msgs, 'm').map((m) => m.role)).toEqual(['user']);
  });

  it('shows the notes between tool calls, keeps the blocks, and reads refusals and cut-offs', () => {
    const r = parseAnthropicReply({
      content: [{ type: 'thinking', thinking: 'Checking the layers first.', signature: 's' }, { type: 'thinking', thinking: '', signature: 't' }, { type: 'text', text: 'Done.' }],
      stop_reason: 'end_turn',
      model: 'claude-sonnet-5-5'
    });
    expect(r.text).toBe('Checking the layers first.\n\nDone.');
    expect(r.extraFrom).toBe('anthropic');
    expect((r.extra as any).anthropic_content).toHaveLength(3);
    expect((r.extra as any).anthropic_model).toBe('claude-sonnet-5-5');
    const refused = parseAnthropicReply({ content: [{ type: 'text', text: 'partial' }], stop_reason: 'refusal' });
    expect(refused).toEqual({ text: '', toolCalls: [], stopReason: 'refusal' });
    expect(parseAnthropicReply({ content: [{ type: 'text', text: 'long' }], stop_reason: 'max_tokens' }).stopReason).toBe('length');
  });

  it('names the model that answered when the fallback took over', () => {
    expect(fallbackModel({ model: 'claude-sonnet-5', usage: { iterations: [{ type: 'message' }, { type: 'fallback_message' }] } })).toBe('claude-sonnet-5');
    expect(fallbackModel({ model: 'claude-sonnet-5', stop_reason: 'refusal', usage: { iterations: [{ type: 'fallback_message' }] } })).toBeUndefined();
    expect(fallbackModel({ model: 'claude-sonnet-5-5', usage: { iterations: [{ type: 'message' }] } })).toBeUndefined();
    expect(fallbackModel({})).toBeUndefined();
  });

  it('drops a part the model refuses, sends again, and remembers it', async () => {
    resetRefusedFeatures();
    const bodies: any[] = [];
    let fail = true;
    const io: AnthropicIO = {
      async chat(_id, body) {
        bodies.push(body);
        if (fail) {
          fail = false;
          throw new Error('Anthropic answered with status 400. thinking.display: Extra inputs are not permitted');
        }
        return { content: [{ type: 'text', text: 'hi' }] };
      }
    };
    const req = { system: 'S', messages: [{ role: 'user', text: 'hi' }] as ChatMsg[], tools: [], signal: new AbortController().signal, onText: () => {} };
    const p = anthropicProvider(io, 'claude-sonnet-5-5');
    expect((await p.complete(req)).text).toBe('hi');
    expect(bodies[0].thinking.display).toBe('updates');
    expect(bodies[1].thinking).toEqual({ type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } });
    expect(bodies[1].betas).not.toContain('thinking-display-updates-2026-08-18');
    await p.complete(req);
    expect(bodies).toHaveLength(3);
    expect(bodies[2].thinking).not.toHaveProperty('display');
    resetRefusedFeatures();
  });

  it('passes on any other error, and a replay refusal only when reasoning was sent back', async () => {
    const all = featuresFor('claude-sonnet-5-5');
    expect(refusedFeature(new Error('Anthropic answered with status 500. thinking broke'), all, true)).toBeUndefined();
    expect(refusedFeature(new Error('Anthropic answered with status 400. messages: too long'), all, true)).toBeUndefined();
    expect(refusedFeature(new Error('Anthropic answered with status 400. invalid signature in thinking block'), all, true)).toBe('replay');
    expect(refusedFeature(new Error('Anthropic answered with status 400. invalid signature in thinking block'), all, false)).toBe('thinking');
    expect(refusedFeature(new Error('Anthropic answered with status 400. fallbacks: not supported'), all, false)).toBe('fallbacks');
    const io: AnthropicIO = {
      async chat() {
        throw new Error('Anthropic answered with status 400. messages: too long');
      }
    };
    const req = { system: 'S', messages: [{ role: 'user', text: 'hi' }] as ChatMsg[], tools: [], signal: new AbortController().signal, onText: () => {} };
    await expect(anthropicProvider(io, 'claude-sonnet-5-5').complete(req)).rejects.toThrow('too long');
  });

  it('tags kept blocks with the model as the request named it, or the fallback model that answered', async () => {
    resetRefusedFeatures();
    let answer: unknown = { model: 'claude-sonnet-5-5-20261001', content: [{ type: 'text', text: 'ok' }] };
    const io: AnthropicIO = { chat: async () => answer };
    const req = { system: 'S', messages: [{ role: 'user', text: 'hi' }] as ChatMsg[], tools: [], signal: new AbortController().signal, onText: () => {} };
    expect((await anthropicProvider(io, 'claude-sonnet-5-5').complete(req)).extra).toMatchObject({ anthropic_model: 'claude-sonnet-5-5' });
    answer = { model: 'claude-sonnet-5', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 1, iterations: [{ type: 'fallback_message' }] } };
    expect((await anthropicProvider(io, 'claude-sonnet-5-5').complete(req)).extra).toMatchObject({ anthropic_model: 'claude-sonnet-5' });
  });

  it('says once when the fallback model answered', async () => {
    resetRefusedFeatures();
    const io: AnthropicIO = {
      async chat() {
        return { model: 'claude-sonnet-5', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 1, iterations: [{ type: 'fallback_message' }] } };
      }
    };
    const req = { system: 'S', messages: [{ role: 'user', text: 'hi' }] as ChatMsg[], tools: [], signal: new AbortController().signal, onText: () => {} };
    const p = anthropicProvider(io, 'claude-sonnet-5-5');
    expect((await p.complete(req)).notice).toBe(
      "claude-sonnet-5-5 declined this request, so claude-sonnet-5 answered it (Anthropic's fallback for requests its safety checks decline)."
    );
    expect((await p.complete(req)).notice).toBeUndefined();
  });
});

describe('settings', () => {
  it('keeps defaults for junk and clamps values', () => {
    expect(parseSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings('not json')).toEqual(DEFAULT_SETTINGS);
    const s = parseSettings(JSON.stringify({ provider: 'evil', numCtx: 5, allowRemote: 'yes', ollamaModel: 'qwen3:4b', anthropicModel: '  ' }));
    expect(s.provider).toBe('ollama');
    expect(s.numCtx).toBe(16384);
    expect(s.allowRemote).toBe(false);
    expect(s.ollamaModel).toBe('qwen3:4b');
    expect(s.anthropicModel).toBe(DEFAULT_SETTINGS.anthropicModel);
  });
});
