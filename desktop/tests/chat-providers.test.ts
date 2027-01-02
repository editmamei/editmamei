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
import { IMAGES, OLDER_IMAGE_NOTE, OLDER_PHOTO_NOTE } from '../src/lib/chat/images';
import { parseSettings, DEFAULT_SETTINGS } from '../src/lib/chat/settings.svelte';
import { runTurn } from '../src/lib/chat/loop';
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

describe('a long chat with Claude', () => {
  /** The most a request to Claude on Editmamei AI may be with its text, that text, and the images it may carry. */
  const SERVICE = { bytes: 16_777_216, text: 600_000, images: 100 };
  const { FULL, MOST, LEFT } = IMAGES;
  const img = (n: number, size: number) => ({ data: `N${n}N`.padEnd(size, 'A'), mimeType: 'image/jpeg' });
  const photos = (n: number, count: number, size: number): ChatMsg => ({ role: 'user', text: 'Look', images: Array.from({ length: count }, (_, i) => img(n + i, size)) });
  const calls = (n: number, count = 1): ChatMsg => ({ role: 'assistant', text: '', toolCalls: Array.from({ length: count }, (_, i) => ({ id: `c${n + i}`, name: 'preview', args: {} })) });
  const result = (n: number, images: { data: string; mimeType: string }[]): ChatMsg => ({ role: 'tool', callId: `c${n}`, name: 'preview', args: {}, text: `preview ${n}`, images, isError: false });
  const step = (n: number, size: number): ChatMsg[] => [calls(n), result(n, [img(n, size)])];
  const steps = (count: number, size: number, from = 1): ChatMsg[] => Array.from({ length: count }, (_, i) => step(from + i, size)).flat();
  const say = (text: string): ChatMsg => ({ role: 'user', text });
  const body = (messages: ChatMsg[]) => JSON.stringify(anthropicBody('claude-haiku-5-5', { system: 'S', messages, tools: [] }));
  /** The images that go along, by their numbers. */
  const sent = (messages: ChatMsg[]) => (body(messages).match(/"N\d+N/g) ?? []).map((s) => Number(s.slice(2, -1)));
  const notes = (messages: ChatMsg[], note: string) => body(messages).split(JSON.stringify(note)).length - 1;
  const upTo = (n: number, from = 0) => Array.from({ length: n - from + 1 }, (_, i) => from + i);

  it('sends every picture of a chat that is not long, with no note', () => {
    const chat = [photos(0, 1, 400_000), ...steps(20, 400_000)];
    expect(sent(chat)).toEqual(upTo(20));
    expect(notes(chat, OLDER_IMAGE_NOTE) + notes(chat, OLDER_PHOTO_NOTE)).toBe(0);
  });

  it.each([
    ['large', 60, 412_000],
    ['small', 250, 2_000]
  ])('never outgrows the service with %s previews, and always sends the photo and the newest', (_, previews, size) => {
    const all = [photos(0, 1, size), ...steps(previews, size)];
    let cuts = 0;
    let first = 1;
    for (let n = 1; n <= previews; n++) {
      const chat = all.slice(0, 1 + 2 * n);
      const [photo, ...rest] = sent(chat);
      expect(body(chat).length).toBeLessThan(SERVICE.bytes - SERVICE.text);
      expect(rest.length + 1).toBeLessThanOrEqual(SERVICE.images);
      expect(photo).toBe(0);
      expect(rest).toEqual(upTo(n, rest[0]));
      expect(notes(chat, OLDER_IMAGE_NOTE)).toBe(n - rest.length);
      if (rest[0] !== first) cuts++;
      first = rest[0]!;
    }
    expect(cuts).toBeGreaterThan(0);
    // Many go at once, so the cache is lost seldom.
    expect(cuts).toBeLessThan(previews / 10);
  });

  it('begins each request like the one before it until the next cut', () => {
    const all = [photos(0, 1, 412_000), ...steps(40, 412_000)];
    // Without the mark on the newest message, which moves.
    const start = (n: number) => JSON.stringify(toAnthropicMessages(all.slice(0, 1 + 2 * n))).slice(0, -1);
    const alike = Array.from({ length: 39 }, (_, i) => start(i + 2).startsWith(start(i + 1)));
    expect(alike.filter((a) => !a)).toHaveLength(1);
  });

  it('cuts just past each limit, and down to the other one', () => {
    const left = (messages: ChatMsg[]) => sent(messages).length;
    expect(left(steps(MOST.count, 10))).toBe(MOST.count);
    expect(left(steps(MOST.count + 1, 10))).toBe(LEFT.count);
    const tenth = MOST.size / 10;
    expect(left(steps(10, tenth))).toBe(10);
    expect(left([...steps(9, tenth), ...step(10, tenth + 1)])).toBe(4);
    expect(LEFT.size / tenth).toBe(5);
    // Photos alone stay until a request is full.
    const attached = (count: number) => [photos(0, count, 10), calls(1), photos(500, 1, 10)];
    expect(left(attached(FULL.count - 1))).toBe(FULL.count);
    expect(sent(attached(FULL.count))).toEqual([500]);
    const quarter = FULL.size / 4;
    expect(sent([photos(1, 1, quarter), calls(1), photos(2, 3, quarter)])).toEqual([1, 2, 3, 4]);
    expect(sent([photos(1, 1, quarter + 1), calls(1), photos(2, 3, quarter)])).toEqual([2, 3, 4]);
  });

  it('leaves room for the text, whatever a request is full of', () => {
    expect(FULL.size + SERVICE.text).toBeLessThan(SERVICE.bytes);
    expect(FULL.count).toBeLessThanOrEqual(SERVICE.images);
  });

  it('keeps the photos the person attached while the model works on them, and lets previews go instead', () => {
    const many = photos(100, 8, 1_600_000);
    const all = upTo(107, 100);
    expect(sent([many, calls(1), result(1, [])])).toEqual(all);
    const later = [many, ...steps(6, 400_000)];
    expect(sent(later)).toEqual([...all, 6]);
    expect(notes(later, OLDER_IMAGE_NOTE)).toBe(5);
    // Fewer of them leave room for some previews too.
    expect(sent([photos(100, 4, 1_600_000), ...steps(10, 400_000)])).toEqual([...upTo(103, 100), ...upTo(10, 1)]);
  });

  it('lets a picture of a panel go like a preview', () => {
    const panel = { ...photos(50, 1, 10), fromPanel: true } as ChatMsg;
    const chat = [photos(0, 1, 10), panel, ...steps(MOST.count, 10)];
    // The 89th preview is one too many. The panel's picture and 45 previews go, which leaves 45 with the photo.
    expect(sent(chat)).toEqual([0, ...upTo(90, 46)]);
    expect(notes(chat, OLDER_PHOTO_NOTE)).toBe(0);
    expect(notes(chat, OLDER_IMAGE_NOTE)).toBe(1 + 45);
  });

  it('goes on after a message that was too large for any request', () => {
    const huge = photos(100, 4, 4_300_000);
    expect(sent([huge])).toHaveLength(4);
    const next = [huge, say('Never mind them')];
    expect(sent(next)).toEqual([]);
    expect(notes(next, OLDER_PHOTO_NOTE)).toBe(1);
  });

  it('lets the model see all it has just asked for before anything of that goes', () => {
    const old = steps(40, 10);
    const wide = [...old, calls(200, 20), ...Array.from({ length: 20 }, (_, i) => result(200 + i, upTo(3).map((k) => img(1000 + 4 * i + k, 10))))];
    // 120 in all: the old ones go, and the 80 new ones stay.
    expect(sent(wide)).toEqual(upTo(1079, 1000));
    // More than any request takes, in one step: the last ones stay.
    const wider = [calls(200, 26), ...Array.from({ length: 26 }, (_, i) => result(200 + i, upTo(3).map((k) => img(1000 + 4 * i + k, 10))))];
    expect(sent(wider).length).toBeLessThanOrEqual(SERVICE.images);
    expect(sent(wider).at(-1)).toBe(1103);
  });

  it('sends the reasoning back as it was after a cut, and says what to do about it', () => {
    const model = 'claude-sonnet-5-5';
    const chat = steps(40, 412_000).map((m) =>
      m.role === 'assistant'
        ? { ...m, extraFrom: 'anthropic', extra: { anthropic_model: model, anthropic_content: [{ type: 'thinking', thinking: 'hm', signature: `s${m.toolCalls[0]!.id}` }, { type: 'tool_use', id: m.toolCalls[0]!.id, name: 'preview', input: {} }] } }
        : m
    ) as ChatMsg[];
    const out = anthropicBody(model, { system: 'S', messages: chat, tools: [] }, featuresFor(model));
    const json = JSON.stringify(out);
    expect(json).toContain(JSON.stringify(OLDER_IMAGE_NOTE));
    expect(json.match(/"signature":"sc\d+"/g)).toHaveLength(40);
    expect((out as { thinking?: unknown }).thinking).toMatchObject({ block_binding: { prefix_mismatch_behavior: 'drop_block' } });
  });

  it('passes over what is no image in a saved chat', () => {
    const odd = [{ role: 'user', text: 'hi', images: 'x' }, calls(1), result(1, [null, {}, { mimeType: 'image/jpeg' }, { data: 'N9N', mimeType: 'image/heic' }, img(1, 10)] as never)] as ChatMsg[];
    expect(sent(odd)).toEqual([1]);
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

  it('does not run a call that the length limit cut off, and runs the whole ones before it', async () => {
    const use = (id: string, input: object) => ({ type: 'tool_use', id, name: 'layer', input });
    const cut = { content: [use('a', { op: 'duplicate', layer: 'Sky' }), use('b', { op: 'delete' })], stop_reason: 'max_tokens' };
    const replies = [cut, { content: [{ type: 'text', text: 'Done.' }], stop_reason: 'end_turn' }];
    const ran: unknown[] = [];
    const history: ChatMsg[] = [{ role: 'user', text: 'x' }];
    await runTurn(
      history,
      {
        provider: { id: 'anthropic', sendsImages: false, complete: async () => parseAnthropicReply(replies.shift()) },
        system: 's',
        tools: [{ name: 'layer', description: 'd', inputSchema: { type: 'object' } }],
        runTool: async (c) => (ran.push(c.args), { text: 'ok', images: [], isError: false })
      },
      new AbortController().signal
    );
    expect(ran).toEqual([{ op: 'duplicate', layer: 'Sky' }]);
    expect(history[3]).toMatchObject({ role: 'tool', callId: 'b', isError: true, text: expect.stringContaining('cut off and was not run') });
    // A call that ends before the limit is whole, whatever comes after it.
    const after = parseAnthropicReply({ content: [use('a', {}), { type: 'text', text: 'And n' }], stop_reason: 'max_tokens' });
    expect(after.toolCalls[0]).not.toHaveProperty('invalid');
    expect(parseAnthropicReply({ content: [use('a', {})], stop_reason: 'tool_use' }).toolCalls[0]).not.toHaveProperty('invalid');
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
