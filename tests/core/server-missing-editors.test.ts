/** Which loaded editors the server says are not on this computer, and how long a call waits to know. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EDITOR_SEARCH_WAIT_MS, EditmameiServer } from '@editmamei/core/server.ts';
import { useSessionLogSandbox } from '../fixtures/session-log-sandbox.ts';

useSessionLogSandbox();

interface Inside {
  session: { connection: unknown };
  gimpBackend?: { detectGimpFn: () => Promise<unknown> };
  isEditorMissing(editor: string): boolean;
  lookedForEditors(): Promise<void>;
}

function server(gimp: { registered: boolean; timedOut?: boolean }, search: () => Promise<void>) {
  const s = new EditmameiServer({
    editors: {
      registerPhotoshop: true,
      registerGimp: gimp.registered,
      gimpInstall: null,
      gimpDetectionTimedOut: gimp.timedOut ?? false,
    },
  }) as unknown as Inside;
  const connection = { missing: false, searches: 0 };
  s.session.connection = {
    isKnownMissing: () => connection.missing,
    searched: () => {
      connection.searches++;
      return search();
    },
  };
  return { s, connection };
}

describe('editors that are loaded but not on this computer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('asks the connection about Photoshop, and knows nothing against PhotoCraft', () => {
    const { s, connection } = server({ registered: false }, async () => {});
    expect(s.isEditorMissing('photoshop')).toBe(false);
    connection.missing = true;
    expect(s.isEditorMissing('photoshop')).toBe(true);
    expect(s.isEditorMissing('photocraft')).toBe(false);
  });

  it('counts GIMP as missing when it was looked for and not found', () => {
    expect(server({ registered: true }, async () => {}).s.isEditorMissing('gimp')).toBe(true);
  });

  it('looks for GIMP again when the first search ran out of time, before it says so', async () => {
    const { s } = server({ registered: true, timedOut: true }, async () => {});
    let end: (found: unknown) => void = () => {};
    s.gimpBackend!.detectGimpFn = () => new Promise((res) => (end = res));
    expect(s.isEditorMissing('gimp')).toBe(false);
    const looked = s.lookedForEditors();
    expect(s.isEditorMissing('gimp')).toBe(false);
    end(null);
    await looked;
    expect(s.isEditorMissing('gimp')).toBe(true);
  });

  it('waits for a search up to its limit, then lets later calls through until it ends', async () => {
    let end: () => void = () => {};
    const { s, connection } = server(
      { registered: false },
      () => new Promise((res) => (end = res))
    );
    let done = false;
    void s.lookedForEditors().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(EDITOR_SEARCH_WAIT_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
    // The search still runs: the next call neither waits nor starts another.
    await s.lookedForEditors();
    expect(connection.searches).toBe(1);
    end();
    await vi.advanceTimersByTimeAsync(0);
    void s.lookedForEditors();
    expect(connection.searches).toBe(2);
  });

  it('does not wait on a search that fails', async () => {
    const { s } = server({ registered: false }, () => Promise.reject(new Error('no')));
    await expect(s.lookedForEditors()).resolves.toBeUndefined();
  });
});
