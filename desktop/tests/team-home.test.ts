// Home: the line on top, the setup steps until this install is set up, the eight experts, and the page behind each card.
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'svelte/server';

const invoke = vi.fn(async (_cmd: string, _args?: unknown): Promise<unknown> => null);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: unknown) => invoke(cmd, args) }));

import { askInChat, takeAsk } from '../src/lib/chat/ask';
import { chat } from '../src/lib/chat/chat.svelte';
import { aiSettings } from '../src/lib/chat/settings.svelte';
import { accountModels } from '../src/lib/account-models.svelte';
import { MENU } from './account-list';
import { connectLinkState as link } from '../src/lib/connect-state.svelte';
import { edition } from '../src/lib/edition.svelte';
import { engine } from '../src/lib/engine.svelte';
import { gettingStarted, isSetUp, readyLine, type StartInput } from '../src/lib/guidance';
import { settingsSections } from '../src/lib/nav';
import { closeExpert, guardLeaving, nav, openExpert, openScreen, takeCameFrom } from '../src/lib/nav.svelte';
import { setup, SetupChecks } from '../src/lib/setup.svelte';
import { asksFor } from '../src/lib/team/asks';
import { doesNow, TEAM, type TeamContext } from '../src/lib/team/team';
import Chat from '../src/screens/Chat.svelte';
import Expert from '../src/screens/Expert.svelte';
import Health from '../src/screens/Health.svelte';
import Home from '../src/screens/Home.svelte';

const app = { id: 'claude_desktop', name: 'Claude Desktop', detected: true } as never;
const input = (over: Partial<StartInput> = {}): StartInput => ({
  engine: { status: 'ready', error: '' },
  editor: 'Photoshop',
  ping: { isError: false, data: { connected: true } },
  clients: [app],
  noEditorFound: false,
  clientIsCurrent: () => true,
  chat: { provider: 'editmamei', loaded: true, blocker: '' },
  ...over
});
const signedOut = { provider: 'editmamei', loaded: true, blocker: 'Sign in to use Editmamei AI.', signIn: true } as const;
const line = (over: Partial<StartInput> = {}, error = '') => readyLine(gettingStarted(input(over)), error);

describe('the line on top', () => {
  it('says that everything is ready, with nothing to press', () => {
    expect(line()).toEqual({ state: 'ready', title: 'Everything is ready.', detail: 'Photoshop is open and connected.', actions: [] });
  });

  it('says what is wrong and offers what fixes it', () => {
    const stopped = line({ engine: { status: 'error', error: 'The engine process exited.' }, ping: null });
    expect(stopped.state).toBe('attention');
    expect(stopped.actions.map((a) => a.id)).toEqual(['restart']);
    const closed = line({ ping: { isError: false, data: { connected: false } } });
    expect(closed).toMatchObject({ state: 'attention', actions: [{ id: 'recheck' }] });
    expect(closed.detail).toContain('Open Photoshop');
    const none = line({ noEditorFound: true, ping: { isError: false, data: { connected: false } } });
    expect(none.actions.map((a) => a.id)).toEqual(['gimp', 'recheck']);
  });

  it('asks for an AI only when there is none, in the chat or in an app', () => {
    const nobody = line({ clients: [], chat: signedOut });
    expect(nobody.state).toBe('attention');
    expect(nobody.actions.map((a) => a.id)).toEqual(['signin', 'setup']);
    expect(line({ clients: [] })).toMatchObject({ state: 'ready', title: 'Everything is ready.' });
    const appOnly = line({ chat: signedOut });
    expect(appOnly).toMatchObject({ state: 'ready', title: 'Ready to edit.', actions: [{ id: 'signin' }] });
    expect(appOnly.detail).toContain('Claude Desktop uses Editmamei Desktop.');
  });

  it('keeps the restart that an editor installed since needs', () => {
    const l = line({ awaitingRestart: 'PhotoCraft' });
    expect(l).toMatchObject({ state: 'ready', title: 'Ready to edit.', actions: [{ id: 'restart' }] });
    expect(l.detail).toContain('PhotoCraft is installed');
  });

  it('waits while it does not know, and says when it can not find out', () => {
    expect(line({ engine: { status: 'starting', error: '' }, ping: null })).toMatchObject({ state: 'checking', actions: [] });
    expect(line({ engine: { status: 'idle', error: '' }, ping: null })).toMatchObject({ state: 'checking', actions: [{ id: 'restart' }] });
    // An editor that never answers does not leave Home without a button.
    expect(line({ ping: null })).toMatchObject({ state: 'checking', actions: [{ id: 'recheck' }] });
    const unknown = { clients: null, chat: signedOut };
    expect(line(unknown).state).toBe('checking');
    expect(line(unknown, 'no answer')).toMatchObject({ state: 'attention', detail: expect.stringContaining('no answer'), actions: [{ id: 'recheck' }] });
  });
});

describe('whether this install is set up', () => {
  it('needs an editor on the computer and one AI, and not that they run now', () => {
    expect(isSetUp(input())).toBe(true);
    expect(isSetUp(input({ clients: [] }))).toBe(true);
    expect(isSetUp(input({ chat: signedOut }))).toBe(true);
    expect(isSetUp(input({ ping: { isError: false, data: { connected: false } } }))).toBe(true);
    expect(isSetUp(input({ engine: { status: 'error', error: 'x' }, ping: null }))).toBe(true);
    expect(isSetUp(input({ clients: [], chat: signedOut }))).toBe(false);
    expect(isSetUp(input({ noEditorFound: true, ping: null }))).toBe(false);
  });
  it('is not known before the checks have answered', () => {
    expect(isSetUp(input({ clients: null, noEditorFound: null, ping: null }))).toBeNull();
    expect(isSetUp(input({ clients: null, chat: signedOut }))).toBeNull();
  });
});

const ctx = (over: Partial<TeamContext> = {}): TeamContext => ({ plan: 'free', starting: false, editor: 'Photoshop', has: () => false, ...over });
const said = (c: TeamContext) => TEAM.map((e) => ({ id: e.id, ...doesNow(e.id, c) }));

describe('what each expert does now', () => {
  it('says something for everyone on every plan and in every editor', () => {
    for (const plan of ['free', 'pro'] as const)
      for (const editor of ['Photoshop', 'GIMP', 'PhotoCraft', null] as const)
        for (const e of said(ctx({ plan, editor, has: () => plan === 'pro' }))) expect(e.line, `${e.id} ${plan} ${editor}`).toMatch(/\S.*\.$/);
  });

  it('claims nothing on Free that needs Pro', () => {
    for (const editor of ['Photoshop', 'GIMP', 'PhotoCraft', null] as const) {
      expect(JSON.stringify(said(ctx({ editor })))).not.toMatch(/mindset|against (its|the) plan|whole set|every photo|posters, cards/i);
    }
    const free = said(ctx());
    for (const id of ['filmmaker', 'composer']) expect(free.find((e) => e.id === id)).toMatchObject({ line: expect.stringContaining('needs Pro'), more: [] });
    expect(free.find((e) => e.id === 'critic')!.line).toBe('Checks the edit against what you asked.');
  });

  it('says on every plan that each edit has a checklist, and what of it is measured', () => {
    for (const plan of ['free', 'pro'] as const)
      for (const editor of ['Photoshop', 'GIMP', 'PhotoCraft'] as const) {
        const c = ctx({ plan, editor });
        expect(doesNow('director', c).more[0]).toContain('as a point to check');
        const critic = doesNow('critic', c);
        expect(critic.line).toBe('Checks the edit against what you asked.');
        expect(critic.more.join(' ')).toContain('Your AI judges the rest by eye');
        // The check is no promise, and only a mindset's critic corrects anything.
        expect(JSON.stringify(said(c)), `${plan} ${editor}`).not.toMatch(/guarantee|checks everything|(fixes|corrects) it for you/i);
        expect(/corrects the light/.test(critic.more.join(' '))).toBe(plan === 'pro');
        expect(/only reports/.test(critic.more.join(' '))).toBe(plan === 'free');
      }
  });

  it('claims no check of a page or of a set without a photo editor', () => {
    for (const plan of ['free', 'pro'] as const) {
      const all = (editor: TeamContext['editor']) => JSON.stringify(['designer', 'producer'].map((id) => doesNow(id as 'designer', ctx({ plan, editor, has: () => plan === 'pro' }))));
      expect(all('GIMP')).toMatch(/The Critic looks for the words.*compares each with the first/);
      expect(all(null)).not.toMatch(/Critic|compares each/);
    }
  });

  it('says that the retoucher can not work in GIMP, and names no layer styles there', () => {
    for (const plan of ['free', 'pro'] as const) {
      const c = ctx({ plan, editor: 'GIMP' });
      expect(doesNow('retoucher', c).line).toBe("Can't work in GIMP.");
      expect(JSON.stringify(doesNow('designer', c))).not.toContain('layer styles');
    }
  });

  it('claims no photo work without a photo editor', () => {
    for (const plan of ['free', 'pro'] as const) {
      const c = ctx({ plan, editor: null });
      for (const id of ['retoucher', 'colorist', 'critic'] as const) expect(doesNow(id, c).line).toContain('Needs a photo editor');
      expect(doesNow('producer', c).line).toBe('Finds photos in your folders.');
    }
  });

  it('does not call an expert ready whose tool this Pro does not have', () => {
    expect(doesNow('composer', ctx({ plan: 'pro' })).line).toContain('needs an update');
    expect(doesNow('composer', ctx({ plan: 'pro', has: (t) => t === 'make_sound' })).line).toBe('Ready.');
  });

  it('says nothing about a plan it does not know', () => {
    expect(doesNow('director', ctx({ plan: null, starting: true }))).toEqual({ line: 'Checking...', more: [] });
    expect(doesNow('director', ctx({ plan: null }))).toEqual({ line: 'Waiting for the editing engine.', more: [] });
  });
});

describe('what to ask for', () => {
  const asks = (over: Partial<TeamContext>) => asksFor(ctx(over));
  const who = (over: Partial<TeamContext>) => asks(over).flatMap((a) => a.who);

  it('offers only what this plan and this editor can do', () => {
    for (const editor of ['Photoshop', 'GIMP', 'PhotoCraft'] as const) {
      // The Pro module's tools count for nothing on Free.
      const free = asks({ editor, has: () => true });
      expect(free.length).toBeGreaterThan(2);
      expect(JSON.stringify(free)).not.toMatch(/poster|reel|music|one look/);
      expect(who({ editor }).includes('retoucher')).toBe(editor !== 'GIMP');
    }
    expect(asks({ editor: null })).toEqual([]);
    expect(who({ plan: 'pro', editor: null, has: () => true })).toEqual(['designer', 'director', 'filmmaker', 'composer']);
    expect(new Set(who({ plan: 'pro', has: () => true })).size).toBe(8);
  });

  it('leaves out a tool that this Pro does not have, and everything while the engine does not run', () => {
    expect(who({ plan: 'pro', has: (t) => t === 'make_video' })).not.toContain('filmmaker');
    expect(who({ plan: 'pro', has: (t) => t === 'make_graphic' })).toContain('designer');
    expect(JSON.stringify(asks({ plan: 'pro' }))).not.toContain('one look');
    expect(asks({ plan: null, has: () => true })).toEqual([]);
  });

  it('puts the words in the box of the chat, once, and sends nothing', () => {
    askInChat('Make this photo better');
    expect(nav.current).toBe('chat');
    const box = () => /<textarea[^>]*data-testid="chat-input"[^>]*>([^<]*)</.exec(html(Chat))?.[1];
    expect(box()).toBe('Make this photo better');
    expect(chat.messages).toEqual([]);
    // Not sent, so it is still there the next time, and there once.
    expect(box()).toBe('Make this photo better');
    expect(takeAsk()).toBe('');
  });
});

const html = (c: unknown, props = {}) => render(c as typeof Home, { props: props as never }).body;
const cli = (name: string) => ({ name, family: 'photos', description: name, inputSchema: { type: 'object' } });
const report = (over: object = {}) =>
  ({ editors: { photoshop: { found: true }, gimp: { found: false }, photocraft: { found: false } }, clients: [], modules: [], channel: 'stable', ...over }) as never;

function be(plan: 'free' | 'pro'): void {
  const names = ['status', 'open_photo', 'plan_edit', ...(plan === 'pro' ? ['make_graphic', 'make_video', 'make_sound'] : [])];
  engine.status = 'ready';
  engine.tools = names.map(cli) as never;
  engine.toolNames = names;
  engine.ping = { isError: false, text: '', data: { connected: true } } as never;
  edition.license = { activated: plan === 'pro', entitled: plan === 'pro', reason: 'ok' };
}

beforeEach(() => {
  accountModels.menu = MENU;
  aiSettings.editmameiModel = 'haiku';
  invoke.mockReset().mockResolvedValue(null);
  chat.clear();
  link.status = { linked: true, message: null } as never;
  aiSettings.provider = 'editmamei';
  setup.status = report();
  setup.statusError = '';
  openScreen('home');
  be('free');
});

describe('Home', () => {
  it('shows the eight experts as buttons with a name, a job and a line, and no Pro badge', () => {
    for (const plan of ['free', 'pro'] as const) {
      be(plan);
      const page = html(Home);
      for (const e of TEAM) {
        const card = page.slice(page.indexOf(`data-testid="expert-${e.id}"`));
        expect(card.slice(0, card.indexOf('</button>'))).toContain(e.name);
      }
      expect(page.match(/<button[^>]*data-expert=/g)).toHaveLength(8);
      expect(page).not.toContain('pro-badge');
    }
  });

  it('goes straight to the team where the install is set up', () => {
    const page = html(Home);
    expect(page).toContain('data-testid="ready-line"');
    expect(page).not.toContain('data-testid="getting-started"');
  });

  it('shows the setup steps on a new install, with the team under them', () => {
    link.status = { linked: false, message: null } as never;
    const page = html(Home);
    expect(page).toContain('data-testid="getting-started"');
    expect(page).not.toContain('data-testid="ready-line"');
    expect(page).toContain('data-testid="team"');
  });

  it('never goes back to the steps once it was set up, also after a restart of the app', () => {
    const kept = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
    const opened = () => Object.assign(new SetupChecks(), { status: report() });
    const signOut = () => (link.status = { linked: false, message: null } as never);
    signOut();
    const fresh = opened();
    fresh.remember();
    expect([fresh.firstTime, kept.size]).toEqual([true, 0]);
    link.status = { linked: true, message: null } as never;
    fresh.remember();
    signOut();
    expect([fresh.firstTime, opened().firstTime]).toEqual([false, false]);
    vi.unstubAllGlobals();
  });

  it('says how to start: the photo, the words and where to say them, and saving', () => {
    const page = html(Home);
    expect(page.match(/data-testid="how-to-start"/g)).toHaveLength(1);
    expect(page).toContain('Open it in Photoshop');
    for (const id of ['start-chat', 'start-apps', 'asks']) expect(page).toContain(`data-testid="${id}"`);
    expect(page).toContain('Nothing is sent until you press Send.');
    expect(page.indexOf('ready-line')).toBeLessThan(page.indexOf('how-to-start'));
    expect(page.indexOf('data-testid="asks"')).toBeLessThan(page.indexOf('data-testid="team"'));
  });

  it('leads nobody into a chat that can not answer', () => {
    expect(html(Home)).toContain('data-testid="ask"');
    link.status = { linked: false, message: null } as never;
    vi.spyOn(setup, 'firstTime', 'get').mockReturnValue(false);
    const page = html(Home);
    vi.restoreAllMocks();
    expect(page).toContain('Make this photo better');
    expect(page).toContain('Say one of these in your AI app, or in the chat once it is ready.');
    expect(page).not.toContain('data-testid="ask"');
  });

  it('leaves no words behind when the person stays on a page with unsaved work', () => {
    guardLeaving(() => {});
    askInChat('Make this photo better');
    guardLeaving(null);
    expect([nav.current, takeAsk()]).toEqual(['home', '']);
  });

  it('puts the setup first on a new install, and nothing to ask before it is done', () => {
    link.status = { linked: false, message: null } as never;
    const page = html(Home);
    expect(page.indexOf('getting-started')).toBeLessThan(page.indexOf('how-to-start'));
    expect(page).toContain('data-testid="how-to-start"');
    expect(page).not.toContain('data-testid="asks"');
  });

  it('leads to Setup and repair and to a report', () => {
    const page = html(Home);
    expect(page).toContain('data-testid="home-setup"');
    expect(page).toContain('data-testid="home-report-open"');
  });
});

describe("an expert's page", () => {
  it('says what it does now, and what Pro adds only on Free', () => {
    for (const e of TEAM) {
      be('free');
      const free = html(Expert, { id: e.id });
      expect(free).toContain('What it does for you now');
      expect(free).toContain('What Pro adds');
      expect(free).toContain('data-testid="unlock-pro"');
      be('pro');
      expect(html(Expert, { id: e.id })).not.toContain('What Pro adds');
    }
  });

  it('offers nobody an upgrade while the engine is stopped', () => {
    engine.status = 'error';
    expect(html(Expert, { id: 'critic' })).not.toContain('What Pro adds');
  });

  it('opens from its card and closes back to it, and the sidebar leads to the team', () => {
    openExpert('critic');
    expect(nav).toMatchObject({ current: 'home', expert: 'critic' });
    closeExpert();
    expect(nav.expert).toBeNull();
    expect([takeCameFrom(), takeCameFrom()]).toEqual(['critic', null]);
    openExpert('critic');
    openScreen('home');
    expect(nav.expert).toBeNull();
  });
});

it('keeps everything the old Home had in Settings, under Setup and repair', () => {
  expect(settingsSections.map((s) => s.id)).toContain('setup');
  const page = html(Health);
  for (const id of ['getting-started', 'home-report-open', 'engine-status', 'ping-state', 'editors-modules', 'tech-details']) {
    expect(page, id).toContain(`data-testid="${id}"`);
  }
  expect(page).toContain('Repair');
});

it('counts no expert page: the privacy text names five screens', () => {
  const source = readFileSync(new URL('../src/App.svelte', import.meta.url), 'utf8');
  expect(source).toContain('screenVisit(nav.current);');
  expect(source).not.toMatch(/screenVisit\([^)]*expert/);
});
