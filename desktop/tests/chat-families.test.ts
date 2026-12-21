import { describe, expect, it } from 'vitest';
import { TOOL_GROUPS } from '../../src/core/tool-groups';
import { anthropicBody, featuresFor, refusedFeature, resetRefusedFeatures, takesInlineTools } from '../src/lib/chat/anthropic';
import { cardLabel } from '../src/lib/chat/describe';
import { buildCatalog, catalogText, CORE_GIMP, CORE_PS, LOAD_TOOLS, loadedTools, toolsNow } from '../src/lib/chat/families';
import { runTurn, type TurnDeps } from '../src/lib/chat/loop';
import { chatTools } from '../src/lib/chat/tools';
import type { ChatMsg, Provider, ProviderReply, ProviderRequest, ToolSpec } from '../src/lib/chat/types';

const spec = (name: string): ToolSpec => ({ name, description: `${name} does it`, inputSchema: { type: 'object', properties: {} } });
/** Every tool the engine groups, as the chat would see them for one editor. */
const engineTools = (gimp: boolean) =>
  chatTools(
    Object.keys(TOOL_GROUPS).map((name) => ({ ...spec(name) })),
    { photoshopFound: !gimp }
  ).map((t) => spec(t.name));

describe('the family catalog', () => {
  it.each([false, true])('puts every tool in core or exactly one family (GIMP: %s), and load_tools in core', (gimp) => {
    const specs = engineTools(gimp);
    const catalog = buildCatalog(specs, { gimp });
    const placed = new Map<string, number>();
    for (const n of catalog.core) placed.set(n, (placed.get(n) ?? 0) + 1);
    for (const f of catalog.families) for (const n of f.tools) placed.set(n, (placed.get(n) ?? 0) + 1);
    for (const s of specs) expect(placed.get(s.name), s.name).toBe(1);
    expect(catalog.core.has(LOAD_TOOLS)).toBe(true);
    // Each tool once in the request's list, load_tools among them.
    expect(new Set(catalog.specs.map((s) => s.name)).size).toBe(catalog.specs.length);
    expect(catalog.specs.length).toBe(specs.length + 1);
    for (const f of catalog.families) expect(f.purpose.length).toBeGreaterThan(10);
    for (const n of gimp ? CORE_GIMP : CORE_PS) expect(catalog.core.has(n), n).toBe(true);
  });

  it('files each tool where a request would look for it', () => {
    const catalog = buildCatalog(engineTools(false), { gimp: false });
    expect(catalog.familyOf.get('ps_replace_sky')?.id).toBe('select');
    expect(catalog.familyOf.get('ps_filter')?.id).toBe('filter');
    expect(catalog.familyOf.get('ps_apply_camera_raw')?.id).toBe('camera_raw');
    expect(catalog.familyOf.get('make_video')?.id).toBe('design');
    expect(catalog.familyOf.get('ps_open_document')?.id).toBe('document');
  });

  it('the catalog text names every family and every tool, and how loading works', () => {
    const catalog = buildCatalog(engineTools(false), { gimp: false });
    const text = catalogText(catalog);
    for (const f of catalog.families) {
      expect(text).toContain(`- ${f.id}: `);
      for (const n of f.tools) expect(text).toContain(n);
    }
    expect(text).toContain(LOAD_TOOLS);
    expect(text).toMatch(/never tell the user you cannot/);
  });

  it('the app planner is always loaded when it is offered', () => {
    const catalog = buildCatalog([spec('ps_ping'), spec('plan_with_mindset'), spec('ps_filter')], { gimp: false, extraCore: ['plan_with_mindset'] });
    expect(toolsNow(catalog, new Set()).map((s) => s.name)).toEqual(['ps_ping', 'plan_with_mindset', LOAD_TOOLS]);
  });

  it('load_tools offers only the families this chat has', () => {
    const catalog = buildCatalog([spec('ps_ping'), spec('ps_filter'), spec('ps_replace_sky')], { gimp: false });
    const load = catalog.specs.find((s) => s.name === LOAD_TOOLS)!;
    const items = (load.inputSchema as { properties: { families: { items: { enum: string[] } } } }).properties.families.items;
    expect(items.enum).toEqual(['filter', 'select']);
  });

  it('a tool card says what a load does in plain words', () => {
    expect(cardLabel(LOAD_TOOLS, { families: ['adjust', 'select'] })).toBe('Get the Adjustments and Selection tools ready');
    expect(cardLabel(LOAD_TOOLS, {})).toBe('Get more tools ready');
  });
});

/** A provider that answers from a script and records what each request offered. */
function scripted(replies: ProviderReply[], seen: ProviderRequest[]): Provider {
  let i = 0;
  return {
    id: 'openai-compatible',
    sendsImages: false,
    async complete(req) {
      seen.push({ ...req, tools: [...req.tools], messages: [...req.messages] });
      return replies[Math.min(i++, replies.length - 1)];
    }
  };
}

describe('runTurn with families', () => {
  const catalog = buildCatalog(['ps_ping', 'ps_document', 'ps_get_preview', 'ps_add_adjustment_layer', 'ps_replace_sky', 'ps_select_sky'].map(spec), { gimp: false });
  const go = (replies: ProviderReply[], extra: Partial<TurnDeps> = {}, history: ChatMsg[] = [{ role: 'user', text: 'Replace the sky.' }]) => {
    const seen: ProviderRequest[] = [];
    const ran: string[] = [];
    const asked: string[] = [];
    const done = runTurn(
      history,
      {
        provider: scripted(replies, seen),
        system: 's',
        tools: [],
        catalog,
        runTool: async (c) => {
          ran.push(c.name);
          return { text: 'ok', images: [], isError: false };
        },
        needsApproval: (c) => {
          asked.push(c.name);
          return null;
        },
        ...extra
      },
      new AbortController().signal
    );
    return { done, seen, ran, asked, history };
  };
  const names = (r: ProviderRequest) => r.tools.map((t) => t.name);

  it('starts with the core, loads a family on load_tools, and offers it from the next request on', async () => {
    const t = go([
      { text: '', toolCalls: [{ id: 'a', name: LOAD_TOOLS, args: { families: ['select'] } }] },
      { text: '', toolCalls: [{ id: 'b', name: 'ps_replace_sky', args: {} }] },
      { text: 'Done.', toolCalls: [] }
    ]);
    expect(await t.done).toBe('done');
    expect(names(t.seen[0])).toEqual(['ps_ping', 'ps_document', 'ps_get_preview', LOAD_TOOLS]);
    expect(names(t.seen[1])).toEqual(['ps_ping', 'ps_document', 'ps_get_preview', LOAD_TOOLS, 'ps_replace_sky', 'ps_select_sky']);
    // load_tools runs in the app: never sent to the engine, never asked about.
    expect(t.ran).toEqual(['ps_replace_sky']);
    expect(t.asked).toEqual(['ps_replace_sky']);
    const card = t.history.find((m) => m.role === 'tool' && m.name === LOAD_TOOLS) as Extract<ChatMsg, { role: 'tool' }>;
    expect(card).toMatchObject({ isError: false, loaded: ['ps_replace_sky', 'ps_select_sky'] });
    expect(card.text).toContain('ps_replace_sky');
    // Every request carries the whole set in one fixed order, for providers that declare tools up front.
    expect(t.seen[0].toolSet?.all.map((s) => s.name)).toEqual(t.seen[1].toolSet?.all.map((s) => s.name));
    expect([...(t.seen[0].toolSet?.deferred ?? [])]).toEqual(['ps_add_adjustment_layer', 'ps_replace_sky', 'ps_select_sky']);
  });

  it('a call to a tool whose family is not loaded loads it, is not run, and goes through when called again', async () => {
    const t = go([
      { text: '', toolCalls: [{ id: 'a', name: 'ps_replace_sky', args: { sky: 'x' } }] },
      { text: '', toolCalls: [{ id: 'b', name: 'ps_replace_sky', args: {} }] },
      { text: 'Done.', toolCalls: [] }
    ]);
    expect(await t.done).toBe('done');
    expect(t.ran).toEqual(['ps_replace_sky']);
    const first = t.history[2] as Extract<ChatMsg, { role: 'tool' }>;
    expect(first).toMatchObject({ name: 'ps_replace_sky', isError: true, loaded: ['ps_replace_sky', 'ps_select_sky'] });
    expect(first.text).toMatch(/was not run.*Selection.*call ps_replace_sky again/);
    expect(names(t.seen[1])).toContain('ps_replace_sky');
  });

  it('a call in the same reply as its family\'s load is not run, and says why', async () => {
    const t = go([
      {
        text: '',
        toolCalls: [
          { id: 'a', name: LOAD_TOOLS, args: { families: ['select'] } },
          { id: 'b', name: 'ps_select_sky', args: {} }
        ]
      },
      { text: 'Done.', toolCalls: [] }
    ]);
    await t.done;
    expect(t.ran).toEqual([]);
    const second = t.history[3] as Extract<ChatMsg, { role: 'tool' }>;
    expect(second.text).toMatch(/loaded in this same reply/);
    // Nothing new loaded, but marked as held while loading, so the screen leaves it out (steps.ts).
    expect(second.loaded).toEqual([]);
  });

  it('an unknown tool is refused with the list of families, and a bad family name with the list of families', async () => {
    const t = go([
      { text: '', toolCalls: [{ id: 'a', name: 'ps_magic', args: {} }, { id: 'b', name: LOAD_TOOLS, args: { families: ['magic'] } }] },
      { text: 'Sorry.', toolCalls: [] }
    ]);
    await t.done;
    const [unknown, badLoad] = t.history.filter((m): m is Extract<ChatMsg, { role: 'tool' }> => m.role === 'tool');
    expect(unknown.text).toMatch(/Unknown tool "ps_magic".*adjust, select/);
    expect(badLoad).toMatchObject({ isError: true });
    expect(badLoad.text).toMatch(/No family is called "magic".*adjust, select/);
    expect(badLoad.loaded).toBeUndefined();
  });

  it('a family loaded earlier in the conversation (or a saved chat) is offered from the start', async () => {
    const history: ChatMsg[] = [
      { role: 'user', text: 'a' },
      { role: 'assistant', text: '', toolCalls: [{ id: 'a', name: LOAD_TOOLS, args: { families: ['adjust'] } }] },
      { role: 'tool', callId: 'a', name: LOAD_TOOLS, args: {}, text: 'Loaded', images: [], isError: false, loaded: ['ps_add_adjustment_layer', 'ps_gone_tool'] },
      { role: 'assistant', text: 'ok', toolCalls: [] },
      { role: 'user', text: 'brighter' }
    ];
    expect([...loadedTools(history, catalog)]).toEqual(['ps_add_adjustment_layer']);
    const t = go([{ text: 'Done.', toolCalls: [] }], {}, history);
    await t.done;
    expect(names(t.seen[0])).toContain('ps_add_adjustment_layer');
    expect(names(t.seen[0])).not.toContain('ps_replace_sky');
  });
});

describe('Anthropic requests with families', () => {
  const catalog = buildCatalog(['ps_ping', 'ps_add_adjustment_layer', 'ps_replace_sky', 'ps_select_sky'].map(spec), { gimp: false });
  const toolSet = { all: catalog.specs, deferred: new Set(catalog.specs.map((s) => s.name).filter((n) => !catalog.core.has(n))) };
  const start: ChatMsg[] = [
    { role: 'user', text: 'Replace the sky.' },
    { role: 'assistant', text: '', toolCalls: [{ id: 'a', name: LOAD_TOOLS, args: { families: ['select'] } }] },
    { role: 'tool', callId: 'a', name: LOAD_TOOLS, args: {}, text: 'Loaded', images: [], isError: false, loaded: ['ps_replace_sky', 'ps_select_sky'] }
  ];
  const later: ChatMsg[] = [
    ...start,
    { role: 'assistant', text: '', toolCalls: [{ id: 'b', name: 'ps_replace_sky', args: {} }] },
    { role: 'tool', callId: 'b', name: 'ps_replace_sky', args: {}, text: 'ok', images: [], isError: false }
  ];
  const body = (messages: ChatMsg[], features = featuresFor('claude-sonnet-5-5')) =>
    anthropicBody('claude-sonnet-5-5', { system: 's', messages, tools: toolsNow(catalog, loadedTools(messages, catalog)), toolSet }, features);

  it('declares every tool up front, defers the unloaded ones, and surfaces a load with a tool addition', () => {
    const b = body(start);
    expect(b.tools?.map((t) => [t.name, 'defer_loading' in t])).toEqual([
      ['ps_ping', false],
      [LOAD_TOOLS, false],
      ['ps_add_adjustment_layer', true],
      ['ps_replace_sky', true],
      ['ps_select_sky', true]
    ]);
    expect(b.tools?.some((t) => 'cache_control' in t)).toBe(false);
    expect(b.betas).toContain('inline-tools-2026-09-15');
    expect(b.messages.at(-1)).toEqual({
      role: 'system',
      content: [
        { type: 'tool_addition', tool: { type: 'tool_reference', name: 'ps_replace_sky' } },
        { type: 'tool_addition', tool: { type: 'tool_reference', name: 'ps_select_sky' } }
      ]
    });
    // The cache mark sits on the newest user or assistant message, not on the addition.
    const lastUser = b.messages.at(-2)!.content;
    expect(lastUser.at(-1)).toHaveProperty('cache_control');
  });

  it('keeps the start of the request the same as the chat goes on', () => {
    const a = body(start);
    const b = body(later);
    expect(JSON.stringify(b.tools)).toBe(JSON.stringify(a.tools));
    // The addition stays where it was, between the load's result and the next reply.
    expect(b.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'system', 'assistant', 'user']);
    const strip = (x: unknown) => JSON.stringify(x, (k, v) => (k === 'cache_control' ? undefined : v));
    expect(strip(b.messages.slice(0, 4))).toBe(strip(a.messages.slice(0, 4)));
  });

  it('a model without tool changes in the conversation gets the loaded tools as a plain, growing list', () => {
    const features = featuresFor('claude-sonnet-5');
    expect(features.has('inline')).toBe(false);
    const b = anthropicBody('claude-sonnet-5', { system: 's', messages: start, tools: toolsNow(catalog, loadedTools(start, catalog)), toolSet }, features);
    expect(b.tools?.map((t) => t.name)).toEqual(['ps_ping', LOAD_TOOLS, 'ps_replace_sky', 'ps_select_sky']);
    expect(b.messages.some((m) => m.role === 'system')).toBe(false);
    expect(b.betas ?? []).not.toContain('inline-tools-2026-09-15');
  });

  it('sends no inline-tools beta when nothing is deferred', () => {
    const b = anthropicBody('claude-sonnet-5-5', { system: 's', messages: [{ role: 'user', text: 'hi' }], tools: [spec('ps_ping')] }, featuresFor('claude-sonnet-5-5'));
    expect(b.betas ?? []).not.toContain('inline-tools-2026-09-15');
  });

  it('knows which models take tool changes in the conversation, and drops them when a model refuses', () => {
    for (const m of ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-opus-5', 'claude-haiku-5-5', 'claude-opus-4-8', 'claude-fable-5-2', 'claude-mythos-5-1', 'claude-sonnet-6']) {
      expect(takesInlineTools(m), m).toBe(true);
    }
    for (const m of ['claude-sonnet-5', 'claude-sonnet-5-20260101', 'claude-opus-4-7', 'claude-sonnet-4-6', 'claude-haiku-4-5']) expect(takesInlineTools(m), m).toBe(false);
    resetRefusedFeatures();
    const f = featuresFor('claude-sonnet-5-5');
    expect(refusedFeature(new Error('Anthropic answered with status 400. tools.2.defer_loading: Extra inputs are not permitted'), f, false)).toBe('inline');
    expect(refusedFeature(new Error('Anthropic answered with status 400. messages.3.content.0: unknown type tool_addition'), f, false)).toBe('inline');
    expect(refusedFeature(new Error("Anthropic answered with status 400. messages.4.role: Input should be 'user' or 'assistant', not 'system'"), f, false)).toBe('inline');
  });
});
