// Pro that comes with the sign-in: when the account is asked, when the engine restarts by itself, and what each screen says.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'svelte/server';

const invoke = vi.fn(async (_cmd: string, _args?: unknown): Promise<unknown> => null);
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (cmd: string, args?: unknown) => invoke(cmd, args)
}));

import ProNotice from '../src/lib/ProNotice.svelte';
import Account from '../src/screens/Account.svelte';
import License from '../src/screens/License.svelte';
import { chat } from '../src/lib/chat/chat.svelte';
import { connectLinkState as link } from '../src/lib/connect-state.svelte';
import { edition } from '../src/lib/edition.svelte';
import { engine } from '../src/lib/engine.svelte';
import { nav } from '../src/lib/nav.svelte';
import { foundSentence, heardFound, leftSentence, type ProFound } from '../src/lib/pro-words';
import { pro } from '../src/lib/pro.svelte';
import { signIn, signOut } from '../src/lib/sign-in';
import { PRO_STUB_DESCRIPTION } from '../src/lib/tool-names';
import { generalPlan } from '../src/lib/chat/preplan';

const PRO_LICENSE = { activated: true, entitled: true, reason: 'granted', display_key: '****-A1B2C3' };
const NO_LICENSE = { activated: false, entitled: false, reason: 'no-license' };
/** The page's HTML without Svelte's marker comments. */
const html = (c: unknown): string =>
  render(c as typeof Account)
    .body.split('<!--')
    .map((part, i) => (i ? part.slice(part.indexOf('-->') + 3) : part))
    .join('')
    .replace(/\s+/g, ' ');
const asked = () => invoke.mock.calls.filter((c) => c[0] === 'pro_turn_on').length;

/** This computer, as Rust and the engine describe it. */
let here = { found: 'none' as unknown, license: NO_LICENSE as object, fromAccount: false, left: null as string | null };
let restart: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  here = { found: 'none', license: NO_LICENSE, fromAccount: false, left: null };
  invoke.mockReset().mockImplementation(async (cmd: string) => {
    if (cmd === 'connect_link') return { linked: true, message: null };
    if (cmd === 'connect_unlink') return { linked: false, message: null, pro: here.left };
    if (cmd === 'connect_status') return { linked: false, message: null };
    if (cmd === 'pro_turn_on') {
      if (here.found === 'on') Object.assign(here, { license: PRO_LICENSE, fromAccount: true });
      return here.found;
    }
    if (cmd === 'pro_from_account') return here.fromAccount;
    if (cmd === 'license_json') return { code: 0, stdout: JSON.stringify(here.license), stderr: '' };
    return cmd === 'providers_list' || cmd === 'ollama_list' ? [] : null;
  });
  engine.status = 'ready';
  engine.toolNames = ['status', 'open_photo'];
  engine.tools = [];
  engine.used = false;
  vi.spyOn(engine, 'ready').mockResolvedValue(undefined);
  // The engine lists the Pro tools at a start that finds a license.
  restart = vi.spyOn(engine, 'restart').mockImplementation(async () => {
    engine.starts++;
    engine.used = false;
    engine.tools = [];
    const works = here.license === PRO_LICENSE;
    engine.toolNames = ['status', 'open_photo', ...(works ? ['plan_edit', 'my_mindset', 'make_graphic', 'make_video', 'make_sound'] : [])];
  });
  link.status = { linked: true, message: null };
  link.unlinking = false;
  chat.busy = false;
  edition.license = null;
  nav.current = 'home';
  await pro.signedOut(null);
  invoke.mockClear();
});

describe('signing in', () => {
  it('turns Pro on by itself, starts the engine again and says what is there', async () => {
    here.found = 'on';
    link.status = { linked: false, message: null };
    await signIn();
    await vi.waitFor(() => expect(pro.notice).toContain('Editmamei Pro is on. Unlocked:'));
    expect(restart).toHaveBeenCalledTimes(1);
    expect(edition.isPro).toBe(true);
    expect(pro.fromAccount).toBe(true);
    expect(html(ProNotice)).toContain('Editmamei Pro is on.');
  });

  it('does not ask when the sign-in did not finish', async () => {
    link.status = { linked: false, message: null };
    invoke.mockRejectedValue({ code: 'error', message: 'The sign-in was canceled.' });
    await signIn();
    expect(asked()).toBe(0);
  });

  it('leaves the engine alone when Pro was on already, and restarts one that started before it', async () => {
    here = { ...here, found: 'already', license: PRO_LICENSE };
    engine.toolNames = ['status', 'make_graphic', 'make_video', 'make_sound'];
    await pro.ask();
    expect(restart).not.toHaveBeenCalled();
    expect(pro.notice).toBe('');
    engine.toolNames = ['status'];
    await pro.ask();
    expect(restart).toHaveBeenCalledTimes(1);
  });
});

describe('an engine that started with a license that had ended', () => {
  const locked = ['make_graphic', 'make_video', 'make_sound'];
  beforeEach(() => {
    engine.toolNames = ['status', ...locked];
    engine.tools = locked.map((name) => ({ name, description: PRO_STUB_DESCRIPTION, inputSchema: {}, annotations: {} })) as never;
    here = { ...here, found: 'already', license: PRO_LICENSE };
  });

  it('restarts once the license works again', async () => {
    await pro.ask();
    expect(restart).toHaveBeenCalledTimes(1);
    expect(edition.isPro).toBe(true);
  });

  it('is not called Pro while its tools are locked, also after Later', async () => {
    engine.used = true;
    await pro.ask();
    expect(restart).not.toHaveBeenCalled();
    expect(pro.restartDue).toBe('on');
    pro.later();
    expect(edition.isPro).toBe(false);
    for (const page of [Account, License]) {
      expect(html(page)).not.toContain('You are on Editmamei Pro');
      expect(html(page)).toContain('data-testid="pro-waiting-restart"');
    }
  });

  it('has nothing to lose at a sign-out', async () => {
    here = { ...here, license: NO_LICENSE, left: 'off' };
    await signOut();
    expect(restart).not.toHaveBeenCalled();
  });
});

describe('an engine without the Pro tools of a license that works', () => {
  const RESTARTS = 'The engine loads its tools when it restarts.';
  let repaired: object;
  beforeEach(() => {
    edition.license = PRO_LICENSE as never;
    here.license = PRO_LICENSE;
    engine.moduleReady = null;
    repaired = { code: 0, stdout: '  Installed pro module v9.9.9.\n', stderr: '' };
    const usual = invoke.getMockImplementation()!;
    invoke.mockImplementation((cmd, args) => (cmd === 'repair' ? Promise.resolve(repaired) : usual(cmd, args)));
  });

  it('is told to restart only when the tools are on this computer', () => {
    for (const page of [Account, License]) {
      expect(html(page)).toContain('Editmamei Pro did not load.');
      expect(html(page)).not.toContain(RESTARTS);
    }
    engine.moduleReady = '9.9.9';
    for (const page of [Account, License]) expect(html(page)).toContain(RESTARTS);
    engine.moduleReady = null;
  });

  it('gets them when the person tries again, and starts again with them', async () => {
    await pro.fetchTools();
    expect(restart).toHaveBeenCalledTimes(1);
    expect(edition.isPro).toBe(true);
    expect(pro.waiting).toBe(false);
  });

  it('is not restarted under a photo that is open', async () => {
    engine.used = true;
    await pro.fetchTools();
    expect(restart).not.toHaveBeenCalled();
    expect(pro.restartDue).toBe('on');
    pro.later();
    expect(html(Account)).toContain(RESTARTS);
    // The next start did not find them after all.
    engine.starts++;
    expect(html(Account)).not.toContain(RESTARTS);
  });

  it.each([
    { code: 1, stdout: '', stderr: '  Error: no answer' },
    { code: 0, stdout: '  Nothing to install: no answer', stderr: '' }
  ])('says so when they could not be downloaded ($code)', async (out) => {
    repaired = out;
    await pro.fetchTools();
    expect(restart).not.toHaveBeenCalled();
    expect(pro.fetching).toBe(false);
    const page = html(Account);
    expect(page).toContain('The Pro tools could not be downloaded.');
    expect(page).toContain('no answer');
    expect(page).toContain('Try again');
  });

  it('is left alone when the person signed out during the download', async () => {
    const fetching = pro.fetchTools();
    pro.forget();
    await fetching;
    expect(restart).not.toHaveBeenCalled();
    expect(pro.fetching).toBe(false);
  });
});

describe('an engine in use', () => {
  it.each(['a photo was opened', 'the chat is answering'])('is restarted only when the person says so (%s)', async (why) => {
    here.found = 'on';
    if (why === 'the chat is answering') chat.busy = true;
    else engine.used = true;
    await pro.ask();
    expect(restart).not.toHaveBeenCalled();
    expect(pro.restartDue).toBe('on');
    // No page says Free while the banner says Pro is on.
    for (const page of [Account, License]) {
      expect(html(page)).toContain('Editmamei Pro is on.');
      expect(html(page)).not.toContain('Free plan');
      expect(html(page)).not.toContain('Upgrade to Pro');
    }
    expect(html(ProNotice)).toContain('data-testid="pro-restart-now"');
    chat.busy = false;
    await pro.restart();
    expect(pro.restartDue).toBeNull();
    expect(html(ProNotice)).toContain('data-testid="pro-notice"');
  });

  it('is not in use for looking at mindsets, and is for opening a photo', async () => {
    const callTool = vi.fn(async () => ({ content: [] }));
    (engine as unknown as { client: unknown }).client = { callTool };
    await engine.callTool('my_mindset', { op: 'list' });
    expect(engine.used).toBe(false);
    await engine.proxyCall({ name: 'open_photo' });
    expect(engine.used).toBe(true);
    (engine as unknown as { client: unknown }).client = null;
  });

  it('is not in use for the general plan, unless the engine keeps a checklist with it', async () => {
    const callTool = vi.fn(async () => ({ content: [{ type: 'text', text: 'Look first.' }] }));
    (engine as unknown as { client: unknown }).client = { callTool };
    const call = (name: string, args: Record<string, unknown>) => engine.proxyCall({ name, arguments: args });
    await generalPlan({ document: 'ps:5' }, call);
    await generalPlan({ design: true }, call);
    expect(callTool).toHaveBeenCalledTimes(2);
    expect(engine.used).toBe(false);
    for (const args of [{ op: 'plan', checklist: ['Warmer light'] }, { op: 'plan', mindset: 'romantic' }, { op: 'review' }, {}]) {
      engine.used = false;
      await call('plan_edit', args);
      expect(engine.used, JSON.stringify(args)).toBe(true);
    }
    engine.used = false;
    await generalPlan({ document: 'ps:5' }, call, ['Warmer light']);
    expect(engine.used).toBe(true);
    (engine as unknown as { client: unknown }).client = null;
  });

  it('never runs two restarts over each other', async () => {
    restart.mockRestore();
    const steps: string[] = [];
    vi.spyOn(engine, 'stop').mockImplementation(async () => void steps.push('stop'));
    vi.spyOn(engine, 'connect').mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 5));
      steps.push('up');
    });
    vi.spyOn(engine, 'runPing').mockResolvedValue(undefined);
    await Promise.all([engine.restart(), engine.restart()]);
    expect(steps).toEqual(['stop', 'up', 'stop', 'up']);
  });

  it('can be restarted again while an editor does not answer', async () => {
    restart.mockRestore();
    const connect = vi.spyOn(engine, 'connect').mockResolvedValue(undefined);
    vi.spyOn(engine, 'stop').mockResolvedValue(undefined);
    vi.spyOn(engine, 'runPing').mockReturnValueOnce(new Promise(() => {})).mockResolvedValue(undefined);
    void engine.restart();
    await engine.restart();
    expect(connect).toHaveBeenCalledTimes(2);
  });
});

describe('when the account is asked', () => {
  it('is never because the window came to the front', async () => {
    pro.back();
    expect(asked()).toBe(0);
  });

  it('is on every return from buying, a little apart, until Pro is on', async () => {
    vi.useFakeTimers({ now: Date.UTC(2030, 0, 1) });
    pro.buying();
    pro.back();
    await vi.advanceTimersByTimeAsync(0);
    expect(asked()).toBe(1);
    await vi.advanceTimersByTimeAsync(14_999);
    pro.back();
    expect(asked()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    here.found = 'on';
    pro.back();
    await vi.advanceTimersByTimeAsync(0);
    expect(asked()).toBe(2);
    expect(edition.isPro).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    pro.back();
    expect(asked()).toBe(2);
  });

  it.each([
    [-1, 1],
    [0, 0],
    [1, 0]
  ])('stops an hour after the pricing page was opened (%i ms from it)', (ms, times) => {
    vi.useFakeTimers({ now: Date.UTC(2030, 0, 1) });
    pro.buying();
    vi.setSystemTime(Date.UTC(2030, 0, 1, 1) + ms);
    pro.back();
    expect(asked()).toBe(times);
  });

  // Each activation can take one of the two places, so only the person tries one again.
  it.each([
    ['none', 2],
    ['unchecked', 2],
    ['failed', 1],
    ['full', 1],
    ['stopped', 2],
    ['waits', 2],
    ['already', 1],
    ['on', 1]
  ] as const)('goes on by itself only when nothing was activated (%s)', async (found, times) => {
    vi.useFakeTimers({ now: Date.UTC(2030, 0, 1) });
    here.found = found;
    pro.buying();
    pro.back();
    await vi.advanceTimersByTimeAsync(60_000);
    edition.license = null;
    engine.toolNames = ['status'];
    pro.back();
    await vi.advanceTimersByTimeAsync(0);
    expect(asked()).toBe(times);
  });

  it('is again for someone who signed in while the ended sign-in was still asking', async () => {
    let answer: (v: unknown) => void = () => {};
    const usual = invoke.getMockImplementation()!;
    invoke.mockImplementation((cmd, args) => {
      if (cmd === 'connect_status') return Promise.resolve({ linked: true, message: null });
      return cmd === 'pro_turn_on' && asked() === 1 ? new Promise((r) => (answer = r)) : usual(cmd, args);
    });
    const first = pro.ask();
    await pro.ask();
    expect(asked()).toBe(1);
    answer('signed_out');
    await first;
    expect(asked()).toBe(2);
    expect(pro.found).toBe('none');
  });

  it('asks nothing when nobody is signed in, and once at a time', async () => {
    link.status = { linked: false, message: null };
    await pro.ask();
    expect(asked()).toBe(0);
    link.status = { linked: true, message: null };
    await Promise.all([pro.ask(), pro.ask()]);
    expect(asked()).toBe(1);
  });
});

describe('at the start of the app', () => {
  /** A window that has just opened: nothing was asked in it yet. */
  const opened = () => ((pro as unknown as { askedAt: number }).askedAt = 0);
  beforeEach(opened);

  it('turns on the Pro of someone who is signed in, and tells Rust that nobody pressed anything', async () => {
    here.found = 'on';
    await pro.start();
    expect(invoke).toHaveBeenCalledWith('pro_turn_on', { atStart: true });
    expect(restart).toHaveBeenCalledTimes(1);
    expect(pro.notice).toContain('Editmamei Pro is on.');
    invoke.mockClear();
    await pro.ask();
    expect(invoke).toHaveBeenCalledWith('pro_turn_on', { atStart: false });
  });

  it('asks first when a photo was opened by then', async () => {
    here.found = 'on';
    engine.used = true;
    await pro.start();
    expect(restart).not.toHaveBeenCalled();
    expect(pro.restartDue).toBe('on');
  });

  it('asks nothing with Pro on, or with nobody signed in', async () => {
    engine.toolNames = ['status', 'make_graphic', 'make_video', 'make_sound'];
    edition.license = PRO_LICENSE as never;
    await pro.start();
    engine.toolNames = ['status'];
    link.status = { linked: false, message: null };
    await pro.start();
    expect(asked()).toBe(0);
  });

  it('leaves an engine alone that has no Pro tools though the license works: it may be downloading them', async () => {
    here = { ...here, found: 'already', license: PRO_LICENSE };
    for (const status of ['ready', 'error'] as const) {
      opened();
      engine.status = status;
      await pro.start();
      expect(asked()).toBe(status === 'ready' ? 1 : 2);
      expect(restart).not.toHaveBeenCalled();
      expect(pro.restartDue).toBeNull();
      expect(html(ProNotice)).not.toContain('data-testid');
    }
    // The person who presses the button gets the restart.
    engine.status = 'ready';
    await pro.ask();
    expect(restart).toHaveBeenCalledTimes(1);
  });

  it('restarts an engine whose Pro tools are locked though the license works', async () => {
    here = { ...here, found: 'already', license: PRO_LICENSE };
    engine.toolNames = ['status', 'make_graphic'];
    engine.tools = [{ name: 'make_graphic', description: PRO_STUB_DESCRIPTION, inputSchema: {}, annotations: {} }] as never;
    await pro.start();
    expect(restart).toHaveBeenCalledTimes(1);
    expect(edition.isPro).toBe(true);
  });

  it('does not start the engine again for someone who is not signed in', async () => {
    link.status = { linked: false, message: null };
    vi.mocked(engine.ready).mockClear();
    await pro.start();
    expect(engine.ready).not.toHaveBeenCalled();
  });

  it('says on the pages of the plan why Pro waits for the person', async () => {
    here.found = 'waits';
    await pro.start();
    expect(html(ProNotice)).not.toContain('data-testid');
    for (const page of [Account, License]) {
      expect(html(page)).toContain(foundSentence('waits'));
      expect(html(page)).toContain('Turn on the Pro I have');
    }
  });

  it('waits for the engine, and still asks when it does not start', async () => {
    let up: (v?: unknown) => void = () => {};
    vi.mocked(engine.ready).mockReturnValueOnce(new Promise<void>((r) => (up = r as () => void)));
    const starting = pro.start();
    await new Promise((r) => setTimeout(r, 5));
    expect(asked()).toBe(0);
    up();
    await starting;
    expect(asked()).toBe(1);
    opened();
    vi.mocked(engine.ready).mockRejectedValueOnce(new Error('The engine is not running.'));
    await pro.start();
    expect(asked()).toBe(2);
  });

  it.each(['signed in', 'signed out'])('leaves it to a person who was faster (%s)', async (what) => {
    let up: () => void = () => {};
    vi.mocked(engine.ready).mockReturnValueOnce(new Promise<void>((r) => (up = r)));
    const starting = pro.start();
    if (what === 'signed in') await pro.ask();
    else pro.forget();
    const before = asked();
    up();
    await starting;
    expect(asked()).toBe(before);
  });

  it.each(['none', 'unchecked', 'stopped'] as const)('says nothing when there is nothing new (%s)', async (found) => {
    here.found = found;
    await pro.start();
    expect(html(ProNotice)).not.toContain('data-testid');
    expect(html(Account)).not.toContain('data-testid="pro-found"');
    expect(html(Account)).toContain('Turn on the Pro I have');
  });

  it('says on the pages of the plan only that both computers are in use', async () => {
    here.found = 'full';
    await pro.start();
    expect(html(ProNotice)).not.toContain('data-testid');
    expect(html(Account)).toContain('already in use on two computers');
    await pro.ask();
    expect(html(ProNotice)).toContain('already in use on two computers');
  });
});

describe('signing out', () => {
  it('says beforehand that Pro goes too, but only for Pro that came with the sign-in', () => {
    engine.toolNames = ['status', 'make_graphic', 'make_video', 'make_sound'];
    edition.license = PRO_LICENSE as never;
    pro.fromAccount = true;
    expect(html(Account)).toContain('Sign out and turn off Pro');
    pro.fromAccount = false;
    expect(html(Account)).not.toContain('turn off Pro');
    expect(html(Account)).toContain('A license key turned it on, so signing out leaves it on.');
  });

  it('asks first whenever Pro came with the sign-in, also before its tools are loaded or after it ended', async () => {
    here.found = 'on';
    engine.used = true;
    await pro.ask();
    expect(edition.isPro).toBe(false);
    expect(html(Account)).toContain('Sign out and turn off Pro');
    edition.license = { ...PRO_LICENSE, entitled: false, reason: 'expired' } as never;
    expect(pro.fromAccount).toBe(true);
    expect(html(Account)).not.toContain('turn off Pro');
  });

  it('leaves an engine alone that never loaded the Pro tools', async () => {
    here.found = 'on';
    engine.used = true;
    await pro.ask();
    pro.later();
    Object.assign(here, { license: NO_LICENSE, fromAccount: false, left: 'off' });
    await signOut();
    expect(restart).not.toHaveBeenCalled();
    expect(pro.restartDue).toBeNull();
    expect(pro.notice).toBe(leftSentence('off'));
  });

  it.each([true, false])('restarts an engine in use only when the person was told (%s)', async (warned) => {
    engine.toolNames = ['status', 'make_graphic', 'make_video', 'make_sound'];
    engine.used = true;
    here.left = 'off';
    await signOut(warned);
    expect(restart).toHaveBeenCalledTimes(warned ? 1 : 0);
    expect(pro.restartDue).toBe(warned ? null : 'off');
    if (warned) return;
    const page = html(ProNotice);
    expect(page).toContain(leftSentence('off'));
    expect(page).toContain('data-testid="pro-restart-now"');
    await pro.restart();
    expect(html(ProNotice)).not.toContain('Editmamei Pro is on');
  });

  it.each(['off_here_only', 'still_on'] as const)('says what did not work, on any plan (%s)', async (left) => {
    here.left = left;
    await signOut();
    expect(html(ProNotice)).toContain(leftSentence(left));
  });

  it('during the restart that loads Pro waits for it, and restarts once more without Pro', async () => {
    here.found = 'on';
    restart.mockRestore();
    let up: () => void = () => {};
    vi.spyOn(engine, 'stop').mockResolvedValue(undefined);
    vi.spyOn(engine, 'runPing').mockResolvedValue(undefined);
    const connect = vi.spyOn(engine, 'connect').mockImplementation(async () => {
      // The engine reads the license when it starts, and lists its tools later.
      const works = here.license === PRO_LICENSE;
      if (works) await new Promise<void>((r) => (up = r));
      engine.starts++;
      engine.toolNames = ['status', ...(works ? ['make_graphic'] : [])];
    });
    const asking = pro.ask();
    await vi.waitFor(() => expect(connect).toHaveBeenCalledTimes(1));
    Object.assign(here, { license: NO_LICENSE, fromAccount: false, left: 'off' });
    const leaving = signOut();
    await new Promise((r) => setTimeout(r, 5));
    up();
    await Promise.all([asking, leaving]);
    expect(connect).toHaveBeenCalledTimes(2);
    expect(engine.toolNames).toEqual(['status']);
    expect(pro.notice).toBe(leftSentence('off'));
  });

  it('is no longer the news after signing in again', async () => {
    here.left = 'off';
    await signOut();
    expect(pro.notice).toBe(leftSentence('off'));
    link.status = { linked: false, message: null };
    await signIn();
    await vi.waitFor(() => expect(pro.found).toBe('none'));
    expect(pro.notice).toBe('');
  });

  it('and deactivating by hand end what was under way, and nothing turns Pro on again by itself', async () => {
    here.found = 'on';
    let up: () => void = () => {};
    restart.mockImplementationOnce(() => new Promise<void>((r) => (up = r)));
    const asking = pro.ask();
    await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(1));
    pro.buying();
    pro.forget();
    up();
    await asking;
    expect(pro.notice).toBe('');
    edition.license = null;
    pro.back();
    expect(asked()).toBe(1);
  });

  it('that fails keeps the answer that came meanwhile', async () => {
    let answer: (v: unknown) => void = () => {};
    let refuse: (v: unknown) => void = () => {};
    const usual = invoke.getMockImplementation()!;
    invoke.mockImplementation((cmd, args) => {
      if (cmd === 'pro_turn_on') return new Promise((r) => (answer = r));
      if (cmd === 'connect_unlink') return new Promise((_, no) => (refuse = no));
      return usual(cmd, args);
    });
    const asking = pro.ask();
    const leaving = signOut();
    Object.assign(here, { license: PRO_LICENSE, fromAccount: true });
    answer('on');
    await asking;
    expect(restart).not.toHaveBeenCalled();
    refuse({ code: 'error', message: 'The keychain is locked.' });
    await leaving;
    expect(link.linked).toBe(true);
    expect(pro.fromAccount).toBe(true);
    expect(pro.notice).toContain('Editmamei Pro is on.');
  });

  it('turns Pro off here and says so', async () => {
    here.found = 'on';
    await pro.ask();
    Object.assign(here, { license: NO_LICENSE, fromAccount: false, left: 'off' });
    await signOut();
    expect(edition.isPro).toBe(false);
    expect(pro.fromAccount).toBe(false);
    expect(pro.notice).toBe(leftSentence('off'));
  });

  it('leaves a pasted key and the engine alone', async () => {
    await signOut();
    expect(restart).not.toHaveBeenCalled();
    expect(pro.notice).toBe('');
  });

  it('drops an answer that was still on its way', async () => {
    let answer: (v: unknown) => void = () => {};
    const usual = invoke.getMockImplementation()!;
    invoke.mockImplementation((cmd, args) => (cmd === 'pro_turn_on' ? new Promise((r) => (answer = r)) : usual(cmd, args)));
    const asking = pro.ask();
    await signOut();
    answer('on');
    await asking;
    expect(pro.found).toBeNull();
    expect(pro.asking).toBe(false);
    expect(restart).not.toHaveBeenCalled();
  });
});

describe('the words', () => {
  it.each(['none', 'full', 'failed', 'unchecked'] as const)('the Account and plan pages say how it ended (%s)', async (found) => {
    here.found = found;
    await pro.ask();
    for (const page of [Account, License]) {
      expect(html(page)).toContain(foundSentence(found));
      expect(html(page)).toContain('Check again');
    }
  });

  it('say on any page that both computers are in use, and nothing for no Pro', async () => {
    here.found = 'full';
    await pro.ask();
    expect(html(ProNotice)).toContain('already in use on two computers');
    nav.current = 'account';
    expect(html(ProNotice)).not.toContain('two computers');
    nav.current = 'home';
    here.found = 'none';
    await pro.ask();
    expect(html(ProNotice)).not.toContain('data-testid');
  });

  it('take an answer they do not know, or a failed call, for no check', async () => {
    for (const odd of [null, undefined, 'maybe', 'toString', 7, {}]) expect(heardFound(odd)).toBe('unchecked');
    invoke.mockRejectedValue(new Error('no such command'));
    await pro.ask();
    expect(pro.found satisfies ProFound | null).toBe('unchecked');
  });

  it('lead someone without an account to sign in or paste a key', () => {
    link.status = { linked: false, message: null };
    const page = html(License);
    expect(page).toContain('data-testid="license-sign-in"');
    expect(page).toContain('data-testid="license-key"');
    expect(page).not.toContain('data-testid="pro-ask"');
  });
});
