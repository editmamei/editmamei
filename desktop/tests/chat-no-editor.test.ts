// The chat on a computer without a photo editor: nothing goes to a model, and the screen offers the two ways on.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'svelte/server';

const found = { photoshop: false, gimp: false, photocraft: false };
let pin = 'auto';
const getStatus = vi.fn(async () => ({
  editors: { photoshop: { found: found.photoshop }, gimp: { found: found.gimp }, photocraft: { found: found.photocraft } }
}));
const invoke = vi.fn(async (_cmd: string, _args?: unknown): Promise<unknown> => null);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: unknown) => invoke(cmd, args) }));
vi.mock('../src/lib/cli', async (original) => ({
  ...(await original<object>()),
  getStatus: () => getStatus(),
  getSettings: async () => ({ default_editor: 'auto', editor: pin })
}));

const { engine } = await import('../src/lib/engine.svelte');
const { accountModels } = await import('../src/lib/account-models.svelte');
const { chat } = await import('../src/lib/chat/chat.svelte');
const { aiSettings } = await import('../src/lib/chat/settings.svelte');
const { openWebChat } = await import('../src/lib/cli');
const { connectLinkState: link } = await import('../src/lib/connect-state.svelte');
const { missingEditorText, NO_EDITOR_LINE, NO_EDITOR_LINE_LINUX } = await import('../src/lib/guidance');
const { CHAT_ADDRESS } = await import('../src/lib/remote');
const { setup } = await import('../src/lib/setup.svelte');
const { updates } = await import('../src/lib/updates.svelte');
const { default: Chat } = await import('../src/screens/Chat.svelte');
const { MENU } = await import('./account-list');

/** What the engine's `status` says: the editors it has, and those of them it did not find. */
let loaded: { editor: string; loaded: boolean; not_running?: string }[] = [];
const callTool = vi.fn(async () => ({
  content: [],
  structuredContent: { editors: loaded, documents: [], unreachable: [] }
}));
const absent = (editor: string) => ({ editor, loaded: true, not_running: 'absent' });

/** The app after its engine started, before anything was asked about the editors. */
function started() {
  const inside = engine as unknown as Record<string, unknown>;
  inside.client = { callTool, close: async () => {} };
  inside.editorsCheck = null;
  Object.assign(engine, { ping: null, loadedEditors: [], absentEditors: [], photoshopFound: null, gimpFound: null, photocraftFound: null });
  engine.status = 'ready';
  engine.toolNames = ['status', 'open_photo'];
  engine.tools = [{ name: 'status', family: 'help' }, { name: 'open_photo', family: 'photos' }].map((t) => ({
    ...t,
    description: t.name,
    inputSchema: { type: 'object', properties: {} }
  })) as typeof engine.tools;
}

const asked = () => invoke.mock.calls.filter(([cmd]) => cmd === 'account_chat').length;
const screen = () => render(Chat).body;

beforeEach(() => {
  Object.assign(found, { photoshop: false, gimp: false, photocraft: false });
  loaded = [absent('photoshop')];
  pin = 'auto';
  invoke.mockReset().mockImplementation(async (cmd) =>
    cmd === 'account_chat'
      ? { status: 200, body: { choices: [{ message: { role: 'assistant', content: 'Done.' }, finish_reason: 'stop' }] }, credits_left: 3 }
      : null
  );
  getStatus.mockClear();
  link.status = { linked: true, message: null } as never;
  accountModels.menu = MENU;
  aiSettings.provider = 'editmamei';
  aiSettings.editmameiModel = 'haiku';
  chat.clear();
  started();
});
afterEach(() => {
  updates.installing = false;
  chat.clear();
});

describe('without a photo editor', () => {
  it('sends nothing, and says why', async () => {
    await engine.lookForEditor();
    expect(engine.missingEditor).toBe('none');
    expect(chat.blocker).toBe(missingEditorText('none', null));
    await chat.send('Warm this up');
    expect(chat.messages).toEqual([]);
    expect(asked()).toBe(0);
  });

  it('sends nothing for a message that was sent before the app knew', async () => {
    expect([engine.missingEditor, chat.blocker]).toEqual([null, '']);
    await chat.send('Warm this up');
    expect(asked()).toBe(0);
    expect(chat.messages.map((m) => m.role)).toEqual(['user', 'notice']);
    expect(chat.busy).toBe(false);
  });

  it('keeps a panel message and a queued one from starting a turn', async () => {
    await engine.lookForEditor();
    await chat.fromPanel([{ type: 'text', text: 'Do this' }], '');
    chat.steer(chat.enqueue('And this')!);
    expect(asked()).toBe(0);
    expect(chat.pending).toHaveLength(1);
  });

  it('shows both ways on before the sign-in, and again under a conversation', async () => {
    await engine.lookForEditor();
    link.status = { linked: false, message: null } as never;
    let html = screen();
    for (const id of ['chat-no-editor', 'no-editor-gimp', 'no-editor-recheck', 'no-editor-web']) expect(html).toContain(`data-testid="${id}"`);
    expect(html).not.toContain('data-testid="chat-sign-in"');
    chat.messages = [{ role: 'user', text: 'Hello' }];
    html = screen();
    expect(html).toContain('data-testid="chat-no-editor-inline"');
    expect(html).not.toContain('data-testid="chat-blocker-inline"');
  });

  it('names what works on each system', () => {
    expect(missingEditorText('none', null, false)).toBe(NO_EDITOR_LINE);
    expect(missingEditorText('none', null, true)).toBe(NO_EDITOR_LINE_LINUX);
  });

  it('leaves the setup step of the AI to the AI', async () => {
    await engine.lookForEditor();
    expect(setup.steps.find((s) => s.id === 'chat')?.detail).not.toContain('photo editor');
  });

  it('says first that an update is installing', async () => {
    await engine.lookForEditor();
    updates.installing = true;
    expect(chat.blocker).toContain('update is installing');
  });
});

describe('an editor that was installed since', () => {
  it('needs the engine to restart, and sends nothing until then', async () => {
    await engine.lookForEditor();
    found.gimp = true;
    await engine.lookAgain();
    expect(engine.missingEditor).toBe('restart');
    expect(chat.blocker).toContain('GIMP is installed');
    expect(screen()).toContain('data-testid="no-editor-restart"');
    await chat.send('Warm this up');
    expect(asked()).toBe(0);
    loaded = [absent('photoshop'), { editor: 'gimp', loaded: true }];
    await engine.runPing();
    expect([engine.missingEditor, chat.blocker]).toEqual([null, '']);
  });

  it('does not stop the chat while another editor works', async () => {
    Object.assign(found, { photocraft: true, gimp: true });
    loaded = [{ editor: 'photocraft', loaded: true }];
    await engine.runPing();
    expect(engine.awaitingRestart).toBe('GIMP');
    expect(engine.missingEditor).toBeNull();
  });
});

describe('a setting that allows only an editor that is not here', () => {
  it('sends nothing, and leads to the setting', async () => {
    found.photoshop = true;
    pin = 'gimp';
    loaded = [absent('gimp')];
    await engine.runPing();
    expect(engine.missingEditor).toBe('left-out');
    expect(screen()).toContain('data-testid="no-editor-settings"');
    await chat.send('Warm this up');
    expect(asked()).toBe(0);
  });

  it('does not stop the chat when that editor is here', async () => {
    found.gimp = true;
    pin = 'gimp';
    loaded = [{ editor: 'gimp', loaded: true, not_running: 'closed' }];
    await engine.runPing();
    expect(engine.missingEditor).toBeNull();
  });
});

describe('with an editor, or while it is not known', () => {
  it('counts PhotoCraft alone, and names it', async () => {
    found.photocraft = true;
    loaded = [absent('photoshop'), { editor: 'photocraft', loaded: true }];
    await engine.runPing();
    expect([engine.missingEditor, chat.blocker, engine.editor]).toEqual([null, '', 'PhotoCraft']);
    link.status = { linked: false, message: null } as never;
    expect(screen()).toMatch(/Your photos are edited here, in (<!---->)?PhotoCraft/);
    link.status = { linked: true, message: null } as never;
    await chat.send('Warm this up');
    expect(asked()).toBe(1);
  });

  it('does not stop for an editor that is only closed', async () => {
    found.photoshop = true;
    loaded = [{ editor: 'photoshop', loaded: true, not_running: 'closed' }];
    await engine.runPing();
    expect(engine.missingEditor).toBeNull();
  });

  it('believes an editor that answers over a report that missed it', async () => {
    loaded = [{ editor: 'photoshop', loaded: true }];
    await engine.lookForEditor();
    expect(engine.missingEditor).toBeNull();
  });

  it('stays open when the status report fails', async () => {
    getStatus.mockRejectedValueOnce(new Error('no answer'));
    await engine.runPing();
    expect([engine.missingEditor, chat.blocker]).toEqual([null, '']);
  });
});

it('opens the web chat at the address the app shows elsewhere', async () => {
  await openWebChat();
  expect(invoke).toHaveBeenCalledWith('open_web_chat', undefined);
  expect(readFileSync(resolve(__dirname, '../src-tauri/src/upgrade.rs'), 'utf8')).toContain(`WEB_CHAT_URL: &str = "${CHAT_ADDRESS}"`);
});
