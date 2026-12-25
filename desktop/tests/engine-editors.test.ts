// "Check again" on Home: it looks for the editors and asks the engine, and never restarts the engine by itself, which
// would close photos that are open in it.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const found = { photoshop: false, gimp: false, photocraft: true };
const getStatus = vi.fn(async () => ({
  editors: { photoshop: { found: found.photoshop }, gimp: { found: found.gimp }, photocraft: { found: found.photocraft } }
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));
vi.mock('../src/lib/cli', async (original) => ({
  ...(await original<object>()),
  getStatus: () => getStatus(),
  getSettings: async () => ({ default_editor: 'auto' })
}));

const { engine } = await import('../src/lib/engine.svelte');

const callTool = vi.fn(async () => ({
  content: [],
  structuredContent: {
    editors: [
      { editor: 'photoshop', loaded: true, not_running: 'absent' },
      { editor: 'gimp', loaded: false },
      { editor: 'photocraft', loaded: true }
    ],
    documents: [{ document: 'pc:0' }],
    unreachable: []
  }
}));

/** The engine as after a start, without a process. */
function started() {
  const inside = engine as unknown as Record<string, unknown>;
  inside.client = { callTool, close: async () => {} };
  inside.editorsCheck = null;
  engine.loadedEditors = [];
  engine.absentEditors = [];
  engine.status = 'ready';
  engine.toolNames = ['status', 'open_photo'];
  engine.tools = [{ name: 'status', family: 'help' }, { name: 'open_photo', family: 'photos' }] as typeof engine.tools;
}

describe('Check again', () => {
  beforeEach(async () => {
    Object.assign(found, { photoshop: false, gimp: false, photocraft: true });
    started();
    await engine.runPing();
  });

  it('asks about the editor that is there', () => {
    expect(engine.verbSurface).toBe(true);
    expect(engine.editor).toBe('PhotoCraft');
    expect(engine.ping?.data).toMatchObject({ connected: true });
    expect(engine.awaitingRestart).toBeNull();
  });

  it('names an editor installed since the start, each time it is asked, and restarts nothing', async () => {
    const stop = vi.spyOn(engine, 'stop');
    const connect = vi.spyOn(engine, 'connect');
    found.gimp = true;
    await engine.lookAgain();
    expect(engine.awaitingRestart).toBe('GIMP');
    await engine.lookAgain();
    expect(engine.awaitingRestart).toBe('GIMP');
    // The engine does not have it yet, so the calls still go to PhotoCraft.
    expect(engine.editor).toBe('PhotoCraft');
    expect(engine.ping?.data).toMatchObject({ connected: true, open_documents: 1 });
    expect(stop).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });

  it('is quiet when the status report fails, and names the editor once one answers', async () => {
    found.gimp = true;
    getStatus.mockRejectedValueOnce(new Error('no answer'));
    await engine.lookAgain();
    expect(engine.awaitingRestart).toBeNull();
    await engine.lookAgain();
    expect(engine.awaitingRestart).toBe('GIMP');
  });

  it('forgets what the engine had when a new one starts', async () => {
    engine.status = 'idle';
    const connecting = engine.connect();
    expect(engine.loadedEditors).toEqual([]);
    expect(engine.absentEditors).toEqual([]);
    await engine.stop();
    void connecting.catch(() => {});
  });
});
