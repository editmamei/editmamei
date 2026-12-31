// The Account page, the sidebar button and the sign-in card, rendered in each state.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'svelte/server';

const invoke = vi.fn(async (_cmd: string, _args?: unknown): Promise<unknown> => null);
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (cmd: string, args?: unknown) => invoke(cmd, args),
}));

import Account from '../src/screens/Account.svelte';
import Sidebar from '../src/lib/Sidebar.svelte';
import SignIn from '../src/lib/SignIn.svelte';
import { account } from '../src/lib/account.svelte';
import { accountModels } from '../src/lib/account-models.svelte';
import { connectLinkState as link } from '../src/lib/connect-state.svelte';
import { chat } from '../src/lib/chat/chat.svelte';
import { aiSettings } from '../src/lib/chat/settings.svelte';
import { engine } from '../src/lib/engine.svelte';
import { signIn, signOut } from '../src/lib/sign-in';
import { LIST, MENU } from './account-list';
import { SIGNED_OUT_TEXT } from '../src/lib/chat/account-ai';

const status = (linked: boolean, message: string | null = null) => ({ linked, message }) as never;
/** The page's HTML without the comments Svelte leaves between its parts. */
const bare = (html: string): string =>
  html
    .split('<!--')
    .map((part, i) => (i === 0 ? part : part.slice(part.indexOf('-->') + 3)))
    .join('')
    .replace(/\s+/g, ' ');
const page = (c: typeof Account | typeof SignIn) => bare(render(c as typeof Account).body);
const sidebar = () =>
  bare(render(Sidebar, { props: { current: 'health', onselect: () => {} } as never }).body);
const credits = {
  of: 250,
  topUp: { to: 100, at: Date.UTC(2030, 1, 5) },
  used: { since: Date.UTC(2030, 0, 5), edits: 12.2, ai: 30.3 },
};

beforeEach(() => {
  invoke.mockReset().mockResolvedValue(null);
  link.status = null;
  link.error = '';
  link.linking = false;
  account.clear();
  accountModels.menu = MENU;
  aiSettings.provider = 'ollama';
});

describe('the Account page', () => {
  it('asks to sign in, and says what works without an account', () => {
    link.status = status(false);
    const html = page(Account);
    expect(html).toContain('data-testid="account-link"');
    expect(html).toContain("You don't need an account to edit on this computer");
    expect(html).not.toContain('data-testid="account-credits"');
  });

  it('can remove a sign-in from an earlier version without signing in again', () => {
    link.status = status(false, 'Sign in once more.');
    expect(page(Account)).not.toContain('data-testid="account-remove-old"');
    link.status = { linked: false, message: 'Sign in once more.', old: true };
    expect(page(Account)).toContain('Remove the old sign-in');
  });

  it('shows the credits left, and use that adds up', () => {
    link.status = status(true);
    account.left = 199.9;
    account.credits = credits;
    const html = page(Account);
    expect(html).toContain('>199</span> credits left');
    expect(html).toContain('Used since January 5');
    expect(html).toMatch(/Used since January 5<\/dt> <dd[^>]*>44</);
    expect(html).toMatch(/Editing in the cloud<\/dt> <dd[^>]*>13</);
    expect(html).toMatch(/AI<\/dt> <dd[^>]*>31</);
    expect(html).toContain('Next on February 5');
    expect(html).toContain('Editing on this computer is free.');
    expect(html).toContain('Buy credits');
    expect(html).toContain('Save my chats');
    expect(html).toContain('Sign out');
  });

  it('says so when the credits cannot be read, and never shows zero for unknown', () => {
    link.status = status(true);
    account.error = 'Your credits could not be read just now.';
    const html = page(Account);
    expect(html).toContain('Your credits could not be read just now.');
    expect(html).toContain('data-testid="credits-retry"');
    expect(html).not.toContain('credits left');
  });
});

describe('the sidebar', () => {
  it('has Cloud photos, and Account right above Settings', () => {
    const html = sidebar();
    expect(html).toContain('Cloud photos');
    expect(html).not.toContain('Editmamei Connect');
    const at = (s: string) => html.indexOf(`data-testid="${s}"`);
    expect(at('nav-account')).toBeGreaterThan(-1);
    expect(at('nav-account')).toBeLessThan(at('nav-settings'));
  });

  it('shows the credits left, or that there is a sign-in to do', () => {
    link.status = status(false);
    expect(sidebar()).toContain('Sign in');
    link.status = status(true);
    expect(sidebar()).not.toContain('Sign in');
    account.left = 12;
    expect(sidebar()).toContain('12 credits');
  });
});

describe('the sign-in card', () => {
  it('can be cancelled while the browser is open, and tells why an earlier sign-in is over', () => {
    link.status = status(false, 'Sign in once more.');
    expect(page(SignIn)).toContain('Sign in once more.');
    link.linking = true;
    expect(page(SignIn)).toContain('data-testid="account-cancel"');
  });
});

describe('opening the app', () => {
  it('has a person\u2019s own key ready while the keychain still asks about the sign-in and Ollama does not answer', async () => {
    let answer: (v: unknown) => void = () => {};
    let ollama: (v: unknown) => void = () => {};
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'connect_status') return new Promise((r) => (answer = r));
      if (cmd === 'ollama_list') return new Promise((r) => (ollama = r));
      if (cmd === 'providers_list') return [];
      return cmd === 'anthropic_key_is_set' ? true : null;
    });
    chat.keySet = false;
    aiSettings.provider = 'anthropic';
    const opening = chat.refresh();
    await vi.waitFor(() => expect(chat.keySet).toBe(true));
    expect(chat.blocker).toBe('');
    expect(chat.needsSignIn).toBe(false);
    await vi.waitFor(() => expect(invoke.mock.calls.map((c) => c[0])).toContain('ollama_list'));
    ollama([]);
    answer(status(false));
    await opening;
    expect(chat.needsSignIn).toBe(false);
  });

  it.each(['anthropic', 'ollama'] as const)('says nothing about signing in until the sign-in has been read (%s)', async (provider) => {
    let answer: (v: unknown) => void = () => {};
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'connect_status') return new Promise((r) => (answer = r));
      if (cmd === 'providers_list' || cmd === 'ollama_list') return [];
      return cmd === 'anthropic_key_is_set' ? false : null;
    });
    chat.keySet = true;
    chat.ollamaLoaded = false;
    aiSettings.provider = provider;
    const opening = chat.refresh();
    await vi.waitFor(() => expect(chat.ollamaLoaded).toBe(true));
    expect(chat.keySet).toBe(false);
    expect(chat.checking).toBe(true);
    expect(chat.blocker).not.toContain('Sign in');
    expect(chat.needsSignIn).toBe(false);
    answer(status(false));
    await opening;
    expect(chat.checking).toBe(false);
    expect(chat.blocker).toContain('Sign in');
    expect(chat.needsSignIn).toBe(true);
  });

  it('reads the saved keys before the sign-in, whose keychain question holds up every other key', async () => {
    invoke.mockClear();
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'connect_status') return status(false);
      if (cmd === 'providers_list') return [{ id: 'p1', name: 'P', kind: 'custom', base_url: 'https://ai.example', models: [] }];
      return cmd === 'ollama_list' ? [] : false;
    });
    await chat.refresh();
    const calls = invoke.mock.calls.map((c) => c[0]);
    const signIn = calls.indexOf('connect_status');
    expect(calls).toContain('provider_key_is_set');
    expect(signIn).toBeGreaterThan(calls.indexOf('anthropic_key_is_set'));
    expect(signIn).toBeGreaterThan(calls.lastIndexOf('provider_key_is_set'));
    chat.providers = [];
    chat.providerKeys = {};
  });
});

describe('signing in', () => {
  const answers = (more: Record<string, unknown> = {}) =>
    invoke.mockImplementation(async (cmd: string) => {
      const all: Record<string, unknown> = {
        connect_link: status(true),
        connect_status: status(true),
        connect_unlink: status(false),
        account_models: { status: 200, body: LIST, credits_left: null },
        account_credits: { status: 200, body: { credits_left: 250, credits }, credits_left: null },
        providers_list: [],
        ollama_list: [],
        anthropic_key_is_set: false,
        ...more,
      };
      if (all[cmd] instanceof Error) throw { code: 'failed', message: (all[cmd] as Error).message };
      return all[cmd] ?? null;
    });

  it('sets the chat up with the model the service starts people on when it has none, and reads the credits', async () => {
    answers();
    await signIn();
    expect(chat.choice).toBe('editmamei:haiku');
    expect(chat.blocker).toBe('');
    await vi.waitFor(() => expect(account.left).toBe(250));
    expect(account.credits?.of).toBe(250);
  });

  it('keeps the model of Editmamei AI someone had before', async () => {
    answers();
    aiSettings.provider = 'editmamei';
    aiSettings.editmameiModel = 'inkling';
    await signIn();
    expect(chat.choice).toBe('editmamei:inkling');
  });

  it('asks for another when the model someone had is no longer offered, and never picks one for them', async () => {
    accountModels.menu = null;
    answers({ account_models: { status: 200, body: { ...LIST, data: LIST.data.slice(0, 2) }, credits_left: null } });
    aiSettings.provider = 'editmamei';
    aiSettings.editmameiModel = 'luna';
    await signIn();
    await chat.refresh();
    expect(chat.choice).toBe('editmamei:luna');
    expect(chat.blocker).toBe('The model you used is not available any more. Choose another one.');
  });

  it('says that the list of models did not come, and starts on its model as soon as it does', async () => {
    accountModels.menu = null;
    let list: (v: unknown) => void = () => {};
    answers({ account_models: new Promise((r) => (list = r)) });
    const signing = signIn();
    await vi.waitFor(() => expect(invoke.mock.calls.map((c) => c[0])).toContain('account_models'));
    Object.assign(chat, { ollamaLoaded: true, keysRead: true });
    expect([chat.checking, chat.blocker]).toEqual([true, 'Looking for your AI...']);
    list({ status: 503, body: null, credits_left: null });
    await signing;
    expect(aiSettings.provider).toBe('ollama');
    expect(chat.checking).toBe(false);
    expect(chat.blocker).toContain('could not be loaded');
    answers();
    await accountModels.refresh();
    await vi.waitFor(() => expect(chat.choice).toBe('editmamei:haiku'));
    expect(chat.blocker).toBe('');
  });

  it('says that there are no models to someone new, and starts on one once there is', async () => {
    accountModels.menu = null;
    answers({ account_models: { status: 200, body: { ...LIST, data: [] }, credits_left: null } });
    await signIn();
    await chat.refresh();
    expect(chat.blocker).toContain('has no models right now');
    answers();
    await accountModels.refresh(true);
    await vi.waitFor(() => expect(chat.choice).toBe('editmamei:haiku'));
  });

  it('starts nobody on a model who signed out before the list came', async () => {
    accountModels.menu = null;
    answers({ account_models: new Error('offline') });
    await signIn();
    answers({ connect_status: status(false) });
    await signOut();
    answers();
    link.status = status(true) as never;
    await accountModels.refresh();
    expect(accountModels.menu).toEqual(MENU);
    // Long enough for a start that should not come.
    await chat.refresh();
    await new Promise((r) => setTimeout(r, 20));
    expect(aiSettings.provider).toBe('ollama');
  });

  it('keeps a model the person already chose', async () => {
    answers({ anthropic_key_is_set: true });
    aiSettings.provider = 'anthropic';
    const before = chat.choice;
    expect(before).toMatch(/^anthropic:./);
    await signIn();
    expect(chat.choice).toBe(before);
    expect(chat.choices.map((c) => c.value)).toContain('editmamei:inkling');
  });

  it('changes nothing when the sign-in did not finish', async () => {
    answers({
      connect_link: new Error('The sign-in was not finished.'),
      connect_status: status(false),
    });
    await signIn();
    expect(aiSettings.provider).toBe('ollama');
    expect(link.error).toBe('The sign-in was not finished.');
  });

  it('forgets the credits on signing out, and the chat then asks for the sign-in', async () => {
    answers();
    await signIn();
    await vi.waitFor(() => expect(account.left).toBe(250));
    answers({ connect_status: status(false) });
    await signOut();
    expect(account.left).toBeNull();
    expect(account.credits).toBeNull();
    expect(chat.needsSignIn).toBe(true);
    expect(chat.blocker).toContain('Sign in');
  });

  it('does not open a second sign-in while one is waiting, and keeps the first one going', async () => {
    let finish: (v: unknown) => void = () => {};
    answers({ connect_link: new Promise((r) => (finish = r)) });
    const first = signIn();
    await signIn();
    expect(link.linking).toBe(true);
    expect(link.error).toBe('');
    expect(invoke.mock.calls.filter((c) => c[0] === 'connect_link')).toHaveLength(1);
    finish(status(true));
    await first;
    expect(link.linked).toBe(true);
  });

  it('takes the credits left from an answer only while the same person is signed in', async () => {
    answers();
    link.status = status(true);
    const heard = account.listen();
    heard(30);
    expect(account.left).toBe(30);
    await signOut();
    heard(29);
    expect(account.left).toBeNull();
    account.listen()(5);
    expect(account.left).toBe(5);
  });

  it('keeps the newest of two reads, whichever ends last', async () => {
    answers();
    link.status = status(true);
    const late: ((v: unknown) => void)[] = [];
    invoke.mockImplementation(() => new Promise((r) => late.push(r)));
    const both = [account.refresh(), account.refresh()];
    const says = (n: number) => ({
      status: 200,
      body: { credits_left: n, credits },
      credits_left: null,
    });
    late[1](says(20));
    late[0](says(50));
    await Promise.all(both);
    expect(account.left).toBe(20);
    expect(account.loading).toBe(false);
  });

  it('ends a turn the account pays for when its person signs out, and sends nothing for the next one', async () => {
    let answer: (v: unknown) => void = () => {};
    const asked: string[] = [];
    answers();
    const usual = invoke.getMockImplementation()!;
    invoke.mockImplementation((cmd: string, args?: unknown) => {
      if (cmd === 'account_chat') {
        asked.push((args as { id: string }).id);
        return new Promise((r) => (answer = r));
      }
      return usual(cmd, args);
    });
    vi.spyOn(engine, 'ready').mockResolvedValue(undefined as never);
    vi.spyOn(engine, 'checkEditors').mockResolvedValue(undefined as never);
    await signIn();
    const turn = chat.send('Warm this up');
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    // The picker may say something else by now: the turn is still the account's.
    aiSettings.provider = 'ollama';
    await signOut();
    expect(invoke.mock.calls).toContainEqual(['ai_cancel', { id: asked[0] }]);
    // Someone else signs in before the old answer comes, a busy one that would be asked again.
    await signIn();
    answer({ status: 429, body: { error: { code: 'model_busy', wait_ms: 1 } }, credits_left: 3 });
    await turn;
    expect(asked).toHaveLength(1);
    expect(chat.busy).toBe(false);
    expect(account.left).not.toBe(3);
    vi.restoreAllMocks();
  });

  it('sends what waited with the sign-in it was typed under, also when someone signs in right after the look at it', async () => {
    let looks = 0;
    const eras: unknown[] = [];
    let end: () => void = () => {};
    answers();
    const usual = invoke.getMockImplementation()!;
    const done = { status: 200, credits_left: 3, body: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done.' }] } };
    invoke.mockImplementation((cmd: string, args?: unknown) => {
      // For the turn, for the message as it is typed, and to compare the two. Then someone else signs in.
      if (cmd === 'library_era') return Promise.resolve(++looks > 3 ? 8 : 7);
      if (cmd !== 'account_chat') return usual(cmd, args);
      eras.push((args as { era: unknown }).era);
      return eras.length === 1 ? new Promise((r) => (end = () => r(done))) : Promise.reject({ code: 'signed_out', message: 'Your sign-in has ended.' });
    });
    vi.spyOn(engine, 'ready').mockResolvedValue(undefined as never);
    vi.spyOn(engine, 'checkEditors').mockResolvedValue(undefined as never);
    chat.clear();
    link.status = status(true);
    aiSettings.provider = 'editmamei';
    aiSettings.editmameiModel = 'haiku';
    const turn = chat.send('Warm this up');
    await vi.waitFor(() => expect(eras).toHaveLength(1));
    chat.enqueue('Then crop it');
    end();
    await turn;
    await vi.waitFor(() => expect(eras).toEqual([7, 7]));
    await vi.waitFor(() => expect(chat.busy).toBe(false));
    chat.clear();
    vi.restoreAllMocks();
  });

  it('asks for every step of a turn with the sign-in the turn began under', async () => {
    let era = 7;
    let ready: () => void = () => {};
    const eras: unknown[] = [];
    answers();
    const usual = invoke.getMockImplementation()!;
    invoke.mockImplementation((cmd: string, args?: unknown) => {
      if (cmd === 'library_era') return Promise.resolve(era);
      if (cmd !== 'account_chat') return usual(cmd, args);
      eras.push((args as { era: unknown }).era);
      // Busy at first, so it is asked again. Then what Rust says once the turn's sign-in is over.
      return eras.length === 1
        ? Promise.resolve({ status: 429, body: { error: { code: 'model_busy', wait_ms: 1 } }, credits_left: 3 })
        : Promise.reject({ code: 'signed_out', message: 'Your sign-in has ended.' });
    });
    vi.spyOn(engine, 'ready').mockImplementation(() => new Promise<never>((r) => (ready = r as () => void)));
    vi.spyOn(engine, 'checkEditors').mockResolvedValue(undefined as never);
    link.status = status(true);
    aiSettings.provider = 'editmamei';
    aiSettings.editmameiModel = 'inkling';
    const turn = chat.send('Warm this up');
    await vi.waitFor(() => expect(invoke.mock.calls.map((c) => c[0])).toContain('library_era'));
    // Someone else signs in while the engine starts, and this window has not heard of it.
    era = 8;
    ready();
    await turn;
    expect(eras).toEqual([7, 7]);
    expect(chat.busy).toBe(false);
    expect(JSON.stringify(chat.messages.at(-1))).toContain(SIGNED_OUT_TEXT);
    vi.restoreAllMocks();
  });

  it('keeps a message that waits in the queue from going out by itself for the next person', async () => {
    const asked: { body: string; answer: (v: unknown) => void }[] = [];
    answers();
    const usual = invoke.getMockImplementation()!;
    invoke.mockImplementation((cmd: string, args?: unknown) => {
      if (cmd !== 'account_chat') return usual(cmd, args);
      return new Promise((answer) => asked.push({ body: JSON.stringify(args), answer }));
    });
    const done = { status: 200, credits_left: 3, body: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done.' }] } };
    vi.spyOn(engine, 'ready').mockResolvedValue(undefined as never);
    vi.spyOn(engine, 'checkEditors').mockResolvedValue(undefined as never);
    chat.clear();
    await signIn();
    aiSettings.provider = 'editmamei';
    aiSettings.editmameiModel = 'haiku';
    const first = chat.send('Warm this up');
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    const typed = chat.enqueue('Then crop it')!;
    // "Send now", and the person signs out before the turn has stopped.
    chat.steer(typed);
    await signOut();
    asked[0]!.answer(done);
    await first;
    await signIn();
    const theirs = chat.send('Brighten mine');
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    chat.enqueue('And sharpen it');
    asked[1]!.answer(done);
    await theirs;
    // Their own goes out by itself. The one before's stays, for whoever wants it.
    await vi.waitFor(() => expect(asked).toHaveLength(3));
    expect(asked[2]!.body).toContain('And sharpen it');
    asked[2]!.answer(done);
    await vi.waitFor(() => expect(chat.busy).toBe(false));
    await new Promise((r) => setTimeout(r));
    expect(asked).toHaveLength(3);
    for (const a of asked) expect(a.body).not.toContain('Then crop it');
    expect(chat.pending).toMatchObject([{ text: 'Then crop it', held: true }]);
    chat.steer(typed);
    await vi.waitFor(() => expect(asked).toHaveLength(4));
    expect(asked[3]!.body).toContain('Then crop it');
    asked[3]!.answer(done);
    await vi.waitFor(() => expect(chat.busy).toBe(false));
    expect(chat.pending).toEqual([]);
    chat.clear();
    vi.restoreAllMocks();
  });

  describe('with the person\'s own key, whose turns no sign-in stops', () => {
    let asked: { id: string; body: string; end: () => void; cancel: () => void }[];
    const sent = () => asked.map((a) => ['First', 'Second', 'Third'].filter((t) => a.body.includes(t)).at(-1));
    const settle = () => new Promise((r) => setTimeout(r));

    /** A turn that waits for its answer, with a message in the queue. `more`: what else the app answers. */
    const working = async (more: Record<string, unknown> = {}) => {
      asked = [];
      answers({ library_era: 7, ...more });
      const usual = invoke.getMockImplementation()!;
      invoke.mockImplementation((cmd: string, args?: unknown) => {
        if (typeof more[cmd] === 'function') return (more[cmd] as () => Promise<unknown>)();
        const { id } = (args ?? {}) as { id: string };
        if (cmd === 'ai_cancel') asked.find((a) => a.id === id)?.cancel();
        if (cmd !== 'anthropic_chat') return usual(cmd, args);
        const done = { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done.' }] };
        return new Promise((r, no) => asked.push({ id, body: JSON.stringify(args), end: () => r(done), cancel: () => no({ code: 'cancelled', message: 'Stopped.' }) }));
      });
      vi.spyOn(engine, 'ready').mockResolvedValue(undefined as never);
      vi.spyOn(engine, 'checkEditors').mockResolvedValue(undefined as never);
      chat.clear();
      link.status = status(true);
      aiSettings.provider = 'anthropic';
      aiSettings.anthropicChosen = ['claude-x'];
      aiSettings.anthropicModel = 'claude-x';
      chat.keySet = true;
      const turn = chat.send('First');
      await vi.waitFor(() => expect(asked).toHaveLength(1));
      chat.enqueue('Second');
      // Not the turn itself: whoever waits for this would wait for its end.
      return { turn };
    };
    afterEach(async () => {
      for (const a of asked) a.end();
      chat.clear();
      await vi.waitFor(() => expect(chat.busy).toBe(false));
      aiSettings.anthropicChosen = [];
      chat.keySet = false;
      vi.restoreAllMocks();
    });

    it('sends what waits when the same person is signed in all the while', async () => {
      const { turn } = await working();
      asked[0]!.end();
      await turn;
      await vi.waitFor(() => expect(sent()).toEqual(['First', 'Second']));
    });

    it('holds what waits when someone signs in', async () => {
      const { turn } = await working({ anthropic_key_is_set: true });
      await signIn();
      expect(chat.pending).toMatchObject([{ text: 'Second', held: true }]);
      asked[0]!.end();
      await turn;
      await settle();
      expect(sent()).toEqual(['First']);
    });

    it('holds what was typed while a sign-out was under way', async () => {
      let unlink!: () => void;
      const { turn } = await working({ connect_unlink: () => new Promise((r) => (unlink = () => r(status(false)))) });
      const leaving = signOut();
      await vi.waitFor(() => expect(unlink).toBeDefined());
      chat.enqueue('Third');
      expect(chat.pending.map((m) => !!m.held)).toEqual([true, false]);
      unlink();
      await leaving;
      expect(chat.pending.map((m) => !!m.held)).toEqual([true, true]);
      asked[0]!.end();
      await turn;
      await settle();
      expect(sent()).toEqual(['First']);
    });

    it('holds what the one before typed when this window has not heard of the new sign-in', async () => {
      let era = 7;
      const { turn } = await working({ library_era: () => Promise.resolve(era) });
      era = 8;
      chat.enqueue('Third');
      asked[0]!.end();
      await turn;
      // The one that was typed since goes, and with its own sign-in.
      await vi.waitFor(() => expect(sent()).toEqual(['First', 'Third']));
      expect(chat.pending).toMatchObject([{ text: 'Second', held: true }]);
    });

    it.each([false, true])('stops the turn and sends one of the one before when the person says so (held already: %s)', async (held) => {
      let era = 7;
      const { turn } = await working({ library_era: () => Promise.resolve(era) });
      era = 8;
      if (held) chat.holdQueue();
      chat.enqueue('Third');
      chat.steer(chat.pending[0]!.id);
      await turn;
      await vi.waitFor(() => expect(sent()).toEqual(['First', 'Second']));
    });

    it('sends one of the one before at once when the person says so, unless that sign-in is over by then too', async () => {
      let era = 7;
      const { turn } = await working({ library_era: () => Promise.resolve(era) });
      const id = chat.pending[0]!.id;
      era = 8;
      chat.steer(id);
      era = 9;
      chat.enqueue('Third');
      await turn;
      await settle();
      expect(sent()).toEqual(['First']);
      // The turn was stopped, so nothing else goes by itself either.
      expect(chat.pending).toMatchObject([{ text: 'Second', held: true }, { text: 'Third' }]);
      chat.steer(id);
      await vi.waitFor(() => expect(sent()).toEqual(['First', 'Second']));
    });
  });

  it('gives Inkling the small tools, and Claude Haiku and GPT-6 Luna the full ones, all with the tighter limits', () => {
    link.status = status(true);
    aiSettings.provider = 'editmamei';
    aiSettings.editmameiModel = 'inkling';
    expect([chat.usingOpenModel, chat.metered]).toEqual([true, true]);
    for (const model of ['haiku', 'luna'] as const) {
      aiSettings.editmameiModel = model;
      expect([chat.usingOpenModel, chat.metered]).toEqual([false, true]);
    }
    aiSettings.editmameiModel = 'inkling';
    aiSettings.provider = 'ollama';
    expect([chat.usingOpenModel, chat.metered]).toEqual([false, false]);
  });

  it('drops credits that arrive after a sign-out', async () => {
    let arrive: (v: unknown) => void = () => {};
    answers();
    link.status = status(true);
    invoke.mockImplementationOnce(() => new Promise((r) => (arrive = r)));
    const reading = account.refresh();
    await signOut();
    arrive({ status: 200, body: { credits_left: 9, credits }, credits_left: null });
    await reading;
    expect(account.left).toBeNull();
  });
});
