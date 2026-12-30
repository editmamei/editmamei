import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const smallOf = vi.fn(async (_: Blob): Promise<string | null> => 'data:made');
vi.mock('../src/lib/chat/attachments', () => ({ smallOf: (b: Blob) => smallOf(b) }));

import { invoke } from '@tauri-apps/api/core';
import { drawnAs, Stored, type StoredPhoto } from '../src/lib/stored.svelte';

const photo = (n: number): StoredPhoto => ({ id: `${n}`, name: `${n}.jpg`, bytes: 1, original: null, added_at: n, small: true, album: null, here: true });
const page = (from: number, to: number, next: string | null) => ({
  storage: true,
  photos: Array.from({ length: to - from }, (_, i) => photo(from + i)),
  next
});
const later = <T>() => {
  let done!: (v: T) => void;
  return { promise: new Promise<T>((r) => (done = r)), done };
};

let stored: Stored;
beforeEach(() => {
  vi.mocked(invoke).mockReset();
  smallOf.mockReset().mockResolvedValue('data:made');
  stored = new Stored();
});

describe('the photos kept in the account', () => {
  it('look at the sign-in again when they do not come, since it may have ended', async () => {
    vi.mocked(invoke).mockImplementation(async (c) => {
      if (c === 'remote_stored') throw new Error('Your sign-in ended.');
      return { linked: false, message: null, old: false };
    });
    await stored.load();
    expect(stored.error).toContain('Your sign-in ended.');
    expect(vi.mocked(invoke).mock.calls.map((c) => c[0])).toEqual(['remote_stored', 'connect_status']);
  });

  it('come a page at a time, each once, though one was added in between', async () => {
    vi.mocked(invoke).mockResolvedValueOnce(page(0, 3, 'a')).mockResolvedValueOnce(page(2, 5, null));
    await stored.load();
    expect(stored.next).toBe('a');
    await stored.more();
    expect(vi.mocked(invoke).mock.calls.map((c) => c[1])).toEqual([{ after: null }, { after: 'a' }]);
    expect(stored.photos.map((p) => p.id)).toEqual(['0', '1', '2', '3', '4']);
    await stored.more();
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('are read again as far as they were shown', async () => {
    vi.mocked(invoke).mockResolvedValueOnce(page(0, 3, 'a')).mockResolvedValueOnce(page(3, 6, 'b'));
    await stored.load();
    await stored.more();
    vi.mocked(invoke).mockResolvedValueOnce(page(1, 4, 'a')).mockResolvedValueOnce(page(4, 7, 'b'));
    await stored.load();
    expect(stored.photos.map((p) => p.id)).toEqual(['1', '2', '3', '4', '5', '6']);
  });

  it('stay on the page when the account is not reached', async () => {
    vi.mocked(invoke).mockResolvedValueOnce(page(0, 3, null));
    await stored.load();
    vi.mocked(invoke).mockRejectedValueOnce(new Error('Editmamei Connect could not be reached.'));
    await stored.load();
    expect(stored.photos).toHaveLength(3);
    expect(stored.error).toContain('could not be reached');
    expect(stored.loading).toBe(false);
  });

  it('are never those of the account before', async () => {
    const slow = later<ReturnType<typeof page>>();
    vi.mocked(invoke).mockReturnValueOnce(slow.promise);
    const reading = stored.load();
    stored.clear();
    slow.done(page(0, 3, null));
    await reading;
    expect(stored.photos).toEqual([]);
  });

  it('are read again when they are cleared while the page shows them, as a sign-in there does', async () => {
    const slow = later<ReturnType<typeof page>>();
    vi.mocked(invoke).mockReturnValueOnce(slow.promise).mockResolvedValueOnce(page(5, 7, null));
    stored.shown = true;
    const reading = stored.load();
    stored.clear();
    slow.done(page(0, 3, null));
    await reading;
    await vi.waitFor(() => expect(stored.photos.map((p) => p.id)).toEqual(['5', '6']));
    expect(stored.storage).toBe(true);
  });

  it('are not asked for by clearing them while no page shows them', () => {
    stored.clear();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('show their small pictures, a few asked for at a time and each once', async () => {
    const asked: { id: string; done: (v: string) => void }[] = [];
    vi.mocked(invoke).mockImplementation((_, args) => {
      const l = later<string>();
      asked.push({ id: (args as { id: string }).id, done: l.done });
      return l.promise;
    });
    const all = Array.from({ length: 10 }, (_, i) => stored.picture(photo(i)));
    void stored.picture(photo(0));
    await vi.waitFor(() => expect(asked).toHaveLength(6));
    for (let i = 0; i < 10; i++) {
      await vi.waitFor(() => expect(asked.length).toBeGreaterThan(i));
      expect(asked.length).toBeLessThanOrEqual(i + 6);
      asked[i]!.done(`data:${asked[i]!.id}`);
    }
    expect(await Promise.all(all)).toEqual(all.map((_, i) => `data:${i}`));
  });

  it('ask again for a picture that did not come', async () => {
    vi.mocked(invoke).mockRejectedValueOnce(new Error('no')).mockResolvedValueOnce('data:x');
    expect(await stored.picture(photo(1))).toBeNull();
    expect(await stored.picture(photo(1))).toBe('data:x');
  });

  describe('without a small picture in the account', () => {
    const bare = (n: number, more: Partial<StoredPhoto> = {}): StoredPhoto => ({ ...photo(n), small: false, ...more });
    const calls = () => vi.mocked(invoke).mock.calls.map(([c, a]) => `${c} ${(a as { id: string }).id}`);
    beforeEach(() => {
      stored.shown = true;
      vi.mocked(invoke).mockImplementation(async (c) => (c === 'remote_stored_whole' ? new ArrayBuffer(3) : undefined));
    });

    it('get one from the whole photo, one after the other, which the account keeps', async () => {
      expect(await Promise.all([stored.picture(bare(1)), stored.picture(bare(2)), stored.picture(bare(1))])).toEqual(['data:made', 'data:made', 'data:made']);
      expect(calls()).toEqual(['remote_stored_whole 1', 'remote_stored_draw 1', 'remote_stored_whole 2', 'remote_stored_draw 2']);
      expect(invoke).toHaveBeenCalledWith('remote_stored_draw', { id: '1', picture: 'data:made' });
      expect(smallOf.mock.calls[0]![0].type).toBe('image/jpeg');
    });

    it('show it, and go on with the next, when it did not reach the account', async () => {
      vi.mocked(invoke).mockImplementation(async (c) => {
        if (c === 'remote_stored_draw') throw new Error('no');
        return new ArrayBuffer(3);
      });
      expect(await Promise.all([1, 2].map((n) => stored.picture(bare(n))))).toEqual(['data:made', 'data:made']);
    });

    it('are not fetched for an account that takes no pictures, until the account may be another', async () => {
      vi.mocked(invoke).mockImplementation(async (c) => {
        if (c === 'remote_stored_draw') return false;
        return c === 'remote_stored_whole' ? new ArrayBuffer(3) : page(0, 0, null);
      });
      expect(await Promise.all([1, 2, 3].map((n) => stored.picture(bare(n))))).toEqual(['data:made', null, null]);
      expect(await stored.picture(bare(2))).toBeNull();
      expect(calls()).toEqual(['remote_stored_whole 1', 'remote_stored_draw 1']);
      stored.clear();
      expect(await stored.picture(bare(2))).toBe('data:made');
    });

    it('show the one of the account once it has one, also where none could be drawn', async () => {
      smallOf.mockResolvedValue(null);
      expect(await stored.picture(bare(1))).toBeNull();
      vi.mocked(invoke).mockResolvedValue('data:theirs');
      expect(await stored.picture(photo(1))).toBe('data:theirs');
    });

    it('are not fetched for the account that came after while the page stays open', async () => {
      const slow = later<ArrayBuffer>();
      vi.mocked(invoke).mockImplementation(async (c) => (c === 'remote_stored_whole' ? slow.promise : page(0, 0, null)));
      const both = [stored.picture(bare(1)), stored.picture(bare(2))];
      await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
      stored.clear();
      slow.done(new ArrayBuffer(3));
      await Promise.all(both);
      expect(vi.mocked(invoke).mock.calls.map(([c]) => c)).toEqual(['remote_stored_whole', 'remote_stored']);
    });

    it('are fetched once when they cannot be drawn, and again after the account was not reached', async () => {
      smallOf.mockResolvedValue(null);
      expect([await stored.picture(bare(1)), await stored.picture(bare(1))]).toEqual([null, null]);
      expect(calls()).toEqual(['remote_stored_whole 1']);
      vi.mocked(invoke).mockRejectedValueOnce(new Error('no'));
      smallOf.mockResolvedValue('data:made');
      expect([await stored.picture(bare(2)), await stored.picture(bare(2))]).toEqual([null, 'data:made']);
    });

    it('are not fetched once the page is left, and give nothing to the account that came after', async () => {
      stored.shown = false;
      expect(await stored.picture(bare(1))).toBeNull();
      expect(invoke).not.toHaveBeenCalled();
      const slow = later<ArrayBuffer>();
      vi.mocked(invoke).mockReturnValueOnce(slow.promise);
      stored.shown = true;
      const [one, two] = [stored.picture(bare(1)), stored.picture(bare(2))];
      await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
      stored.shown = false;
      stored.clear();
      slow.done(new ArrayBuffer(3));
      await Promise.all([one, two]);
      expect(calls()).toEqual(['remote_stored_whole 1']);
    });

    it('are left alone when they are large, or of a kind that is not drawn here', () => {
      expect(stored.pictured(bare(1))).toBe(true);
      expect(stored.pictured(bare(1, { bytes: 40_000_001 }))).toBe(false);
      expect(stored.pictured(bare(1, { name: 'a.psd' }))).toBe(false);
      expect(stored.pictured(photo(1))).toBe(true);
    });

    it('are drawn from a HEIC on a Mac only', () => {
      const [mac, windows] = ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'];
      expect([drawnAs('a.HEIC', mac), drawnAs('a.HEIC', windows), drawnAs('a.JPG', windows), drawnAs('heic', mac)]).toEqual(['image/heic', null, 'image/jpeg', null]);
    });
  });
});
