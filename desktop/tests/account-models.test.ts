// The models of Editmamei AI as the service lists them: what the app takes from the list, when it asks for it, and what the chat does
// when a model comes, goes or can't be looked up.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn(async (_cmd: string, _args?: unknown): Promise<unknown> => null);
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (cmd: string, args?: unknown) => invoke(cmd, args)
}));

import { accountModels } from '../src/lib/account-models.svelte';
import { tauriAccountIO } from '../src/lib/account.svelte';
import { isAccountModelId, readMenu } from '../src/lib/chat/account-models';
import { MODEL_GONE_TEXT } from '../src/lib/chat/account-ai';
import { chat } from '../src/lib/chat/chat.svelte';
import { aiSettings } from '../src/lib/chat/settings.svelte';
import { connectLinkState as link } from '../src/lib/connect-state.svelte';
import { engine } from '../src/lib/engine.svelte';
import { LIST, MENU, MODELS } from './account-list';

const changed = (id: string, more: object) => ({ ...LIST, data: LIST.data.map((m) => (m.id === id ? { ...m, ...more } : m)) });
const ids = (raw: unknown) => readMenu(raw)?.models.map((m) => m.id);

describe('reading the list', () => {
  it('takes the models in their order, and the one to start on', () => {
    expect(MENU.start).toBe('haiku');
    expect(MENU.models).toEqual([
      { id: 'inkling', label: 'Inkling', api: 'chat', model: 'editmamei-ai', tools: 'small', maxImages: 4 },
      { id: 'haiku', label: 'Claude Haiku', api: 'messages', model: 'claude-haiku-5-5', tools: 'sorted', maxImages: 100, effort: 'high', context: 200_000 },
      { id: 'luna', label: 'GPT-6 Luna', api: 'responses', model: 'gpt-6-luna', tools: 'sorted', maxImages: 100, effort: 'high' }
    ]);
  });

  it('starts on the first when the one it names is not there', () => {
    expect(readMenu({ ...LIST, start: 'nova' })!.start).toBe('inkling');
    expect(readMenu({ data: [] })).toEqual({ start: null, models: [] });
  });

  it('takes a model this app never heard of, and leaves out one it could not ask', () => {
    const nova = { ...LIST.data[2], id: 'nova', label: 'Nova', model: 'nova-1' };
    expect(readMenu({ ...LIST, data: [...LIST.data, nova] })!.models.at(-1)).toMatchObject({ id: 'nova', label: 'Nova' });
    for (const odd of [
      { api: 'images' },
      { api: 'https://evil.example' },
      { id: 'No Id' },
      { id: 'a'.repeat(29) },
      { id: 'inkling' },
      { label: ' ' },
      { label: 'x'.repeat(81) },
      { label: 'two\nlines' },
      { model: 7 },
      { max_images: -1 },
      { max_images: '9' }
    ])
      expect(ids(changed('haiku', odd)), JSON.stringify(odd)).toEqual(['inkling', 'luna']);
  });

  it('is nothing when the answer is no list', () => {
    for (const odd of [null, 'x', [], {}, { data: 'x' }, { error: {} }]) expect(readMenu(odd)).toBeNull();
    // Nor when this app can read none of it: the last list is worth more.
    expect(readMenu({ data: [{ id: 'nova', api: 'new' }] })).toBeNull();
  });

  it('takes only ids that can stand in a request', () => {
    for (const id of ['a', 'nova_2', 'a'.repeat(28)]) expect(isAccountModelId(id)).toBe(true);
    for (const odd of ['', 'Nova', '2nova', 'nova-2', 'no va', 'nova\n', 'a'.repeat(29), null, 7]) expect(isAccountModelId(odd)).toBe(false);
  });
});

describe('asking for it', () => {
  const KEY = 'editmamei.ai.models.v1';
  const kept = new Map<string, string>();
  let list: unknown;
  const asked = () => invoke.mock.calls.filter((c) => c[0] === 'account_models').length;
  /** A minute has gone by. */
  const later = () => vi.setSystemTime(Date.now() + 60_000);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
    kept.clear();
    list = { status: 200, body: LIST, credits_left: null };
    invoke.mockReset().mockImplementation(async (cmd) => {
      if (cmd === 'connect_status') return { linked: true, message: null };
      if (cmd === 'ollama_list') return [];
      if (cmd !== 'account_models') return null;
      if (list instanceof Error) throw list;
      return list;
    });
    link.status = { linked: true, message: null } as never;
    accountModels.clear();
    accountModels.menu = null;
    chat.clear();
    aiSettings.provider = 'editmamei';
    aiSettings.editmameiModel = 'haiku';
  });
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('asks once for calls that come together, and again only after a minute', async () => {
    await Promise.all([accountModels.refresh(), accountModels.refresh()]);
    vi.setSystemTime(Date.now() + 59_999);
    await accountModels.refresh();
    expect(asked()).toBe(1);
    vi.setSystemTime(Date.now() + 1);
    await accountModels.refresh();
    expect(asked()).toBe(2);
    await accountModels.refresh(true);
    expect(asked()).toBe(3);
  });

  it('asks nothing for someone who is not signed in', async () => {
    link.status = { linked: false, message: null } as never;
    await accountModels.refresh(true);
    expect(asked()).toBe(0);
  });

  it('keeps the last list for when the service cannot be reached, also in the next start of the app', async () => {
    await accountModels.refresh();
    expect(readMenu(JSON.parse(kept.get(KEY)!))).toEqual(MENU);
    for (const none of [new Error('offline'), { status: 503, body: null }, { status: 200, body: { data: 'x' } }, null]) {
      later();
      list = none;
      await accountModels.refresh();
      expect(accountModels.menu).toEqual(MENU);
      expect(chat.blocker).toBe('');
    }
    expect(readMenu(JSON.parse(kept.get(KEY)!))).toEqual(MENU);
    vi.resetModules();
    const next = await import('../src/lib/account-models.svelte');
    expect(next.accountModels.menu).toEqual(MENU);
    kept.set(KEY, '{damaged');
    vi.resetModules();
    expect((await import('../src/lib/account-models.svelte')).accountModels.menu).toBeNull();
  });

  it('with no list ever had, says it is looking, then why it cannot go on, and tries again by itself', async () => {
    expect(chat.blocker).toBe('Looking for your AI...');
    list = new Error('offline');
    await accountModels.refresh();
    expect(chat.blocker).toContain('could not be loaded');
    expect(chat.entries.find((e) => e.kind === 'editmamei')).toMatchObject({ models: [], ok: false });
    list = { status: 200, body: LIST };
    await vi.advanceTimersByTimeAsync(29_999);
    expect(asked()).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(asked()).toBe(2);
    expect(chat.blocker).toBe('');
    await vi.advanceTimersByTimeAsync(300_000);
    expect(asked()).toBe(2);
  });

  /** The next request for the list waits until the returned call answers it. */
  const held = () => {
    let answer: (v: unknown) => void = () => {};
    list = new Promise((r) => (answer = r));
    return answer;
  };

  it('drops an answer that was asked for before someone else signed in, and before the newest request', async () => {
    const other = { status: 200, body: { ...LIST, data: LIST.data.slice(0, 1) } };
    for (const next of [() => accountModels.clear(), () => {}]) {
      const answer = held();
      const old = accountModels.refresh(true);
      next();
      list = { status: 200, body: LIST };
      await accountModels.refresh(true);
      answer(other);
      await old;
      expect(accountModels.menu).toEqual(MENU);
      accountModels.menu = null;
    }
  });

  it('reads the sign-in again when the service says it has ended, and stops asking', async () => {
    const usual = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (cmd, args) => {
      if (cmd === 'account_models') throw { code: 'signed_out', message: 'Your sign-in has ended.' };
      return cmd === 'connect_status' ? { linked: false, message: null } : usual(cmd, args);
    });
    await accountModels.refresh();
    await vi.waitFor(() => expect(link.linked).toBe(false));
    expect(chat.blocker).toContain('Sign in');
    await vi.advanceTimersByTimeAsync(120_000);
    expect(asked()).toBe(1);
  });

  it('adding a provider does not move the chat off its model while the list is not there', async () => {
    list = new Error('offline');
    await chat.chooseIfNone('ollama');
    expect(accountModels.menu).toBeNull();
    expect(chat.choice).toBe('editmamei:haiku');
  });

  it('says so when Editmamei AI offers nothing', async () => {
    list = { status: 200, body: { ...LIST, data: [] } };
    await accountModels.refresh();
    expect(chat.blocker).toContain('has no models right now');
  });

  it('shows how full a chat is by the size the list gives', async () => {
    await accountModels.refresh();
    Object.assign(chat, { contextTokens: 50_000, contextFrom: 'editmamei:haiku' });
    expect(chat.contextMeter?.share).toBeCloseTo(0.25);
    aiSettings.editmameiModel = 'luna';
    Object.assign(chat, { contextFrom: 'editmamei:luna' });
    expect(chat.contextMeter?.share).toBeNull();
  });

  it('a turn keeps the way it works when its model leaves the list meanwhile', async () => {
    await accountModels.refresh();
    aiSettings.editmameiModel = 'inkling';
    engine.status = 'ready';
    vi.spyOn(engine, 'ready').mockResolvedValue(undefined as never);
    vi.spyOn(engine, 'checkEditors').mockResolvedValue(undefined as never);
    const seen: boolean[] = [];
    const usual = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (cmd, args) => {
      if (cmd !== 'account_chat') return usual(cmd, args);
      accountModels.menu = { start: 'haiku', models: [MODELS.haiku] };
      seen.push(chat.usingOpenModel);
      return { status: 200, body: { choices: [{ message: { role: 'assistant', content: 'Done.' }, finish_reason: 'stop' }] }, credits_left: null };
    });
    await chat.send('Warm this up');
    expect(seen).toEqual([true]);
    expect(chat.usingOpenModel).toBe(false);
  });

  it('shows a new model and a new name without an update of the app', async () => {
    await accountModels.refresh();
    later();
    const nova = { ...LIST.data[2], id: 'nova', label: 'Nova', model: 'nova-1' };
    list = { status: 200, body: { ...changed('haiku', { label: 'Claude Haiku 6' }), data: [nova, ...changed('haiku', { label: 'Claude Haiku 6' }).data] } };
    await accountModels.refresh();
    expect(chat.choices.filter((c) => c.provider === 'editmamei').map((c) => c.label)).toEqual(['Nova', 'Inkling', 'Claude Haiku 6', 'GPT-6 Luna']);
    await chat.choose('editmamei:nova');
    expect([chat.choice, chat.choiceValid]).toEqual(['editmamei:nova', true]);
  });

  it('asks the person to pick another when their model was taken away, and never picks for them', async () => {
    await accountModels.refresh();
    aiSettings.editmameiModel = 'luna';
    expect(chat.blocker).toBe('');
    later();
    list = { status: 200, body: { ...LIST, data: LIST.data.slice(0, 2) } };
    await accountModels.refresh();
    expect(chat.blocker).toBe('The model you used is not available any more. Choose another one.');
    expect(chat.choice).toBe('editmamei:luna');
    expect(chat.choices.map((c) => c.value)).not.toContain('editmamei:luna');
  });

  it('ends the turn with the reason and looks again when the service says the model is gone', async () => {
    await accountModels.refresh();
    aiSettings.editmameiModel = 'luna';
    engine.status = 'ready';
    vi.spyOn(engine, 'ready').mockResolvedValue(undefined as never);
    vi.spyOn(engine, 'checkEditors').mockResolvedValue(undefined as never);
    const usual = invoke.getMockImplementation()!;
    invoke.mockImplementation(async (cmd, args) =>
      cmd === 'account_chat' ? { status: 404, body: { error: { code: 'unknown_model', message: 'gone' } }, credits_left: null } : usual(cmd, args)
    );
    list = { status: 200, body: { ...LIST, data: LIST.data.slice(0, 2) } };
    await chat.send('Warm this up');
    expect(JSON.stringify(chat.messages)).toContain(JSON.stringify(MODEL_GONE_TEXT).slice(1, -1));
    await vi.waitFor(() => expect(chat.blocker).toBe('The model you used is not available any more. Choose another one.'));
    expect(asked()).toBe(2);
  });

  it('names the kind of request and the model to Rust, and no address', async () => {
    invoke.mockImplementation(async (cmd) => (cmd === 'library_era' ? 7 : null));
    await tauriAccountIO().chat('1', MODELS.luna, { q: 1 });
    expect(invoke).toHaveBeenLastCalledWith('account_chat', { id: '1', api: 'responses', model: 'luna', body: { q: 1 }, era: 7 });
  });
});
