// What the chat really sends for a mindset plan, for a model the app plans for (Inkling) and one that calls the planner itself.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn().mockResolvedValue(null),
  Channel: class {}
}));

import { chat } from '../src/lib/chat/chat.svelte';
import { LastPlan, MINDSET_TOOL, callPlanner, planWithMindset } from '../src/lib/chat/preplan';
import { aiSettings } from '../src/lib/chat/settings.svelte';
import { accountModels } from '../src/lib/account-models.svelte';
import { MENU } from './account-list';
import type { WorkMode } from '../src/lib/chat/tools';
import { edition } from '../src/lib/edition.svelte';
import { engine } from '../src/lib/engine.svelte';

type Args = Record<string, unknown>;
const said = (text: string, isError = false) => ({ content: [{ type: 'text', text }], isError });
const PICK = { suggestions: [{ mindset: 'landscape_purist', name: 'The Landscape Purist' }] };
const inChat = chat as unknown as {
  runTool(call: { id: string; name: string; args: Args }, signal: AbortSignal, runMode: WorkMode): Promise<unknown>;
};

const TOOLS = ['plan_edit', 'layer', 'make_graphic', 'make_video', 'make_sound'];
let sent: Args[];

beforeEach(() => {
  sent = [];
  engine.status = 'ready';
  engine.tools = TOOLS.map((name) => ({
    name,
    family: 'x',
    description: name,
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: name === 'plan_edit' }
  }));
  engine.toolNames = [...TOOLS];
  edition.license = { activated: true, entitled: true, reason: 'ok' } as never;
  aiSettings.provider = 'editmamei';
  accountModels.menu = MENU;
  vi.spyOn(engine, 'proxyCall').mockImplementation(async (params) => {
    const args = (params as { arguments: Args }).arguments;
    sent.push(args);
    return (args.op === 'find' ? { ...said('found'), structuredContent: PICK } : said('PLAN')) as never;
  });
});
afterEach(() => vi.restoreAllMocks());

async function plan(model: 'inkling' | 'haiku', runMode: WorkMode, now: WorkMode, args: Args = {}): Promise<Args> {
  sent = [];
  aiSettings.editmameiModel = model as never;
  chat.workMode = now;
  const call =
    model === 'inkling'
      ? { id: '1', name: MINDSET_TOOL, args: { request: 'make it better' } }
      : { id: '1', name: 'plan_edit', args: { op: 'plan', mindset: 'landscape_purist', ...args } };
  await inChat.runTool(call, new AbortController().signal, runMode);
  return sent.at(-1)!;
}

describe('a mindset plan in the chat', () => {
  it.each(['inkling', 'haiku'] as const)('carries on without a check-in only when the turn and the person are in Edit (%s)', async (model) => {
    expect(await plan(model, 'edit', 'edit')).toMatchObject({ op: 'plan', go_ahead: true });
    expect(await plan(model, 'edit', 'plan')).not.toHaveProperty('go_ahead');
    expect(await plan(model, 'plan', 'edit')).not.toHaveProperty('go_ahead');
    expect(await plan(model, 'plan', 'plan')).not.toHaveProperty('go_ahead');
  });

  it('leaves what the model said in Edit, and takes its go-ahead back in Plan', async () => {
    expect(await plan('haiku', 'edit', 'edit', { go_ahead: false })).toMatchObject({ go_ahead: false });
    expect(await plan('haiku', 'edit', 'edit', { go_ahead: null })).toMatchObject({ go_ahead: true });
    expect(await plan('haiku', 'plan', 'plan', { go_ahead: true })).not.toHaveProperty('go_ahead');
  });
});

it('a new chat starts without the plan of the one before', async () => {
  const ops = async (args: Args) => {
    sent = [];
    await inChat.runTool({ id: '1', name: MINDSET_TOOL, args: { request: 'make it better', ...args } }, new AbortController().signal, 'edit');
    return sent.map((a) => a.op);
  };
  aiSettings.editmameiModel = 'inkling' as never;
  chat.workMode = 'edit';
  chat.clear();
  const subject = [1, 2, 3, 4];
  expect(await ops({})).toEqual(['find', 'plan']);
  expect(await ops({ subject })).toEqual(['plan']);
  chat.clear();
  expect(await ops({ subject })).toEqual(['find', 'plan']);
});

describe('callPlanner', () => {
  const planner = (refuses = false) => {
    const calls: Args[] = [];
    const call = async (_name: string, args: Args) => {
      calls.push(args);
      return refuses && 'go_ahead' in args ? said('`go_ahead` is not a parameter of this tool.', true) : said('PLAN');
    };
    return { calls, call };
  };

  it('adds nothing to a call that makes no plan', async () => {
    for (const args of [{ op: 'review' }, { op: 'find', request: 'x' }, { op: 'plan' }, {}]) {
      const p = planner();
      await callPlanner('plan_edit', args, p.call, true);
      expect(p.calls).toEqual([args]);
    }
  });

  it('asks a planner that does not know the field again without it, once', async () => {
    const p = planner(true);
    const raw = await callPlanner('plan_edit', { mindset: 'landscape_purist' }, p.call, true);
    expect(raw.isError).toBe(false);
    expect(p.calls).toEqual([{ mindset: 'landscape_purist', go_ahead: true }, { mindset: 'landscape_purist' }]);
  });
});

it('gives the whole plan again when a subject is marked after the person let the chat edit', async () => {
  const call = async (_name: string, args: Args) =>
    args.op === 'find' ? { ...said('found'), structuredContent: PICK } : { ...said('PLAN'), structuredContent: { document: 'ps:1' } };
  const mark = { request: 'make it better', subject: [1, 2, 3, 4] };
  const last = new LastPlan();
  await planWithMindset({ request: 'make it better' }, 'plan_edit', call, last);
  expect((await planWithMindset(mark, 'plan_edit', call, last, true)).text).toContain('PLAN');
  expect((await planWithMindset(mark, 'plan_edit', call, last, true)).text).toContain('still holds');
});
