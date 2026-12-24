// What a report collects from the running app: each part from its own store, and a report all the same when a part can't
// be read.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn(async (_cmd: string, _args?: unknown): Promise<unknown> => null);
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (cmd: string, args?: unknown) => invoke(cmd, args)
}));

import { chat } from '../src/lib/chat/chat.svelte';
import { aiSettings } from '../src/lib/chat/settings.svelte';
import { edition } from '../src/lib/edition.svelte';
import { engine } from '../src/lib/engine.svelte';
import { gatherDiagnostics } from '../src/lib/report/gather';

const json = (v: unknown) => ({ code: 0, stdout: JSON.stringify(v), stderr: '' });
const LICENSE = { activated: true, display_key: '****-A1B2C3', status: 'granted', entitled: true, reason: 'granted', last_validated_at: '2027-01-02T03:04:05.000Z' };
const ANSWERS: Record<string, unknown> = {
  status_json: json({ editors: { photoshop: { found: false }, gimp: { found: true } }, clients: [], modules: [], license: LICENSE }),
  config_list: json({ editor: 'auto', default_editor: 'photocraft', offline: false })
};
const app = async () => (await gatherDiagnostics()).app as Record<string, unknown>;

beforeEach(() => {
  invoke.mockReset().mockImplementation(async (cmd) => ANSWERS[cmd] ?? json({}));
  engine.status = 'ready';
  engine.toolNames = ['status', 'my_mindset', 'plan_edit'];
  edition.license = null;
  aiSettings.provider = 'editmamei';
  aiSettings.editmameiModel = 'inkling';
  chat.workMode = 'plan';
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
    expect(a.chat).toMatchObject({ provider: 'editmamei-ai', model: 'inkling', mode: 'plan' });
    expect(JSON.stringify(a)).not.toContain('A1B2C3');
  });

  it('shows Pro when the screens do', async () => {
    engine.toolNames = ['status', 'make_graphic'];
    expect((await app()).plan).toMatchObject({ shown: 'pro', pro_tools_listed: true });
  });

  it('says the plan is unknown while the engine starts', async () => {
    engine.status = 'starting';
    expect((await app()).plan).toMatchObject({ shown: 'unknown' });
  });

  it('is still made when the engine answers nothing', async () => {
    invoke.mockRejectedValue(new Error('no engine'));
    const a = await app();
    expect(a).toMatchObject({ settings: null, editors: null, plan: { shown: 'free', license: null } });
  });
});
