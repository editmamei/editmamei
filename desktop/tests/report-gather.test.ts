// What a report collects from the running app: each part from its own store, and a report all the same when a part can't
// be read.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn(async (_cmd: string, _args?: unknown): Promise<unknown> => null);
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (cmd: string, args?: unknown) => invoke(cmd, args)
}));

import { chat } from '../src/lib/chat/chat.svelte';
import { aiSettings } from '../src/lib/chat/settings.svelte';
import { accountModels } from '../src/lib/account-models.svelte';
import { MENU } from './account-list';
import { connectLinkState as link } from '../src/lib/connect-state.svelte';
import { edition } from '../src/lib/edition.svelte';
import { engine } from '../src/lib/engine.svelte';
import { noteError } from '../src/lib/report/app-errors';
import { gatherDiagnostics } from '../src/lib/report/gather';

const json = (v: unknown) => ({ code: 0, stdout: JSON.stringify(v), stderr: '' });
const LICENSE = { activated: true, display_key: '****-A1B2C3', status: 'granted', entitled: true, reason: 'granted', last_validated_at: '2027-01-02T03:04:05.000Z' };
const ANSWERS: Record<string, unknown> = {
  status_json: json({ editors: { photoshop: { found: false }, gimp: { found: true } }, clients: [], modules: [], license: LICENSE }),
  config_list: json({ editor: 'auto', default_editor: 'photocraft', offline: false }),
  settings_unreadable: false,
  report_model: 'custom'
};
const app = async () => (await gatherDiagnostics())?.app as Record<string, unknown>;

beforeEach(() => {
  invoke.mockReset().mockImplementation(async (cmd) => (cmd in ANSWERS ? ANSWERS[cmd] : json({})));
  engine.status = 'ready';
  engine.toolNames = ['status', 'my_mindset', 'plan_edit'];
  edition.license = null;
  aiSettings.provider = 'editmamei';
  aiSettings.editmameiModel = 'inkling';
  aiSettings.providerId = '';
  chat.providers = [];
  accountModels.menu = MENU;
  link.status = null;
  link.error = '';
});

describe('a report from the running app', () => {
  it('has an active key beside the Free plan on screen when the Pro tools did not load', async () => {
    const a = await app();
    expect(a.plan).toEqual({
      shown: 'free',
      pro_tools_listed: false,
      pro_module: null,
      license: { key_present: true, status: 'granted', entitled: true, reason: 'granted', last_checked: '2027-01-02' }
    });
    expect(a.settings).toEqual({ offline: false, editor: 'auto', default_editor: 'photocraft' });
    expect(a.chat).toEqual({ ready: null, provider: 'editmamei-ai', model: 'inkling' });
    expect(JSON.stringify(a)).not.toContain('A1B2C3');
  });

  it('shows Pro when the screens do', async () => {
    engine.toolNames = ['status', 'make_graphic'];
    expect((await app()).plan).toMatchObject({ shown: 'pro', pro_tools_listed: true });
  });

  it('says the plan is unknown while the engine starts', async () => {
    engine.status = 'starting';
    expect((await app()).plan).toMatchObject({ shown: 'unknown', pro_tools_listed: null });
  });

  it('does not say the Pro tools are missing when the engine failed to start', async () => {
    engine.status = 'error';
    engine.toolNames = [];
    expect((await app()).plan).toMatchObject({ pro_tools_listed: null });
  });

  it('says the settings file is damaged, not the values the engine stands in for it', async () => {
    invoke.mockImplementation(async (cmd) => (cmd === 'settings_unreadable' ? true : ANSWERS[cmd]));
    expect((await app()).settings).toBe('unreadable');
  });

  it('has neither the address nor the model name of a provider the person added', async () => {
    aiSettings.provider = 'openai-compatible';
    aiSettings.providerId = '0123456789abcdef';
    chat.providers = [
      { id: '0123456789abcdef', name: 'Acme', base_url: 'https://ai.acme-studio.example/v1', model: 'house-model', models: [{ id: 'house-model' }] }
    ] as unknown as typeof chat.providers;
    const a = await app();
    expect(a.chat).toMatchObject({ provider: 'other', model: 'custom' });
    expect(invoke).toHaveBeenCalledWith('report_model', { kind: 'other', model: 'house-model' });
    expect(JSON.stringify(a)).not.toMatch(/acme|house-model/i);

    // With no answer from Rust the name is left out, never passed on.
    invoke.mockImplementation(async (cmd) => {
      if (cmd === 'report_model') throw new Error('no answer');
      return ANSWERS[cmd];
    });
    const unanswered = await app();
    expect(unanswered.chat).toMatchObject({ provider: 'other', model: null });
    expect(JSON.stringify(unanswered)).not.toMatch(/acme|house-model/i);
  });

  it('says whether the chat is ready once the sign-in is known', async () => {
    expect((await app()).chat).toMatchObject({ ready: null });
    link.status = { linked: false, message: null } as never;
    expect((await app()).chat).toMatchObject({ ready: false });
    link.status = { linked: true, message: null } as never;
    expect((await app()).chat).toMatchObject({ ready: true });
  });

  it('leaves out only what the engine says of itself when that has a shape the app does not know', async () => {
    invoke.mockImplementation(async (cmd) => (cmd === 'status_json' ? json({ license: LICENSE }) : ANSWERS[cmd]));
    engine.logs = ['the last line of the log'];
    noteError('the window had an error');
    const a = await app();
    expect(a).toMatchObject({ editors: null, ai_apps: null, plan: { shown: 'free', pro_module: null, license: null }, settings: { editor: 'auto' } });
    expect(a.log).toEqual(['the last line of the log']);
    expect(JSON.stringify(a.errors)).toContain('the window had an error');
  });

  it.each(['status_json', 'report_json', 'config_list', 'settings_unreadable'])('does not wait for an engine that never answers (%s)', async (hung) => {
    vi.useFakeTimers();
    try {
      invoke.mockImplementation(async (cmd) => (cmd === hung ? new Promise(() => {}) : cmd in ANSWERS ? ANSWERS[cmd] : json({ fine: true })));
      engine.logs = ['the last line of the log'];
      let made: Record<string, unknown> | null | undefined;
      void gatherDiagnostics().then((d) => (made = d));
      await vi.advanceTimersByTimeAsync(10_000);
      const a = made?.app as Record<string, unknown>;
      expect(a.log).toEqual(['the last line of the log']);
      expect(a.editors === null).toBe(hung === 'status_json');
      expect(made?.engine === null).toBe(hung === 'report_json');
      expect(a.settings === null).toBe(hung === 'config_list' || hung === 'settings_unreadable');
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is still made when the engine answers nothing', async () => {
    invoke.mockRejectedValue(new Error('no engine'));
    const a = await app();
    expect(a).toMatchObject({ settings: null, editors: null, plan: { shown: 'free', license: null } });
  });
});
