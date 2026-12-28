// What stands in the place of Remote control and Cloud photos for someone who is signed out, and what signing out does to a
// computer that is in the account.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'svelte/server';

const invoke = vi.fn(async (_cmd: string, _args?: unknown): Promise<unknown> => null);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: unknown) => invoke(cmd, args) }));

import Account from '../src/screens/Account.svelte';
import FromConnect from '../src/screens/FromConnect.svelte';
import RemotePage from '../src/screens/Remote.svelte';
import Sidebar from '../src/lib/Sidebar.svelte';
import { connectLinkState as link } from '../src/lib/connect-state.svelte';
import { pro } from '../src/lib/pro.svelte';
import { PLAN_PREVIEWS, type Included, type PhotoFolder, type RemoteStatus } from '../src/lib/remote';
import { remote } from '../src/lib/remote-state.svelte';
import { signOut } from '../src/lib/sign-in';
import { stored } from '../src/lib/stored.svelte';

const NONE: Included = { computer: false, storage: false };
const ALL: Included = { computer: true, storage: true };

const status = (over: Partial<RemoteStatus> = {}): RemoteStatus => ({
  available: true,
  phase: 'off',
  message: null,
  kept: null,
  computer: 'STUDIO-PC',
  linked: false,
  folders: ['C:\\Photos'],
  output: 'C:\\Done',
  whole_home: null,
  allow: { preview: true, edit: true, save: true, receive: false, send: false },
  editor: 'photocraft',
  open_too: true,
  has_photoshop: true,
  at_login: false,
  current: null,
  activity: [],
  photo_folder: null,
  ...over
});
const folder = (stage: PhotoFolder['stage']): PhotoFolder => ({
  stage,
  folder: 'C:\\Users\\sample\\Pictures\\Editmamei',
  message: null,
  photos: 2,
  question: null,
  found: null,
  left: [],
  left_count: 0,
  rev: 1,
  at_login: false
});

const signed = (linked: boolean) => (link.status = { linked, message: null } as never);
const plan = async (has: Included | null) => {
  invoke.mockResolvedValueOnce(has);
  await remote.ask();
};
const page = (c: unknown) => render(c as typeof Account).body;
const sidebar = () => render(Sidebar, { props: { current: 'home', onselect: () => {} } }).body;
const commands = () => invoke.mock.calls.map((c) => c[0]);
/** The store as a start of the app finds it. */
const fresh = () => Object.assign(remote, { used: false, included: null, planPreviews: PLAN_PREVIEWS, error: '', status: null });

beforeEach(() => {
  invoke.mockReset().mockResolvedValue(null);
  fresh();
  stored.clear();
  link.status = null;
  link.error = '';
  pro.forget();
  pro.fromAccount = false;
});

describe('Remote control for someone who is signed out', () => {
  it('is a preview that asks to sign in, on a computer where the page was before', async () => {
    remote.status = status();
    signed(false);
    await plan(NONE);
    expect(sidebar()).not.toContain('nav-remote');
    remote.remember();
    expect(sidebar()).toContain('nav-remote');
    const html = page(RemotePage);
    expect(html).toContain('data-kind="remote"');
    expect(html).toContain('data-testid="account-link"');
    expect(html).not.toMatch(/data-testid="remote-(on|switch|folders)"|STUDIO-PC|C:\\Photos/);
  });

  it('is the real page while the computer is in the account, so that it can be turned off', async () => {
    remote.status = status({ linked: true, phase: 'on' });
    remote.remember();
    signed(false);
    await plan(NONE);
    expect(sidebar()).toContain('nav-remote');
    const html = page(RemotePage);
    expect(html).toContain('data-testid="remote-off"');
    expect(html).not.toContain('data-testid="preview"');
  });

  it('is not there in a build without it', async () => {
    remote.status = status({ available: false });
    remote.remember();
    remote.planPreviews = true;
    signed(false);
    await plan(NONE);
    expect(sidebar()).not.toContain('nav-remote');
  });

  it('has a picture that cannot be pressed and is not read aloud', () => {
    remote.status = status();
    remote.remember();
    signed(false);
    for (const c of [RemotePage, FromConnect]) {
      const html = page(c);
      const at = html.indexOf('data-testid="preview-picture"');
      const tag = html.slice(html.lastIndexOf('<div', at), html.indexOf('>', at));
      expect(tag).toContain('aria-hidden="true"');
      expect(tag).toContain('inert');
      const picture = html.slice(at, html.indexOf('<section', at));
      expect(picture).not.toMatch(/<button|<a |<input|<img/);
    }
  });
});

describe('after signing in', () => {
  it('the tab stays until the account has answered, and an answer from before the sign-in does not count', async () => {
    remote.status = status();
    remote.remember();
    signed(false);
    await plan(NONE);
    signed(true);
    expect(remote.shown).toBe(true);
    await plan(ALL);
    expect(remote.shown).toBe(true);
    await plan(NONE);
    expect(remote.shown).toBe(false);
    expect(sidebar()).not.toContain('nav-remote');
    expect(page(RemotePage)).toContain('Your plan does not include Remote control.');
    expect(page(RemotePage)).not.toContain('data-testid="see-plans"');
  });

  it('the newest answer counts, whichever comes last', async () => {
    remote.status = status();
    signed(true);
    const late: ((v: unknown) => void)[] = [];
    invoke.mockImplementation(() => new Promise((r) => late.push(r)));
    const both = [remote.ask(), remote.ask()];
    late[1](ALL);
    late[0](NONE);
    await Promise.all(both);
    expect(remote.shown).toBe(true);
  });
});

describe('previews of what the plan lacks', () => {
  it('are off', () => expect(PLAN_PREVIEWS).toBe(false));

  it('lead to the plans, and leave the rest of Cloud photos as it is', async () => {
    remote.status = status();
    remote.planPreviews = true;
    signed(true);
    await plan(NONE);
    expect(sidebar()).toContain('nav-remote');
    expect(page(RemotePage)).toContain('data-testid="see-plans"');
    const photos = page(FromConnect);
    expect(photos).toContain('data-testid="see-plans"');
    expect(photos).toContain('data-testid="connect-refresh"');
    await plan(ALL);
    expect(page(RemotePage)).not.toContain('data-testid="preview"');
    expect(page(FromConnect)).not.toContain('data-testid="preview"');
  });

  it('do not come up for a plan that could not be asked about', async () => {
    remote.status = status();
    remote.planPreviews = true;
    signed(true);
    await plan(null);
    expect(remote.preview).toBeNull();
    expect(remote.storagePreview).toBe(false);
  });
});

describe('Cloud photos for someone who is signed out', () => {
  const photo = { id: 'a1', name: 'harbor.jpg', bytes: 5, added_at: 1, original: null, small: false, here: true, album: null };

  it('shows a preview and none of the photos in the account', () => {
    remote.status = status({ linked: true, photo_folder: folder('off') });
    signed(false);
    Object.assign(stored, { photos: [photo], storage: true });
    const html = page(FromConnect);
    expect(html).toContain('data-kind="photos"');
    expect(html).not.toMatch(/harbor\.jpg|data-testid="photo-folder"/);
    signed(true);
    expect(page(FromConnect)).toContain('harbor.jpg');
  });

  it('keeps the card of a folder that is on, so that it can be turned off', () => {
    remote.status = status({ linked: true, photo_folder: folder('on') });
    signed(false);
    expect(page(FromConnect)).toContain('data-testid="photo-folder-off"');
  });
});

describe('signing out of an account that has this computer', () => {
  const answers = (over: Record<string, () => unknown> = {}) =>
    invoke.mockImplementation(async (cmd: string) => {
      if (over[cmd]) return over[cmd]();
      if (cmd === 'remote_forget') return status();
      if (cmd === 'connect_unlink') return { linked: false, message: null, pro: null };
      return cmd === 'providers_list' || cmd === 'ollama_list' ? [] : null;
    });
  beforeEach(() => {
    signed(true);
    remote.status = status({ linked: true, phase: 'on' });
  });

  it('takes the computer out first when the person says so', async () => {
    answers();
    await signOut(false, true);
    const ran = commands().filter((c) => c === 'remote_forget' || c === 'connect_unlink');
    expect(ran).toEqual(['remote_forget', 'connect_unlink']);
    expect(link.linked).toBe(false);
    expect(remote.status?.linked).toBe(false);
  });

  it('leaves the computer in it otherwise', async () => {
    answers();
    await signOut();
    expect(commands()).not.toContain('remote_forget');
    expect(link.linked).toBe(false);
    expect(remote.shown).toBe(true);
  });

  it('signs nobody out when the computer could not be taken out, and says why', async () => {
    answers({ remote_forget: () => Promise.reject({ code: 'error', message: 'Remote control is still stopping.' }) });
    await signOut(false, true);
    expect(commands()).not.toContain('connect_unlink');
    expect(link.linked).toBe(true);
    expect(link.unlinking).toBe(false);
    expect(page(Account)).toContain('Remote control is still stopping.');
  });

  it('says so when the account could not be told', async () => {
    answers({ remote_forget: () => status({ message: 'Your account may still list it.' }) });
    await signOut(false, true);
    expect(pro.notice).toBe('Your account may still list it.');
  });

  it('is never what a sign-in that ran out does', async () => {
    answers({ connect_status: () => ({ linked: false, message: 'Sign in once more.' }) });
    await link.refresh();
    expect(link.linked).toBe(false);
    expect(commands()).not.toContain('remote_forget');
    expect(remote.status?.linked).toBe(true);
  });
});
