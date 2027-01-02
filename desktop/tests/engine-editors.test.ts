// "Check again" on Home: it looks for the editors and asks the engine, and never restarts the engine by itself, which
// would close photos that are open in it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const found = { photoshop: false, gimp: false, photocraft: true };
const getStatus = vi.fn(async () => ({
  editors: { photoshop: { found: found.photoshop }, gimp: { found: found.gimp }, photocraft: { found: found.photocraft } }
}));
const invoke = vi.fn(async (..._: unknown[]): Promise<unknown> => null);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock('../src/lib/cli', async (original) => ({
  ...(await original<object>()),
  getStatus: () => getStatus(),
  getSettings: async () => ({ default_editor: 'auto' })
}));

const { engine } = await import('../src/lib/engine.svelte');
const { editorStarting } = await import('../src/lib/guidance');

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

describe('questions about the editor that overlap', () => {
  const status = (documents: number) =>
    ({ content: [], structuredContent: { editors: [{ editor: 'photocraft', loaded: true }], documents: Array(documents).fill({ document: 'pc:0' }), unreachable: [] } }) as never;
  const answers: ((v: never) => void)[] = [];
  beforeEach(() => {
    Object.assign(found, { photoshop: false, gimp: false, photocraft: true });
    started();
    engine.ping = null;
    answers.length = 0;
    callTool.mockReset().mockImplementation(() => new Promise((r) => answers.push(r)));
  });
  afterEach(() => void callTool.mockReset());

  it('keep the newer answer, also when the older one comes last', async () => {
    const both = [engine.runPing(), engine.runPing()];
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[1](status(2));
    await both[1];
    answers[0](status(1));
    await both[0];
    expect(engine.ping?.data).toMatchObject({ connected: true, open_documents: 2 });
  });

  it('keep the older answer until the newer one is there', async () => {
    const both = [engine.runPing(), engine.runPing()];
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[0](status(1));
    await both[0];
    expect(engine.ping?.data).toMatchObject({ open_documents: 1 });
    answers[1](status(2));
    await both[1];
    expect(engine.ping?.data).toMatchObject({ open_documents: 2 });
  });

  it('say nothing about the engine that started since', async () => {
    const old = engine.runPing();
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    started();
    engine.ping = null;
    answers[0](status(1));
    await old;
    expect([engine.ping, engine.loadedEditors]).toEqual([null, []]);
  });
});

describe('an engine that the chat starts again', () => {
  /** A start, without a process. */
  const starting = () =>
    vi.spyOn(engine, 'connect').mockImplementation(async () => {
      started();
      engine.ping = null;
    });
  const wanted = (yes: boolean) => ((engine as unknown as { wanted: boolean }).wanted = yes);
  beforeEach(() => {
    callTool.mockReset().mockResolvedValue({
      content: [],
      structuredContent: { editors: [{ editor: 'photocraft', loaded: true }], documents: [], unreachable: [] }
    } as never);
    starting();
    engine.status = 'error';
    engine.ping = null;
  });
  afterEach(() => void vi.restoreAllMocks());

  it('is asked about the editor again, for the screen that asked before', async () => {
    wanted(true);
    await engine.ready();
    await vi.waitFor(() => expect(engine.ping?.data).toMatchObject({ connected: true }));
    callTool.mockClear();
    await engine.ready();
    expect(callTool).not.toHaveBeenCalled();
  });

  it('is asked nothing when no screen did', async () => {
    wanted(false);
    await engine.ready();
    await new Promise((r) => setTimeout(r, 5));
    expect(callTool).not.toHaveBeenCalled();
  });
});

describe('an editor that has not answered yet', () => {
  const WAIT = 15_000;
  const status = (unreachable: string[]) =>
    ({ content: [], structuredContent: { editors: [{ editor: 'gimp', loaded: true }], documents: [], unreachable } }) as never;
  const slow = status(['GIMP: did not answer in time (it may still be starting, or be busy or have a dialog open)']);

  beforeEach(async () => {
    vi.useFakeTimers();
    Object.assign(found, { photoshop: false, gimp: true, photocraft: false });
    started();
    callTool.mockReset();
    callTool.mockResolvedValue(slow);
    await engine.runPing();
  });
  afterEach(async () => {
    await engine.stop();
    vi.useRealTimers();
    callTool.mockReset();
  });

  it('is asked again until it answers', async () => {
    expect(engine.editor).toBe('GIMP');
    expect(editorStarting(engine.ping)).toBe(true);
    await vi.advanceTimersByTimeAsync(WAIT);
    expect(callTool).toHaveBeenCalledTimes(2);
    callTool.mockResolvedValue(status([]));
    await vi.advanceTimersByTimeAsync(WAIT);
    expect(engine.ping?.data).toMatchObject({ connected: true });
    await vi.advanceTimersByTimeAsync(10 * WAIT);
    expect(callTool).toHaveBeenCalledTimes(3);
  });

  it('is not asked again after another answer, or after the engine stopped', async () => {
    callTool.mockResolvedValue(status(['GIMP: no answer']));
    await vi.advanceTimersByTimeAsync(10 * WAIT);
    expect(callTool).toHaveBeenCalledTimes(2);
    expect(editorStarting(engine.ping)).toBe(false);
    callTool.mockResolvedValue(slow);
    await engine.runPing();
    await engine.stop();
    await vi.advanceTimersByTimeAsync(10 * WAIT);
    expect(callTool).toHaveBeenCalledTimes(3);
  });

  it('counts as not answering after a few minutes, until somebody checks again', async () => {
    await vi.advanceTimersByTimeAsync(60 * WAIT);
    expect(callTool).toHaveBeenCalledTimes(17);
    expect(editorStarting(engine.ping)).toBe(false);
    expect(engine.ping?.data).toMatchObject({ connected: false });
    await engine.runPing();
    expect(editorStarting(engine.ping)).toBe(true);
    await vi.advanceTimersByTimeAsync(WAIT);
    expect(callTool).toHaveBeenCalledTimes(19);
  });
});

describe('Open in', () => {
  beforeEach(() => {
    Object.assign(found, { photoshop: false, gimp: false, photocraft: true });
    started();
    callTool.mockClear();
  });

  it('asks the engine what it has when that is not known, and leaves out an editor that is not there', async () => {
    found.gimp = true;
    await engine.lookAgain();
    engine.loadedEditors = [];
    callTool.mockClear();
    const choices = await engine.openChoices();
    expect(callTool).toHaveBeenCalledTimes(1);
    expect(choices).toEqual(['PhotoCraft', 'GIMP']);
  });

  it('opens the file in the editor that was picked, whichever one the engine drives', async () => {
    await engine.runPing();
    expect(engine.editor).toBe('PhotoCraft');
    callTool.mockClear();
    await engine.openFile('/Users/sample/beach.jpg', 'Photoshop');
    const [call] = callTool.mock.calls[0] as unknown as [{ name: string; arguments: unknown }];
    expect(call).toMatchObject({ name: 'open_photo', arguments: { file_path: '/Users/sample/beach.jpg', editor: 'photoshop' } });
  });

  it.each([['GIMP', 'gimp'], ['PhotoCraft', 'photocraft']] as const)('opens it in the window of %s, not in the engine', async (name, editor) => {
    invoke.mockClear();
    await engine.openFile('/Users/sample/beach.jpg', name);
    expect(invoke.mock.calls).toEqual([['open_in_window', { path: '/Users/sample/beach.jpg', editor }]]);
    expect(callTool).not.toHaveBeenCalled();
    invoke.mockRejectedValueOnce(new Error(`${name} was not found on this computer.`));
    await expect(engine.openFile('/Users/sample/beach.jpg', name)).rejects.toThrow('was not found');
  });

  it('says why when the photo did not open', async () => {
    callTool.mockResolvedValueOnce({ content: [{ type: 'text', text: 'Photoshop is not running.' }], isError: true } as never);
    await expect(engine.openFile('/Users/sample/beach.jpg', 'Photoshop')).rejects.toThrow('Photoshop is not running.');
  });
});
