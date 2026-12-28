import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { invoke } from '@tauri-apps/api/core';
import { Stored, type StoredPhoto } from '../src/lib/stored.svelte';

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
  stored = new Stored();
});

describe('the photos kept in the account', () => {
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
    const all = Array.from({ length: 10 }, (_, i) => stored.picture(`${i}`));
    void stored.picture('0');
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
    expect(await stored.picture('1')).toBeNull();
    expect(await stored.picture('1')).toBe('data:x');
  });
});
