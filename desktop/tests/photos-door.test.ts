// The app's side of the messages with the Photos page, and the photos that go from this computer into the account.
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'svelte/server';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke, Channel: class {} }));
const smallPicture = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/chat/attachments', async (original) => ({ ...(await original<object>()), smallPicture }));

import CloudPicker from '../src/lib/chat/CloudPicker.svelte';
import { connectLinkState as link } from '../src/lib/connect-state.svelte';
import { addPhotos, askLibrary, endAdding, libraryPage, sentenceOf, whenAdded } from '../src/lib/library';
import { MAY, PhotosDoor, type PhotosHost, type PhotosMode } from '../src/lib/photos-door';
import { remote } from '../src/lib/remote-state.svelte';

const ID = '0123456789abcdef0123456789abcdef';
const later = <T>() => {
  let done!: (v: T) => void;
  return { promise: new Promise<T>((r) => (done = r)), done };
};
/** An error as Rust sends it. */
const refusal = (code: string, message = 'A sentence.') => ({ code, message });

/** What each command answers; a function is called with its arguments. */
let answers: Record<string, unknown>;
let host: { [K in keyof PhotosHost]: ReturnType<typeof vi.fn> };
let sent: { message: Record<string, unknown>; give?: Transferable[] }[];
beforeEach(() => {
  answers = { library_ask: { ok: true }, library_era: 7 };
  invoke.mockReset().mockImplementation(async (cmd: string, args: unknown) => {
    const a = answers[cmd];
    return typeof a === 'function' ? a(args) : a;
  });
  smallPicture.mockReset().mockResolvedValue(null);
  host = { choose: vi.fn(async () => []), open: vi.fn(async () => {}), visit: vi.fn(async () => {}), pick: vi.fn(async () => {}), say: vi.fn(), unsaid: vi.fn(), signedOut: vi.fn() };
  sent = [];
});

/** The page is the part that is looked at, and nothing lies over it. */
const SEEN = { active: true, covered: false };
const door = (mode: PhotosMode = 'manage') => new PhotosDoor(mode, host as unknown as PhotosHost, (message, give) => sent.push({ message, give }));
let n = 0;
/** Asks as the page does. The reply. */
async function ask(d: PhotosDoor, what: unknown, fields: unknown = {}): Promise<Record<string, unknown>> {
  const mine = ++n;
  await d.hear({ photos: 1, n: mine, do: what, with: fields });
  const all = sent.filter((s) => s.message.n === mine);
  expect(all).toHaveLength(1);
  return all[0]!.message.reply as Record<string, unknown>;
}

describe('what the Photos page may ask of the app', () => {
  it('is told first, by the place it is shown in', async () => {
    expect(await ask(door(), 'hello')).toEqual({ ok: true, mode: 'manage', can: MAY.manage });
    expect(await ask(door('pick'), 'hello')).toEqual({ ok: true, mode: 'pick', can: ['summary', 'list', 'small', 'pick'] });
  });

  it('goes to the account with its fields, and the answer comes back as it is', async () => {
    const said = { ok: true, photos: [{ id: ID }] };
    answers.library_ask = said;
    expect(await ask(door(), 'list', { album: ID, limit: 200 })).toEqual(said);
    expect(invoke).toHaveBeenCalledWith('library_ask', { asked: { album: ID, limit: 200, do: 'list' } });
  });

  it('is nothing that is not on its list, however it is named', async () => {
    for (const bad of ['remote_forget', 'library_ask', 'link-create', 'pick', 'constructor', '', 7, null, undefined]) {
      expect(await ask(door(), bad, { id: ID })).toEqual({ ok: false, error: 'bad_request' });
    }
    for (const bad of MAY.manage.filter((m) => !MAY.pick.includes(m))) {
      expect(await ask(door('pick'), bad, { id: ID, ids: [ID] }), bad).toEqual({ ok: false, error: 'bad_request' });
    }
    // The name that was looked at is the one that counts.
    expect(await ask(door(), 'list', { do: 'empty-trash' })).toEqual({ ok: false, error: 'bad_request' });
    for (const bad of [null, 'x', [ID]]) expect(await ask(door(), 'list', bad)).toEqual({ ok: false, error: 'bad_request' });
    expect(invoke).not.toHaveBeenCalled();
    for (const f of [host.choose, host.open, host.visit, host.pick]) expect(f).not.toHaveBeenCalled();
  });

  it('is not a message of another kind', async () => {
    const d = door();
    for (const other of [null, 'x', { n: 1, do: 'hello', with: {} }, { photos: 2, n: 1, do: 'hello', with: {} }, { photos: 1, do: 'hello', with: {} }, { photos: 1, n: 'a', do: 'hello', with: {} }]) {
      await d.hear(other);
    }
    expect(sent).toEqual([]);
    expect(d.open).toBe(false);
  });

  it('gets a picture as bytes, which are handed over and not copied', async () => {
    const bytes = new ArrayBuffer(3);
    answers.library_bytes = bytes;
    expect(await ask(door(), 'small', { id: ID })).toEqual({ ok: true, bytes });
    expect(sent.at(-1)!.give).toEqual([bytes]);
    expect(invoke).toHaveBeenCalledWith('library_bytes', { id: ID, which: 'small' });
    await ask(door(), 'file', { id: ID });
    expect(invoke).toHaveBeenLastCalledWith('library_bytes', { id: ID, which: 'file' });
    expect(await ask(door(), 'file', {})).toEqual({ ok: false, error: 'bad_request' });
    answers.library_set_small = { ok: true };
    expect(await ask(door(), 'set-small', { id: ID, bytes })).toEqual({ ok: true });
    expect(invoke).toHaveBeenLastCalledWith('library_set_small', new Uint8Array(3), { headers: { photo: ID } });
    expect(await ask(door(), 'set-small', { id: ID, bytes: 'x' })).toEqual({ ok: false, error: 'bad_request' });
  });

  it('is told in its own words what went wrong, and the app says the rest', async () => {
    answers.library_ask = () => Promise.reject(refusal('network'));
    expect(await ask(door(), 'summary')).toEqual({ ok: false, error: 'network' });
    expect(host.say).not.toHaveBeenCalled();
    answers.library_save = () => Promise.reject(refusal('error', 'There is no room on the disk.'));
    expect(await ask(door(), 'save', { ids: [ID] })).toEqual({ ok: false, error: 'stopped' });
    expect(host.say).toHaveBeenCalledWith('There is no room on the disk.');
    answers.library_ask = null;
    expect(await ask(door(), 'summary')).toEqual({ ok: false, error: 'try_again' });
  });

  it('hears a plain no where the account command knows a field or value not', async () => {
    answers.library_ask = () => Promise.reject('invalid args `asked` for command `library_ask`: unknown field `newer`');
    expect(await ask(door(), 'list', { newer: 1 })).toEqual({ ok: false, error: 'bad_request' });
    expect(host.say).not.toHaveBeenCalled();
  });

  it('opens one thing at a time in front of the person, and hands on no picture that is too large', async () => {
    const first = later<void>();
    host.open.mockReturnValueOnce(first.promise);
    const d = door();
    const going = ask(d, 'open', { id: ID });
    expect(await ask(d, 'open', { id: ID })).toEqual({ ok: false, error: 'stopped' });
    expect(await ask(d, 'visit', { to: 'links' })).toEqual({ ok: true });
    first.done();
    expect(await going).toEqual({ ok: true });
    expect(await ask(d, 'open', { id: ID })).toEqual({ ok: true });
    expect(host.open).toHaveBeenCalledTimes(2);
    expect(await ask(d, 'set-small', { id: ID, bytes: new ArrayBuffer(256 * 1024 + 1) })).toEqual({ ok: false, error: 'bad_request' });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('has the app look at the sign-in when an answer says that it is over', async () => {
    answers.library_ask = () => Promise.reject(refusal('signed_out'));
    expect(await ask(door(), 'summary')).toEqual({ ok: false, error: 'signed_out' });
    expect(host.signedOut).toHaveBeenCalledOnce();
  });

  it('opens a photo or one of three places, and never an address', async () => {
    expect(await ask(door(), 'open', { id: ID })).toEqual({ ok: true });
    expect(host.open).toHaveBeenCalledWith(ID);
    for (const to of ['edits', 'links', 'sign-in']) expect(await ask(door(), 'visit', { to })).toEqual({ ok: true });
    expect(await ask(door(), 'visit', { to: 'https://example.com' })).toEqual({ ok: false, error: 'bad_request' });
    expect(host.visit).toHaveBeenCalledTimes(3);
    expect(await ask(door('pick'), 'pick', { id: ID })).toEqual({ ok: true });
    expect(host.pick).toHaveBeenCalledWith(ID);
  });
});

describe('adding photos from the page', () => {
  const added = () => invoke.mock.calls.filter(([c]) => c === 'library_add').map(([, a]) => a);

  it('takes the files the person chose, into the open album, and says how far it is', async () => {
    host.choose.mockResolvedValue(['C:\\Photos\\a.jpg', '/Users/sample/b.txt', '/p/c.jpg']);
    answers.library_add = ({ path }: { path: string }) => (path.endsWith('txt') ? { ok: false, error: 'unsupported_file' } : { ok: true, id: ID, already: path === '/p/c.jpg' });
    const d = door();
    await ask(d, 'hello');
    // A name that the page gives counts for nothing.
    expect(await ask(d, 'add', { album: ID, paths: ['/etc/passwd'] })).toEqual({ ok: true, added: 1, already: 1, failed: [{ name: 'b.txt', error: 'unsupported_file' }] });
    expect(added()).toEqual(['C:\\Photos\\a.jpg', '/Users/sample/b.txt', '/p/c.jpg'].map((path) => ({ path, album: ID, era: 7 })));
    expect(sent.filter((s) => s.message.tell === 'adding').map((s) => s.message)).toEqual([0, 1, 2].map((done) => ({ photos: 1, tell: 'adding', done, of: 3 })));
  });

  it('adds nothing when none was chosen', async () => {
    expect(await ask(door(), 'add')).toEqual({ ok: false, error: 'stopped' });
    expect(invoke).not.toHaveBeenCalled();
  });

  it('takes what was dropped on the window once, and only when the page is there to manage photos', async () => {
    answers.library_add = { ok: true, id: ID, already: false };
    const d = door();
    d.dropped(['/p/early.jpg'], SEEN);
    expect(await ask(d, 'add', { dropped: true })).toEqual({ ok: false, error: 'stopped' });
    await ask(d, 'hello');
    // Another part of the page is shown, or a dialog of the app lies over it.
    for (const seen of [{ active: false, covered: false }, { active: true, covered: true }]) {
      expect(d.takesDrops(seen)).toBe(false);
      d.dropped(['/p/elsewhere.jpg'], seen);
    }
    expect(await ask(d, 'add', { dropped: true })).toEqual({ ok: false, error: 'stopped' });
    d.dropped(['/p/a.jpg', '/p/b.jpg'], SEEN);
    expect(sent.at(-1)!.message).toEqual({ photos: 1, tell: 'dropped' });
    expect(await ask(d, 'add', { dropped: true })).toMatchObject({ ok: true, added: 2 });
    expect(await ask(d, 'add', { dropped: true })).toEqual({ ok: false, error: 'stopped' });
    expect(host.choose).not.toHaveBeenCalled();
    const chat = door('pick');
    await ask(chat, 'hello');
    chat.dropped(['/p/c.jpg'], SEEN);
    expect(sent.at(-1)!.message).not.toHaveProperty('tell');
  });

  it('is said by the app when the page is gone before the last one went', async () => {
    const first = later<unknown>();
    answers.library_add = ({ path }: { path: string }) => (path === '/p/a.jpg' ? first.promise : { ok: false, error: 'file_too_large' });
    host.choose.mockResolvedValue(['/p/a.jpg', '/p/b.jpg']);
    const d = door();
    const going = ask(d, 'add');
    await vi.waitFor(() => expect(added()).toHaveLength(1));
    d.leave();
    first.done({ ok: true, id: ID, already: false });
    await going;
    expect(host.unsaid).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^1 of 2 photos were not added to your cloud photos: b\.jpg\. It is over 100 MB/));
    // A page that is there says it itself.
    await ask(door(), 'add');
    expect(host.unsaid).toHaveBeenCalledOnce();
  });

  it('does not begin once it is stopped, and one that fails keeps none of the next from going', async () => {
    const first = later<unknown>();
    answers.library_add = () => first.promise;
    const heard = vi.fn();
    let stop = false;
    const going = addPhotos(['/p/a.jpg'], undefined, () => {});
    const waiting = addPhotos(['/p/b.jpg'], undefined, heard, () => stop);
    const broken = addPhotos(['/p/c.jpg'], undefined, () => {
      throw new Error('The window is gone.');
    });
    await vi.waitFor(() => expect(added()).toHaveLength(1));
    stop = true;
    first.done({ ok: true, id: ID, already: false });
    await going;
    expect(await waiting).toMatchObject({ added: 0, failed: [{ name: 'b.jpg', error: 'stopped' }] });
    expect(heard).not.toHaveBeenCalled();
    await expect(broken).rejects.toThrow('gone');
    expect(await addPhotos(['/p/d.jpg'], undefined, () => {})).toMatchObject({ added: 1 });
  });

  it('gives the account the small picture that can be drawn here, once', async () => {
    smallPicture.mockResolvedValue(`data:image/jpeg;base64,${btoa('abc')}`);
    answers.library_add = { ok: true, id: ID, already: false };
    await addPhotos(['/p/a.jpg'], undefined, () => {});
    expect(invoke).toHaveBeenLastCalledWith('library_set_small', new TextEncoder().encode('abc'), { headers: { photo: ID, era: '7' } });
    invoke.mockClear();
    answers.library_add = { ok: true, id: ID, already: true };
    await addPhotos(['/p/a.jpg'], undefined, () => {});
    expect(invoke).not.toHaveBeenCalledWith('library_set_small', expect.anything(), expect.anything());
  });

  it('sends no more of them once none can go, and says it of each', async () => {
    answers.library_add = { ok: false, error: 'library_full' };
    expect(await addPhotos(['/p/a.jpg', '/p/b.jpg'], undefined, () => {})).toEqual({
      ok: true,
      added: 0,
      already: 0,
      failed: ['a.jpg', 'b.jpg'].map((name) => ({ name, error: 'library_full' }))
    });
    expect(added()).toHaveLength(1);
  });

  it('sends one after the other, also when two pages ask, and tells whoever shows the photos', async () => {
    const first = later<unknown>();
    answers.library_add = ({ path }: { path: string }) => (path === '/p/a.jpg' ? first.promise : { ok: true, id: ID, already: false });
    const heard = vi.fn();
    const stop = whenAdded(heard);
    const both = [addPhotos(['/p/a.jpg'], undefined, () => {}), addPhotos(['/p/b.jpg'], undefined, () => {})];
    await vi.waitFor(() => expect(added()).toHaveLength(1));
    await new Promise((r) => setTimeout(r));
    expect(added()).toHaveLength(1);
    first.done({ ok: true, id: ID, already: false });
    await Promise.all(both);
    expect(added()).toHaveLength(2);
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
    await addPhotos(['/p/b.jpg'], undefined, () => {});
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it('sends nothing to whoever signs in next', async () => {
    const first = later<unknown>();
    smallPicture.mockResolvedValue(`data:image/jpeg;base64,${btoa('abc')}`);
    answers.library_add = () => first.promise;
    const going = addPhotos(['/p/a.jpg', '/p/b.jpg'], undefined, () => {});
    const waiting = addPhotos(['/p/c.jpg'], undefined, () => {});
    await vi.waitFor(() => expect(added()).toHaveLength(1));
    endAdding();
    first.done({ ok: true, id: ID, already: false });
    expect(await going).toMatchObject({ ok: false, error: 'signed_out', added: 1, failed: [{ name: 'b.jpg', error: 'signed_out' }] });
    expect(await waiting).toMatchObject({ ok: false, error: 'signed_out', added: 0 });
    expect(added()).toHaveLength(1);
    expect(invoke).not.toHaveBeenCalledWith('library_set_small', expect.anything(), expect.anything());
  });

  it('sends photos that waited as those of the person who chose them, before the window has heard of another', async () => {
    const first = later<unknown>();
    answers.library_add = ({ path }: { path: string }) => (path === '/p/a.jpg' ? first.promise : { ok: false, error: 'signed_out' });
    const going = addPhotos(['/p/a.jpg'], undefined, () => {});
    const waiting = addPhotos(['/p/b.jpg'], undefined, () => {});
    await vi.waitFor(() => expect(added()).toHaveLength(1));
    answers.library_era = 8;
    first.done({ ok: false, error: 'signed_out' });
    await going;
    expect(await waiting).toMatchObject({ ok: false, error: 'signed_out', added: 0 });
    await addPhotos(['/p/c.jpg'], undefined, () => {});
    expect(added()).toEqual([
      { path: '/p/a.jpg', album: null, era: 7 },
      { path: '/p/b.jpg', album: null, era: 7 },
      { path: '/p/c.jpg', album: null, era: 8 }
    ]);
  });

  it('sends nothing when it cannot be told whose photos they are', async () => {
    answers.library_era = () => Promise.reject(refusal('error'));
    expect(await addPhotos(['/p/a.jpg'], undefined, () => {})).toMatchObject({ ok: true, added: 0, failed: [{ error: 'try_again' }] });
    expect(added()).toEqual([]);
  });
});

describe('getting the page', () => {
  it('shows the last one at once and has the new one the next time, until it is not served any more', async () => {
    const page = (build: string) => ({ contract: 1, build, html: `<p>${build}</p>` });
    answers.library_page = () => Promise.reject(refusal('network', 'No connection.'));
    await expect(libraryPage()).rejects.toMatchObject({ code: 'network' });
    answers.library_page = page('one');
    expect((await libraryPage()).build).toBe('one');
    answers.library_page = page('one and a half');
    // The one that was shown did not work.
    expect((await libraryPage(true)).build).toBe('one and a half');
    answers.library_page = page('two');
    expect((await libraryPage()).build).toBe('one and a half');
    await new Promise((r) => setTimeout(r));
    answers.library_page = () => Promise.reject(refusal('network'));
    expect((await libraryPage()).build).toBe('two');
    answers.library_page = () => Promise.reject(refusal('old_app'));
    expect((await libraryPage()).build).toBe('two');
    await new Promise((r) => setTimeout(r));
    await expect(libraryPage()).rejects.toMatchObject({ code: 'old_app' });
  });
});

describe('the frame of the page', () => {
  const frame = readFileSync(new URL('../src/lib/PhotosFrame.svelte', import.meta.url), 'utf8');

  it('has no origin of the app, no network and only its own window to talk to', () => {
    expect(/<iframe[\s\S]*?sandbox="([^"]*)"/.exec(frame)?.[1]).toBe('allow-scripts allow-forms');
    expect(frame).toContain('{...{ csp: PANEL_CSP }}');
    expect(frame).toContain('buildSrcdoc((await libraryPage(anew)).html)');
    expect(frame).toContain('event.source !== frame.contentWindow) return;');
  });
});

describe('choosing a cloud photo in the chat', () => {
  const picker = () => render(CloudPicker, { props: { onpick: () => {}, onclose: () => {} } }).body;
  const plan = async (storage: boolean) => {
    answers.remote_included = { computer: storage, storage };
    await remote.ask();
  };

  it('asks to sign in, says that the plan has none, or shows the photos', async () => {
    link.status = { linked: false, message: null };
    expect(picker()).toContain('data-testid="account-link"');
    link.status = { linked: true, message: null };
    await plan(false);
    expect(picker()).toContain('does not include photo storage');
    expect(picker()).not.toContain('photos-frame');
    await plan(true);
    expect(picker()).toContain('data-testid="photos-frame"');
  });
});

describe('a word for the page, said by the app', () => {
  it('is a sentence', async () => {
    expect(sentenceOf(refusal('network', 'x'))).toContain('could not be reached');
    expect(sentenceOf(refusal('error', 'Its own sentence.'))).toBe('Its own sentence.');
    answers.library_ask = () => Promise.reject(refusal('error', 'Its own sentence.'));
    await expect(askLibrary('summary')).rejects.toMatchObject({ message: 'Its own sentence.' });
  });
});
