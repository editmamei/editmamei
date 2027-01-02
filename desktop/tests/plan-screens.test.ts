// The plan as each screen shows it, and the tools the chat sends a model, for a person with no license, one whose license
// has run out, and one on Pro. The engine lists the mindset verbs in all three.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'svelte/server';

const invoke = vi.fn(async (_cmd: string, _args?: unknown): Promise<unknown> => null);
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (cmd: string, args?: unknown) => invoke(cmd, args)
}));

import Sidebar from '../src/lib/Sidebar.svelte';
import Account from '../src/screens/Account.svelte';
import Chat from '../src/screens/Chat.svelte';
import Health from '../src/screens/Health.svelte';
import License from '../src/screens/License.svelte';
import Mindsets from '../src/screens/Mindsets.svelte';
import { account } from '../src/lib/account.svelte';
import { chat } from '../src/lib/chat/chat.svelte';
import { aiSettings } from '../src/lib/chat/settings.svelte';
import { accountModels } from '../src/lib/account-models.svelte';
import { MENU } from './account-list';
import { connectLinkState as link } from '../src/lib/connect-state.svelte';
import { edition } from '../src/lib/edition.svelte';
import { engine } from '../src/lib/engine.svelte';
import { remote } from '../src/lib/remote-state.svelte';

const VERBS: [name: string, family: string][] = [
  ['status', 'help'],
  ['inspect', 'photos'],
  ['open_photo', 'photos'],
  ['preview', 'photos'],
  ['layer', 'editing'],
  ['warp_layer', 'editing'],
  ['plan_edit', 'mindsets'],
  ['my_mindset', 'mindsets'],
  ['edit_set', 'mindsets']
];
const MODULE: [string, string][] = [
  ['make_graphic', 'design'],
  ['make_video', 'design'],
  ['make_sound', 'design']
];
const PLANS = {
  none: { tools: VERBS, license: { activated: false, entitled: false, reason: 'no-license' } },
  // A license that has run out: the engine lists the module's tools to say why they are locked.
  lapsed: { tools: [...VERBS, ...MODULE], license: { activated: true, entitled: false, reason: 'expired' } },
  pro: { tools: [...VERBS, ...MODULE], license: { activated: true, entitled: true, reason: 'ok' } },
  // A license that works, and an engine without the module.
  missing: { tools: VERBS, license: { activated: true, entitled: true, reason: 'ok' } }
} as const;

function be(plan: keyof typeof PLANS): void {
  const { tools, license } = PLANS[plan];
  engine.status = 'ready';
  engine.tools = tools.map(([name, family]) => ({ name, family, description: name, inputSchema: { type: 'object', properties: {} } }));
  engine.toolNames = tools.map(([name]) => name);
  edition.license = license;
}
const html = (c: unknown, props = {}) => render(c as typeof License, { props: props as never }).body;
const sidebar = () => html(Sidebar, { current: 'chat', onselect: () => {} });

beforeEach(() => {
  invoke.mockReset().mockResolvedValue(null);
  account.clear();
  accountModels.menu = MENU;
  chat.clear();
  link.status = { linked: true, message: null } as never;
  aiSettings.provider = 'editmamei';
  aiSettings.editmameiModel = 'inkling';
});

describe('the screens', () => {
  it.each(['none', 'lapsed'] as const)('say Free, and lead to an upgrade (%s)', (plan) => {
    be(plan);
    expect(sidebar()).toContain('data-plan="free"');
    expect(sidebar()).toContain('Upgrade');
    const mindsets = html(Mindsets);
    expect(mindsets).not.toContain('data-testid="start-scratch"');
    expect(mindsets).toContain('part of Editmamei Pro');
    expect(html(License)).toContain('You are on the Free plan.');
    expect(html(License)).toContain('data-testid="upgrade-button"');
    expect(html(Chat)).toContain('data-pro="true"');
    expect(html(Health)).toContain('Locked (Free plan)');
  });

  it('say Pro on Pro', () => {
    be('pro');
    expect(sidebar()).toContain('data-plan="pro"');
    expect(html(Mindsets)).toContain('data-testid="start-scratch"');
    expect(html(License)).toContain('You are on Editmamei Pro.');
    expect(html(Chat)).toContain('data-pro="false"');
    expect(html(Chat)).not.toContain('data-pro="true"');
    expect(html(Health)).toContain('Unlocked');
  });
});

describe('Pro that did not load', () => {
  it('is not called Free in the sidebar or on the plan pages, which do not offer to buy it', () => {
    be('missing');
    expect(edition.isPro).toBe(false);
    const badge = /<(\w+)[^>]*data-testid="plan-badge"[\s\S]*?<\/\1>/.exec(sidebar())![0];
    expect(badge).toContain('Pro did not load');
    expect(badge).toMatch(/^<button/);
    expect(badge).not.toMatch(/Upgrade|data-plan="free"/);
    for (const page of [html(License), html(Account)]) {
      expect(page).toContain('Editmamei Pro did not load.');
      expect(page).toContain('data-testid="pro-fetch"');
      expect(page).not.toMatch(/Free plan|Upgrade to Pro/);
    }
    expect(html(Health)).toMatch(/data-testid="pro-tools"[^>]*>Did not load</);
  });

  it('is said also when the engine could not start, and not while it starts or for a license that ended', () => {
    be('missing');
    engine.toolNames = [];
    engine.tools = [];
    engine.status = 'error';
    expect(sidebar()).toContain('Pro did not load');
    expect(html(License)).toContain('because the engine is not running');
    expect(html(License)).toContain('data-testid="pro-waiting-restart"');
    engine.status = 'starting';
    expect(sidebar()).toContain('Checking plan');
    be('lapsed');
    expect(sidebar()).not.toContain('did not load');
  });
});

it('says on the license page that its key is no longer accepted, before and after Pro is off', () => {
  const NOTE = 'data-testid="license-reason"';
  be('pro');
  expect(html(License)).not.toContain(NOTE);
  edition.license = { ...PLANS.pro.license, refused: true };
  expect(html(License)).toMatch(/license-reason">The license server no longer accepts this key/);
  be('lapsed');
  edition.license = { activated: true, entitled: false, reason: 'grace-expired', refused: true };
  expect(html(License)).toMatch(/license-reason">This license key is no longer active\..*of your account above/);
  link.status = { linked: false, message: null } as never;
  expect(html(License)).toMatch(/no longer active\..*sign in with the email/);
});

it('keeps the last license answer when a read fails', async () => {
  be('lapsed');
  invoke.mockRejectedValue(new Error('no answer'));
  await edition.refresh();
  expect(edition.value).toBe('free');
});

describe('the tools a chat turn sends', () => {
  /** Everything one turn sends the model: its tools by name, and the whole request as text. */
  async function sent(plan: keyof typeof PLANS, model: 'inkling' | 'haiku' | 'luna'): Promise<string> {
    be(plan);
    aiSettings.editmameiModel = model;
    vi.spyOn(engine, 'ready').mockResolvedValue(undefined as never);
    vi.spyOn(engine, 'checkEditors').mockResolvedValue(undefined as never);
    let request = '';
    invoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd !== 'account_chat') return null;
      request = JSON.stringify(args);
      return { status: 400, body: { error: { code: 'stop', message: 'stop' } }, credits_left: 3 };
    });
    await chat.send('Make it better');
    vi.restoreAllMocks();
    expect(request).toContain('open_photo');
    return request;
  }
  /** The locked tools, as the tool list or the catalog in the prompt would name them. */
  const LOCKED = /plan_with_mindset|plan_edit|my_mindset|edit_set|warp_layer|make_graphic/;

  it.each([
    ['none', 'inkling'],
    ['none', 'haiku'],
    ['none', 'luna'],
    ['lapsed', 'inkling'],
    ['lapsed', 'haiku'],
    ['lapsed', 'luna']
  ] as const)('hold no Pro planning on Free (%s, %s)', async (plan, model) => {
    const request = await sent(plan, model);
    expect(request).not.toMatch(LOCKED);
    // The general plan stands in for them.
    expect(request).toContain('general_plan');
  });

  it('hold them on Pro', async () => {
    expect(await sent('pro', 'inkling')).toContain('plan_with_mindset');
    for (const model of ['haiku', 'luna'] as const) {
      expect(await sent('pro', model)).toContain('my_mindset');
      expect(await sent('pro', model)).not.toContain('general_plan');
    }
  });
});

describe('what names a chat to the cache of GPT-6 Luna', () => {
  it('is one key for the whole chat, and another for the next', async () => {
    be('pro');
    aiSettings.editmameiModel = 'luna';
    vi.spyOn(engine, 'ready').mockResolvedValue(undefined as never);
    vi.spyOn(engine, 'checkEditors').mockResolvedValue(undefined as never);
    const keys: unknown[] = [];
    invoke.mockImplementation(async (cmd: string, args?: unknown) => {
      if (cmd !== 'account_chat') return null;
      keys.push((args as { body: { prompt_cache_key?: unknown } }).body.prompt_cache_key);
      return { status: 200, body: { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'Done.' }] }] }, credits_left: 3 };
    });
    chat.clear();
    await chat.send('Make it better');
    await chat.send('A bit more');
    chat.clear();
    await chat.send('Make it better');
    vi.restoreAllMocks();
    expect(keys).toHaveLength(3);
    expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).not.toBe(keys[0]);
  });
});

describe('the general plan in the chat', () => {
  type Inside = { runTool(c: unknown, s: AbortSignal, m: string): Promise<{ text: string }>; needsApproval(c: unknown): Promise<unknown> };
  const inside = chat as unknown as Inside;
  const call = { id: '1', name: 'general_plan', args: {} };
  const run = (mode: string) => inside.runTool(call, new AbortController().signal, mode);

  it('runs without asking, in Plan mode too, as the call that only plans', async () => {
    be('none');
    const proxy = vi.spyOn(engine, 'proxyCall').mockResolvedValue({ content: [{ type: 'text', text: 'THE PLAN' }] } as never);
    aiSettings.approvals = 'risky';
    // Where a call like it is asked about.
    expect(await inside.needsApproval({ ...call, name: 'warp_layer' })).not.toBeNull();
    expect(await inside.needsApproval(call)).toBeNull();
    aiSettings.approvals = 'all';
    for (const mode of ['edit', 'plan']) expect((await run(mode)).text).toBe('THE PLAN');
    expect(proxy.mock.calls.map(([c]) => c)).toEqual(Array(2).fill({ name: 'plan_edit', arguments: { op: 'plan' } }));
    vi.restoreAllMocks();
  });

  it('is not there on Pro', async () => {
    be('pro');
    const proxy = vi.spyOn(engine, 'proxyCall');
    await expect(run('edit')).rejects.toThrow('not available');
    expect(proxy).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});

describe('the name of the plan', () => {
  it('is the one the account gives, and Pro without one', async () => {
    be('pro');
    link.status = { linked: true, message: null } as never;
    const named = async (plan: string | undefined) => {
      invoke.mockResolvedValue({ computer: false, storage: false, plan });
      await remote.ask();
      return [sidebar(), html(Account), html(License)];
    };
    for (const page of await named('Sample Plan')) expect(page).toContain('Sample Plan');
    for (const page of await named(undefined)) {
      expect(page).not.toContain('Sample Plan');
      expect(page).toMatch(/data-testid="plan-badge"[^>]*>\s*Pro\s*<|You are on Editmamei Pro\./);
    }
  });
});
