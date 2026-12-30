// Photos that go from this computer into the account, one at a time.
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
const smallPicture = vi.fn(async (): Promise<string | null> => null);
vi.mock('../src/lib/chat/attachments', async (original) => ({ ...(await original<object>()), smallPicture: () => smallPicture() }));

import { invoke } from '@tauri-apps/api/core';
import { Adding, adding as shared, takesDrops } from '../src/lib/adding.svelte';
import { cloudPhotos } from '../src/lib/chat/cloud-photos';
import { remote } from '../src/lib/remote-state.svelte';
import { signIn, signOut } from '../src/lib/sign-in';
import { connectLinkState as link } from '../src/lib/connect-state.svelte';
import { stored, type StoredPhoto } from '../src/lib/stored.svelte';

/** The adds that were asked for, each ended by the test. */
let asked: { path: string; done: (id: string) => void; fail: (why: string) => void }[];
let lists: number;
let adding: Adding;

beforeEach(() => {
  asked = [];
  lists = 0;
  adding = new Adding();
  stored.clear();
  smallPicture.mockReset().mockResolvedValue(null);
  vi.mocked(invoke).mockReset().mockImplementation((command, args) => {
    if (command === 'remote_stored') lists++;
    if (command !== 'remote_stored_add') return Promise.resolve({ storage: true, photos: [], next: null });
    return new Promise((done, no) => asked.push({ path: (args as { path: string }).path, done, fail: (why) => no(new Error(why)) }));
  });
});

const until = (n: number) => vi.waitFor(() => expect(asked).toHaveLength(n));

describe('adding photos to the account', () => {
  it('sends one after the other, and reads the list again once at the end', async () => {
    const all = adding.add(['C:\\Photos\\a.jpg', '/Users/sample/b.jpg']);
    await until(1);
    expect([adding.name, adding.done, adding.total]).toEqual(['a.jpg', 0, 2]);
    asked[0]!.done('1');
    await until(2);
    expect([adding.name, adding.done]).toEqual(['b.jpg', 1]);
    expect(lists).toBe(0);
    asked[1]!.done('2');
    await all;
    expect([adding.busy, adding.added, lists]).toEqual([false, 2, 1]);
  });

  it('goes on after one that is refused, and says which and why', async () => {
    const all = adding.add(['/p/a.txt', '/p/b.jpg']);
    await until(1);
    asked[0]!.fail('This is not a photo.');
    await until(2);
    asked[1]!.done('2');
    await all;
    expect(adding.added).toBe(1);
    expect(adding.failed).toEqual([{ name: 'a.txt', why: 'This is not a photo.' }]);
  });

  it('takes more while it is busy, in the same round', async () => {
    const all = adding.add(['/p/a.jpg']);
    await until(1);
    await adding.add(['/p/b.jpg']);
    expect(asked).toHaveLength(1);
    expect(adding.total).toBe(2);
    asked[0]!.done('1');
    await until(2);
    asked[1]!.done('2');
    await all;
    expect(adding.added).toBe(2);
  });

  it('stops after the one that is going', async () => {
    const all = adding.add(['/p/a.jpg', '/p/b.jpg', '/p/c.jpg']);
    await until(1);
    adding.stop();
    expect(adding.total).toBe(1);
    asked[0]!.done('1');
    await all;
    expect(asked).toHaveLength(1);
    expect(adding.added).toBe(1);
  });

  it('sends nothing more, and says nothing, once the person signed out', async () => {
    const all = adding.add(['/p/a.jpg', '/p/b.jpg']);
    await until(1);
    adding.clear();
    const next = adding.add(['/p/of-the-next-account.jpg']);
    await until(2);
    asked[0]!.done('1');
    await all;
    expect(asked.map((a) => a.path)).toEqual(['/p/a.jpg', '/p/of-the-next-account.jpg']);
    expect([adding.name, adding.added, adding.total]).toEqual(['of-the-next-account.jpg', 0, 1]);
    asked[1]!.done('2');
    await next;
    expect(adding.added).toBe(1);
  });

  it('shows the small picture that was made here, and gives it to the account', async () => {
    smallPicture.mockResolvedValue('data:image/jpeg;base64,AAAA');
    const all = adding.add(['/p/a.jpg']);
    await until(1);
    asked[0]!.done('7');
    await all;
    const photo = { id: '7', name: 'a.psd', small: false } as StoredPhoto;
    expect(invoke).toHaveBeenCalledWith('remote_stored_draw', { id: '7', picture: 'data:image/jpeg;base64,AAAA' });
    expect(stored.pictured(photo)).toBe(true);
    expect(await stored.picture(photo)).toBe('data:image/jpeg;base64,AAAA');
    stored.clear();
    expect(stored.pictured(photo)).toBe(false);
  });
});

describe('signing out or in from another page', () => {
  const account = { linked: true, message: null };
  const answering = () =>
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === 'remote_stored_add') return new Promise((done, no) => asked.push({ path: (args as { path: string }).path, done, fail: (why) => no(new Error(why)) }));
      if (command === 'connect_unlink') return Promise.resolve({ linked: false, message: null, pro: null });
      if (command === 'connect_link') return Promise.resolve(account);
      return Promise.resolve(command === 'providers_list' || command === 'ollama_list' ? [] : null);
    });
  beforeEach(() => {
    shared.clear();
    answering();
    link.status = account as typeof link.status;
  });

  it.each([['out', () => signOut()], ['in', () => signIn()]])('ends the adding and forgets what was shown: signing %s', async (_, sign) => {
    stored.photos = [{ id: '1', name: 'a.jpg' } as StoredPhoto];
    const all = shared.add(['/p/a.jpg', '/p/b.jpg']);
    await until(1);
    shared.failed.push({ name: 'c.jpg', why: 'No.' });
    await sign();
    asked[0]!.done('1');
    await all;
    expect(asked).toHaveLength(1);
    expect([shared.busy, shared.total, shared.failed.length]).toEqual([false, 0, 0]);
    expect(stored.photos).toEqual([]);
  });

  /** What the chat says to a photo of the account that signed out. */
  const chatGets = (id: string) =>
    cloudPhotos.run({ id: 'c', name: 'get_cloud_photo', args: { id } }, { signal: new AbortController().signal, editing: true, mayRead: () => {} });
  const chatFinds = () =>
    cloudPhotos.run({ id: 'c', name: 'find_cloud_photos', args: { name: '' } }, { signal: new AbortController().signal, editing: true, mayRead: () => {} });
  const before = '0'.repeat(32);

  it.each([
    ['out', () => signOut(), 'before'],
    ['out', () => signOut(), 'meanwhile'],
    ['in', () => signIn(), 'before']
  ])('makes the chat forget the photos it found: signing %s, found %s', async (way, sign, when) => {
    remote.status = { available: true, linked: true } as never;
    const usual = vi.mocked(invoke).getMockImplementation()!;
    let unlink!: () => void;
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === 'remote_stored') return Promise.resolve({ storage: true, photos: [{ id: before, name: 'a.jpg', bytes: 1, added_at: 1, original: null, album: null }], next: null });
      if (command === 'remote_stored_file') return Promise.resolve('/me/a.jpg');
      if (command === 'connect_unlink' && when === 'meanwhile') return new Promise((r) => (unlink = () => r({ linked: false, message: null, pro: null })));
      return usual(command, args);
    });
    if (when === 'before') {
      await chatFinds();
      expect((await chatGets(before)).isError).toBe(false);
      await sign();
    } else {
      const signing = sign();
      await vi.waitFor(() => expect(unlink).toBeDefined());
      await chatFinds();
      expect((await chatGets(before)).isError).toBe(false);
      unlink();
      await signing;
    }
    if (way === 'out') expect(link.linked).toBe(false);
    link.status = account as typeof link.status;
    expect(await chatGets(before)).toMatchObject({ isError: true, text: expect.stringContaining('Call it first') });
  });
});

describe('dropping photos on the page', () => {
  it('needs storage, and no dialog over the page', () => {
    let open: object | null = null;
    vi.stubGlobal('document', { querySelector: (q: string) => (q === 'dialog[open]' ? open : null) });
    try {
      stored.storage = null;
      expect(takesDrops()).toBe(false);
      stored.storage = true;
      expect(takesDrops()).toBe(true);
      open = {};
      expect(takesDrops()).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
