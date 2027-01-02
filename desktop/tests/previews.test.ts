// What stands in the place of Remote control and Cloud photos for someone who is signed out, and what signing out does to a
// computer that is in the account.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'svelte/server';

const invoke = vi.fn(async (_cmd: string, _args?: unknown): Promise<unknown> => null);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: unknown) => invoke(cmd, args) }));

import Account from '../src/screens/Account.svelte';
import FromConnect from '../src/screens/FromConnect.svelte';
import RemotePage from '../src/screens/Remote.svelte';
import Sidebar from '../src/lib/Sidebar.svelte';
import { account } from '../src/lib/account.svelte';
import { cloudPhotos } from '../src/lib/chat/cloud-photos';
import { connectLinkState as link } from '../src/lib/connect-state.svelte';
import { pro } from '../src/lib/pro.svelte';
import { NEEDS_PRO, PLAN_PREVIEWS, type Included, type PhotoFolder, type RemoteStatus } from '../src/lib/remote';
import { remote } from '../src/lib/remote-state.svelte';
import { edition } from '../src/lib/edition.svelte';
import { engine } from '../src/lib/engine.svelte';
import { signIn, signOut } from '../src/lib/sign-in';
import { signingOut } from '../src/lib/sign-out.svelte';

const NONE: Included = { computer: false, storage: false };
const ALL: Included = { computer: true, storage: true };

const status = (over: Partial<RemoteStatus> = {}): RemoteStatus => ({
  available: true,
  phase: 'off',
  message: null,
  trying: false,
  kept: null,
  computer: 'STUDIO-PC',
  added: null,
  linked: false,
  has_key: over.linked ?? false,
  remote: over.linked ?? false,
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
const wasHere = () => Object.assign(remote, { used: true });
/** The store as a start of the app finds it. */
const fresh = () => Object.assign(remote, { used: false, included: null, planPreviews: PLAN_PREVIEWS, error: '', status: null });

beforeEach(() => {
  invoke.mockReset().mockResolvedValue(null);
  fresh();
  link.status = null;
  link.error = '';
  pro.forget();
  pro.fromAccount = false;
  edition.license = null;
  engine.toolNames = [];
  signingOut.cancel();
  signingOut.problem = '';
});

describe('Remote control for someone who is signed out', () => {
  it('is a preview that asks to sign in, on a computer where the page was before', async () => {
    remote.status = status();
    signed(false);
    await plan(NONE);
    expect(sidebar()).not.toContain('nav-remote');
    wasHere();
    expect(sidebar()).toContain('nav-remote');
    const html = page(RemotePage);
    expect(html).toContain('data-kind="remote"');
    expect(html).toContain('data-testid="account-link"');
    expect(html).toMatch(/It also sees previews of those photos unless you switch that off/);
    expect(html).not.toMatch(/data-testid="remote-(on|switch|folders)"|STUDIO-PC|C:\\Photos/);
  });

  it('is the real page while the computer is in the account, so that it can be turned off', async () => {
    remote.status = status({ linked: true, phase: 'on' });
    wasHere();
    signed(false);
    await plan(NONE);
    expect(sidebar()).toContain('nav-remote');
    const html = page(RemotePage);
    expect(html).toContain('data-testid="remote-off"');
    expect(html).not.toContain('data-testid="preview"');
  });

  it.each(['sign_in', 'starting', 'on'] as const)('is the real page while it turns on for the first time (%s)', (phase) => {
    remote.status = status({ phase });
    signed(false);
    expect(page(RemotePage)).toContain('data-testid="remote-off"');
  });

  it('still says what became of open photos, and that the account may list the computer', () => {
    remote.status = status({ kept: 'One photo was kept as a new file.', message: 'Your account may still list it.' });
    wasHere();
    signed(false);
    const html = page(RemotePage);
    expect(html).toContain('data-testid="preview"');
    expect(html).toContain('One photo was kept as a new file.');
    expect(html).toContain('Your account may still list it.');
  });

  it('is not there in a build without it', async () => {
    remote.status = status({ available: false });
    wasHere();
    remote.planPreviews = true;
    signed(false);
    await plan(NONE);
    expect(sidebar()).not.toContain('nav-remote');
  });

  it('has a picture that cannot be pressed and is not read aloud', () => {
    remote.status = status();
    wasHere();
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

describe('that the page was here', () => {
  const kept = new Map<string, string>();
  beforeEach(() => {
    kept.clear();
    vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v) });
  });
  afterEach(() => vi.unstubAllGlobals());
  /** Another start of the app, with what the last one left. */
  const nextStart = async () => {
    vi.resetModules();
    const again = (await import('../src/lib/remote-state.svelte')).remote;
    const { connectLinkState } = await import('../src/lib/connect-state.svelte');
    connectLinkState.status = { linked: false, message: null } as never;
    again.status = status();
    return again;
  };

  it('is remembered for the next start, from the plan or from a computer in the account', async () => {
    expect((await nextStart()).preview).toBeNull();
    remote.status = status();
    signed(true);
    await plan(ALL);
    expect((await nextStart()).preview).toBe('sign_in');

    kept.clear();
    fresh();
    invoke.mockResolvedValueOnce(status({ linked: true }));
    await remote.refresh();
    expect((await nextStart()).preview).toBe('sign_in');
  });

  it('is not made up for someone who never had it', async () => {
    remote.status = status();
    signed(true);
    await plan(NONE);
    expect(kept.size).toBe(0);
  });
});

describe('after signing in', () => {
  it('the tab stays until the account has answered, and an answer from before the sign-in does not count', async () => {
    remote.status = status();
    wasHere();
    signed(false);
    await plan(NONE);
    signed(true);
    expect(remote.shown).toBe(true);
    await plan(ALL);
    expect(remote.shown).toBe(true);
    await plan(NONE);
    expect(remote.shown).toBe(false);
    expect(sidebar()).not.toContain('nav-remote');
    expect(page(RemotePage)).toContain(NEEDS_PRO);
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

  it('an answer counts also when a newer question got none', async () => {
    remote.status = status();
    signed(true);
    const late: ((v: unknown) => void)[] = [];
    invoke.mockImplementation(() => new Promise((r) => late.push(r)));
    const both = [remote.ask(), remote.ask()];
    late[1](null);
    late[0](ALL);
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
    expect(page(RemotePage)).toContain(NEEDS_PRO);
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
  it('shows a preview and none of the photos in the account', () => {
    remote.status = status({ linked: true, photo_folder: folder('off') });
    signed(false);
    const html = page(FromConnect);
    expect(html).toContain('data-kind="photos"');
    expect(html).not.toMatch(/data-testid="(photos-frame|photo-folder|photo-tabs)"/);
    signed(true);
    expect(page(FromConnect)).toContain('data-testid="photos-frame"');
  });

  it('keeps the card of a folder that is on, so that it can be turned off', () => {
    remote.status = status({ linked: true, photo_folder: folder('on') });
    signed(false);
    expect(page(FromConnect)).toContain('data-testid="photo-folder-off"');
  });

  it('says what went wrong with a folder that is off now', () => {
    remote.status = status({ linked: true, photo_folder: { ...folder('off'), message: 'Windows did not let go of the folder.' } });
    signed(false);
    const html = page(FromConnect);
    expect(html).toContain('Windows did not let go of the folder.');
    expect(html).not.toContain('data-testid="photo-folder"');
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
    await signingOut.start();
    await signingOut.confirm();
    expect(commands()).not.toContain('connect_unlink');
    expect(link.linked).toBe(true);
    expect(link.unlinking).toBe(false);
    // Reading the sign-in again does not take the reason away.
    invoke.mockResolvedValueOnce({ linked: true, message: null });
    await link.refresh();
    expect(page(Account)).toContain('Remote control is still stopping.');
  });

  it('does not say that the computer is still in the account when only its key stayed here', async () => {
    const message = 'This computer is not in your account any more, but its key could not be removed from the system keychain.';
    answers({ remote_forget: () => Promise.reject({ code: 'key_left', message }) });
    expect(await signOut(false, true)).toBe(`You were not signed out. ${message}`);
    expect(commands()).not.toContain('connect_unlink');
    expect(link.linked).toBe(true);
  });

  it('forgets what the chat found in the cloud photos before it begins, and again once it is done', async () => {
    const forget = vi.spyOn(cloudPhotos, 'forget');
    const times: number[] = [];
    answers({
      remote_forget: () => (times.push(forget.mock.calls.length), status()),
      connect_unlink: () => (times.push(forget.mock.calls.length), { linked: false, message: null, pro: null })
    });
    await signOut(false, true);
    expect([...times, forget.mock.calls.length]).toEqual([1, 1, 2]);
    forget.mockRestore();
  });

  it('says what became of open photos, and when the account could not be told', async () => {
    answers({ remote_forget: () => status({ kept: 'One photo was kept as a new file.', message: 'Your account may still list it.' }) });
    await signOut(false, true);
    expect(pro.notice).toBe('One photo was kept as a new file. Your account may still list it.');
  });

  it('does not repeat what became of photos from an earlier time', async () => {
    remote.status = status({ linked: true, kept: 'One photo was kept as a new file.' });
    answers({ remote_forget: () => status({ kept: 'One photo was kept as a new file.' }) });
    await signOut(false, true);
    expect(pro.notice).toBe('');
  });

  it('says that the computer is out when only the sign-out did not work', async () => {
    answers({
      remote_forget: () => status({ kept: 'One photo was kept as a new file.' }),
      connect_unlink: () => Promise.reject({ code: 'error', message: 'The keychain is locked.' })
    });
    await signingOut.start();
    await signingOut.confirm();
    expect(link.linked).toBe(true);
    for (const part of ['This computer is out of the account', 'The keychain is locked.', 'One photo was kept as a new file.'])
      expect(signingOut.problem).toContain(part);
  });

  it('first ends a folder that still waits for the browser, and turns it off when the browser was faster', async () => {
    remote.status = status({ photo_folder: folder('sign_in') });
    const seen: string[] = [];
    let after: PhotoFolder['stage'] = 'off';
    answers({
      remote_folder_off: () => (seen.push('folder_off'), status({ photo_folder: folder('off') })),
      remote_forget: () => (seen.push('forget'), status({ photo_folder: folder(after) }))
    });
    await signOut(false, true);
    expect(seen).toEqual(['folder_off', 'forget']);

    seen.length = 0;
    after = 'on';
    signed(true);
    remote.status = status({ linked: true, photo_folder: folder('off') });
    await signOut(false, true);
    expect(seen).toEqual(['forget', 'folder_off']);
    expect(remote.status?.photo_folder?.stage).toBe('off');
  });

  it('lets nobody sign in while it runs', async () => {
    let done: (v: unknown) => void = () => {};
    answers({ remote_forget: () => new Promise((r) => (done = r)) });
    signed(false);
    link.status = { linked: false, message: null, old: true };
    const leaving = signOut(false, true);
    await signIn();
    expect(commands()).not.toContain('connect_link');
    done(status());
    await leaving;
    expect(commands()).toContain('connect_unlink');
  });
});

describe('the question before signing out', () => {
  const ran = () => commands().filter((c) => c === 'remote_forget' || c === 'connect_unlink');
  beforeEach(() => {
    signed(true);
    remote.status = status({ linked: true });
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'remote_forget') return status();
      if (cmd === 'remote_status') return status({ linked: true });
      if (cmd === 'connect_unlink') return { linked: false, message: null, pro: null };
      return cmd === 'providers_list' || cmd === 'ollama_list' ? [] : null;
    });
  });

  it('offers to delete the key of a computer that is not in the account any more', async () => {
    remote.status = status({ has_key: true });
    await signingOut.start();
    const html = page(Account);
    expect(html).toContain('Also delete this computer');
    expect(html).toContain('Its key is still kept here');
    expect(ran()).toEqual([]);
    await signingOut.confirm();
    expect(ran()).toEqual(['remote_forget', 'connect_unlink']);
    expect(link.linked).toBe(false);
  });

  it('comes up for a computer in an account, with the box ticked, and does nothing by itself', async () => {
    await signingOut.start();
    const html = page(Account);
    expect(html).toContain('data-testid="account-unlink-confirm"');
    expect(/<input[^>]*data-testid="account-computer-too"[^>]*>/.exec(html)?.[0]).toContain('checked');
    expect(ran()).toEqual([]);
    await signingOut.confirm();
    expect(ran()).toEqual(['remote_forget', 'connect_unlink']);
    expect(signingOut.asking).toBe(false);
  });

  it('leaves the computer in the account when the box is not ticked, and ticks it again the next time', async () => {
    await signingOut.start();
    signingOut.computerToo = false;
    signingOut.cancel();
    expect(ran()).toEqual([]);
    await signingOut.start();
    expect(signingOut.computerToo).toBe(true);
    signingOut.computerToo = false;
    await signingOut.confirm();
    expect(ran()).toEqual(['connect_unlink']);
  });

  it('does not come up when nothing but the sign-in goes', async () => {
    remote.status = status();
    await signingOut.start();
    expect(signingOut.asking).toBe(false);
    expect(ran()).toEqual(['connect_unlink']);
  });

  it('comes up for Pro from the sign-in, with no box when the computer is in no account', async () => {
    remote.status = status();
    pro.fromAccount = true;
    await signingOut.start();
    const html = page(Account);
    expect(html).toContain('This turns off Pro on this computer');
    expect(html).not.toContain('data-testid="account-computer-too"');
    await signingOut.confirm();
    expect(ran()).toEqual(['connect_unlink']);
  });

  it('reads first whether the computer is in an account when that is not known yet', async () => {
    remote.status = null;
    await signingOut.start();
    expect(signingOut.asking).toBe(true);
    expect(ran()).toEqual([]);
  });

  it('comes up, and says so, when that cannot be read', async () => {
    remote.status = null;
    invoke.mockRejectedValueOnce(new Error('no answer'));
    await signingOut.start();
    expect(ran()).toEqual([]);
    expect(page(Account)).toContain('could not read whether this computer is in your account');
    await signingOut.confirm();
    expect(ran()).toEqual(['connect_unlink']);
  });

  it('asks once for two quick clicks', async () => {
    remote.status = null;
    await Promise.all([signingOut.start(), signingOut.start()]);
    expect(signingOut.asking).toBe(true);
    expect(ran()).toEqual([]);
  });

  it('comes up for an old sign-in too, and closes when someone signs in', async () => {
    link.status = { linked: false, message: null, old: true };
    await signingOut.start();
    expect(page(Account)).toContain('data-testid="account-computer-too"');
    signed(true);
    expect(signingOut.asking).toBe(false);
    await signingOut.confirm();
    expect(ran()).toEqual([]);
  });

  it('is not for whoever signs in next, and neither is why it did not work', async () => {
    await signingOut.start();
    expect(signingOut.asking).toBe(true);
    // Another person signs in, and someone is signed in all the while.
    account.clear();
    expect(signingOut.asking).toBe(false);
    expect(page(Account)).not.toContain('data-testid="account-unlink-confirm"');
    await signingOut.confirm();
    expect(ran()).toEqual([]);

    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'remote_forget') throw { code: 'error', message: 'Remote control is still stopping.' };
      return null;
    });
    await signingOut.start();
    await signingOut.confirm();
    expect(page(Account)).toContain('Remote control is still stopping.');
    account.clear();
    expect(page(Account)).not.toContain('Remote control is still stopping.');
  });

  it('warns of the restart only for Pro that goes with the sign-in', async () => {
    engine.toolNames = ['status', 'make_graphic', 'make_video', 'make_sound'];
    await signingOut.start();
    expect(edition.toolsLoaded).toBe(true);
    expect(page(Account)).not.toContain('The engine restarts');
    pro.fromAccount = true;
    expect(page(Account)).toContain('The engine restarts');
  });
});
