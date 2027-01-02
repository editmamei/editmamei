import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  photoshopId,
  RemoteDocuments,
  remoteDocumentsFromEnv,
  setRemoteDocuments,
} from '@editmamei/core/remote-documents.ts';
import { remoteGuardFromEnv } from '@editmamei/core/remote-guard.ts';
import { photoshopAdapter } from '@editmamei/verbs/adapters/photoshop.ts';
import { forgetRawDocuments } from '@editmamei/verbs/families/core/photoshop.ts';
import { createVerbsModule } from '@editmamei/verbs/module.ts';
import type { BindContext } from '@editmamei/verbs/types.ts';
import type { ToolDefinition } from '@editmamei/core/tool-registry.ts';
import type { HostApi } from '@editmamei/kernel/host-api.ts';

let dir: string;
beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'editmamei-docs-')));
});
afterEach(() => {
  setRemoteDocuments(undefined);
  forgetRawDocuments();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const env = (documents?: string, opened?: string) => ({
  EDITMAMEI_REMOTE_RUN: '400',
  EDITMAMEI_REMOTE_CONTROL: 'preview,edit,save',
  EDITMAMEI_REMOTE_DOCUMENTS: documents,
  EDITMAMEI_REMOTE_OPENED: opened,
});

describe('documents in the person’s own Photoshop', () => {
  it('are told apart only in an engine started for that', () => {
    expect(remoteDocumentsFromEnv({ EDITMAMEI_REMOTE_DOCUMENTS: 'all' })).toBeUndefined();
    expect(remoteDocumentsFromEnv(env())).toBeUndefined();
    expect(remoteDocumentsFromEnv(env('all'))!.all).toBe(true);
    for (const other of ['own', '', 'ALL', 'yes'])
      expect(remoteDocumentsFromEnv(env(other))!.all, other).toBe(false);
    const told = env('own', 'ps:12, ps:15,gimp:3,ps:x,7');
    const known = remoteDocumentsFromEnv(told)!;
    expect([12, 15, 3, 7].filter((id) => known.isOurs(id))).toEqual([12, 15]);
    // An id says nothing without the Photoshop it is from.
    expect(remoteDocumentsFromEnv({ ...told, EDITMAMEI_REMOTE_RUN: undefined })!.isOurs(12)).toBe(
      false
    );
  });

  it('are left alone by an engine that was not told whose they are', () => {
    const docs = remoteDocumentsFromEnv({ ...env(), EDITMAMEI_EDITOR: 'photoshop' })!;
    expect(docs.all).toBe(false);
    const guard = remoteGuardFromEnv({ ...env(), EDITMAMEI_EDITOR: 'photoshop' })!;
    expect(guard.problem('preview', { document: 'ps:1' })).toMatch(/not open for Remote control/);
  });

  it('are named only when the person allows it', async () => {
    const open = async () => [{ id: '1' }, { id: '2' }];
    expect(await new RemoteDocuments(false, [2]).listed(open)).toEqual([{ id: '2' }]);
    expect(await new RemoteDocuments(true, [2]).listed(open)).toEqual(await open());
  });

  it('that are closed are forgotten', async () => {
    const docs = new RemoteDocuments(false, [1, 2]);
    await docs.listed(async () => [{ id: 2 }]);
    expect(await docs.listed(async () => [{ id: 1 }, { id: 2 }])).toEqual([{ id: 2 }]);
  });

  it('are nobody’s any more once Photoshop was started again, with the same ids', async () => {
    const docs = new RemoteDocuments(false, [12], '400');
    let ids: string[] | undefined = ['400'];
    docs.photoshop = async () => (ids ? { state: 'running', ids } : { state: 'closed' });
    const open = async () => [{ id: 12, name: 'tax.psd' }];
    expect(await docs.listed(open)).toHaveLength(1);
    // Opening a file from its folder starts a second one for a moment.
    ids = ['7', '400'];
    expect(await docs.listed(open)).toHaveLength(1);
    ids = ['401'];
    expect(await docs.listed(open)).toEqual([]);
    expect([docs.isOurs(12), docs.run]).toEqual([false, '401']);
    // With two at the start, either one may be the one that scripts reach.
    ids = ['401', '9'];
    const two = new RemoteDocuments(false);
    two.photoshop = docs.photoshop;
    await two.add(12);
    expect(await two.listed(open)).toHaveLength(1);
    ids = ['401'];
    expect(await two.listed(open)).toEqual([]);
    // Closed in between, and even with the number of the process used again.
    await docs.add(12);
    ids = undefined;
    expect(await docs.listed(open)).toEqual([]);
    ids = ['401'];
    expect(await docs.listed(open)).toEqual([]);
  });

  it('are listed from one Photoshop only, and not at all when that cannot be told', async () => {
    const docs = new RemoteDocuments(false, [12], '400');
    let asked = 0;
    // Started again while it is being asked, once and then over and over.
    docs.photoshop = async () => ({ state: 'running', ids: [asked++ < 1 ? '400' : '401'] });
    const open = async () => [{ id: 12 }];
    expect(await docs.listed(open)).toEqual([]);
    docs.photoshop = async () => ({ state: 'running', ids: [String(asked++)] });
    await expect(docs.listed(open)).rejects.toThrow(/started again/);
    const lost = new RemoteDocuments(false, [12], '400');
    lost.photoshop = async () => ({ state: 'absent' });
    await expect(lost.listed(open)).rejects.toThrow(/not found/);
    expect(lost.isOurs(12)).toBe(true);
  });

  it('opened by a call that starts Photoshop are ours in that one', async () => {
    const docs = new RemoteDocuments(false);
    docs.photoshop = async () => ({ state: 'closed' });
    expect(await docs.listed(async () => [])).toEqual([]);
    docs.photoshop = async () => ({ state: 'running', ids: ['55'] });
    await docs.add(3);
    expect(await docs.listed(async () => [{ id: 3 }])).toHaveLength(1);
    expect(docs.run).toBe('55');
  });

  it('are read from an exact id', () => {
    expect(photoshopId('ps:12')).toBe(12);
    for (const no of ['ps:', 'ps:1x', ' ps:1', 'pc:1', 12, undefined])
      expect(photoshopId(no)).toBeUndefined();
  });
});

describe('the guard in the person’s own Photoshop', () => {
  const guard = (documents: string) => remoteGuardFromEnv(env(documents, 'ps:5'))!;
  const ours = { document: 'ps:5' };
  const theirs = { document: 'ps:9' };

  it('takes no call that leaves the document out: the active one may be anyone’s', () => {
    for (const verb of ['preview', 'layer', 'close_photo', 'inspect', 'compare', 'find_objects'])
      for (const which of ['all', 'own']) {
        expect(guard(which).problem(verb, {}), verb).toMatch(/Open a photo first/);
        expect(guard(which).problem(verb, ours), verb).toBeUndefined();
      }
    for (const verb of ['status', 'tool_guide', 'new_canvas'])
      expect(guard('own').problem(verb, {}), verb).toBeUndefined();
    expect(guard('own').problem('inspect', { what: 'documents' })).toBeUndefined();
    expect(guard('own').problem('layer', { document: 'pc:0' })).toBeDefined();
  });

  it('reaches what was open before only when allowed', () => {
    for (const verb of ['preview', 'layer', 'inspect', 'close_photo'])
      expect(guard('own').problem(verb, theirs), verb).toMatch(/not open for Remote control/);
    expect(guard('own').problem('inspect', { what: 'fonts', ...theirs })).toBeDefined();
    expect(guard('all').problem('layer', theirs)).toBeUndefined();
    expect(guard('all').problem('history', { op: 'undo', ...theirs })).toBeUndefined();
  });

  it('never closes what was open before, nor deletes its checkpoints', () => {
    expect(guard('all').problem('close_photo', theirs)).toBeDefined();
    expect(guard('all').problem('history', { op: 'delete', ...theirs })).toBeDefined();
    expect(guard('all').problem('history', { op: 'delete', ...ours })).toBeUndefined();
  });

  it('only looks at what was open before, without changing its selection on the way', () => {
    const calls = [
      ['get_histogram', { selected_only: true }],
      ['selection_preview', { name: 'sky' }],
    ] as const;
    for (const [verb, args] of calls) {
      expect(guard('all').problem(verb, { ...args, ...theirs }), verb).toBeDefined();
      expect(guard('all').problem(verb, { ...args, ...ours }), verb).toBeUndefined();
      expect(guard('all').problem(verb, theirs), verb).toBeUndefined();
    }
    const plain = { selected_only: false, ...theirs };
    expect(guard('all').problem('get_histogram', plain)).toBeUndefined();
  });

  it('leaves an editor of its own as it was', () => {
    const own = remoteGuardFromEnv(env())!;
    expect(own.problem('layer', {})).toBeUndefined();
    expect(own.problem('close_photo', { document: 'pc:0' })).toBeUndefined();
  });
});

/** Photoshop as the bindings see it, with these documents open. */
function context(docs: { id: number; name: string; path?: string; active?: boolean }[]) {
  const sent: { tool: string; args: Record<string, unknown> }[] = [];
  const during: { files: string[]; sidecar?: string }[] = [];
  const ctx: BindContext = {
    has: () => true,
    invoke: async (tool, args) => {
      sent.push({ tool, args });
      if (tool === 'ps_document')
        return { content: [], structuredContent: { documents: [...docs] } };
      if (tool === 'ps_develop_raw') {
        const at = dirname(String(args.file_path));
        const xmp = join(at, 'boat.xmp');
        during.push({
          files: readdirSync(at).sort(),
          ...(existsSync(xmp) ? { sidecar: readFileSync(xmp, 'utf8') } : {}),
        });
        if (args.mode === 'read' && !existsSync(xmp))
          return { content: [], structuredContent: { warning: 'no sidecar beside the file' } };
        if (args.mode === 'adjust') writeFileSync(xmp, 'made here');
      }
      // Opened after a time-out, it does not say whether the file was open before.
      if (tool === 'ps_open_document') {
        const file = String(args.file_path);
        if (!docs.some((d) => d.path === file)) docs.push({ id: 31, name: 'new', path: file });
        return { content: [], structuredContent: { success: true, reprobed: true } };
      }
      if (tool === 'ps_close_document') {
        const context = { hasDocument: true, name: 'tax.psd' };
        return { content: [], structuredContent: { closed: true, context } };
      }
      return { content: [], structuredContent: {} };
    },
    executeScript: async () => ({ id: 31, name: 'boat', layer: 'boat', smart: true }),
  };
  return { ctx, sent, during };
}
const open = (file_path: string, ctx: BindContext) =>
  photoshopAdapter.bindings.open_photo!.default!.run({ file_path }, ctx);

describe('opening a photo in the person’s own Photoshop', () => {
  // Old copies are removed from the temporary folder: never from the one of this computer here.
  let temp: string;
  beforeEach(() => {
    temp = realpathSync.native(mkdtempSync(join(tmpdir(), 'editmamei-temp-')));
    for (const name of ['TMPDIR', 'TMP', 'TEMP']) vi.stubEnv(name, temp);
  });
  afterEach(() => rmSync(temp, { recursive: true, force: true }));

  const raw = () => {
    const file = join(dir, 'boat.nef');
    writeFileSync(file, 'raw');
    return file;
  };

  it('develops a raw on a copy, and writes nothing beside the photo', async () => {
    vi.stubEnv('EDITMAMEI_REMOTE_CONTROL', 'edit');
    setRemoteDocuments(new RemoteDocuments(true));
    const file = raw();
    const c = context([]);
    const r = await open(file, c.ctx);
    expect(r.structuredContent).toMatchObject({ document: 'ps:31' });
    expect(readdirSync(dir)).toEqual(['boat.nef']);
    const used = String(c.sent.find((s) => s.tool === 'ps_develop_raw')!.args.file_path);
    expect(dirname(used)).not.toBe(dir.replace(/\\/g, '/'));
    expect(existsSync(used)).toBe(false);
    expect(JSON.stringify(r)).not.toContain('saved in a new sidecar');
  });

  it('leaves the copy there while Photoshop may still be opening it', async () => {
    vi.stubEnv('EDITMAMEI_REMOTE_CONTROL', 'edit');
    setRemoteDocuments(new RemoteDocuments(true));
    for (const [why, stays] of [
      ['Script execution timeout (5000ms)', true],
      ['Could not open it', false],
    ] as const) {
      const c = context([]);
      c.ctx.executeScript = async () => {
        throw new Error(why);
      };
      await expect(open(raw(), c.ctx)).rejects.toThrow(why);
      const used = String(c.sent.find((s) => s.tool === 'ps_develop_raw')!.args.file_path);
      expect(existsSync(used), why).toBe(stays);
      rmSync(dirname(used), { recursive: true, force: true });
    }
  });

  it('removes the copy of a day ago that was left for Photoshop', async () => {
    vi.stubEnv('EDITMAMEI_REMOTE_CONTROL', 'edit');
    setRemoteDocuments(new RemoteDocuments(true));
    const [old, fresh] = ['editmamei-raw-AAAAAA', 'editmamei-raw-BBBBBB'];
    for (const name of [old, fresh]) mkdirSync(join(temp, name));
    const then = Date.now() / 1000 - 25 * 60 * 60;
    utimesSync(join(temp, old), then, then);
    await open(raw(), context([]).ctx);
    expect(readdirSync(temp)).toEqual([fresh]);
  });

  it('keeps the settings the person gave a raw, and their file as it is', async () => {
    vi.stubEnv('EDITMAMEI_REMOTE_CONTROL', 'edit');
    setRemoteDocuments(new RemoteDocuments(true));
    const file = raw();
    writeFileSync(join(dir, 'boat.xmp'), 'theirs');
    const c = context([]);
    await open(file, c.ctx);
    expect(c.during).toEqual([{ files: ['boat.nef', 'boat.xmp'], sidecar: 'theirs' }]);
    expect(readFileSync(join(dir, 'boat.xmp'), 'utf8')).toBe('theirs');
  });

  it('refuses a file that is open already when those are left out', async () => {
    const jpg = join(dir, 'a.jpg');
    for (const file of [jpg, raw()]) {
      const c = context([{ id: 9, name: 'x', path: file }]);
      setRemoteDocuments(new RemoteDocuments(false));
      await expect(open(file, c.ctx)).rejects.toThrow(/already open in Photoshop/);
      expect(c.sent.map((s) => s.tool)).toEqual(['ps_document']);
      setRemoteDocuments(new RemoteDocuments(false, [9]));
      expect((await open(file, c.ctx)).isError).toBeFalsy();
    }
  });
});

describe('a file that is open already', () => {
  it('is said to be, however it was opened', async () => {
    const file = join(dir, 'a.jpg');
    setRemoteDocuments(new RemoteDocuments(true));
    const theirs = await open(file, context([{ id: 9, name: 'a.jpg', path: file }]).ctx);
    expect(theirs.structuredContent).toMatchObject({ document: 'ps:9', already_open: true });
    const ours = await open(file, context([{ id: 9, name: 'b.jpg' }]).ctx);
    expect(ours.structuredContent).toMatchObject({ document: 'ps:31' });
    expect(ours.structuredContent).not.toHaveProperty('already_open');
  });

  it('is refused when the person opened it meanwhile and theirs are left out', async () => {
    const c = context([]);
    const { invoke } = c.ctx;
    c.ctx.invoke = async (tool, args) => {
      const r = await invoke(tool, args);
      const said = { ...(r.structuredContent as object), already_open: true };
      return tool === 'ps_open_document' ? { ...r, structuredContent: said } : r;
    };
    setRemoteDocuments(new RemoteDocuments(false));
    await expect(open(join(dir, 'a.jpg'), c.ctx)).rejects.toThrow(/already open in Photoshop/);
  });
});

describe('a copy with layers', () => {
  it('leaves the channels of the open photo as they are', async () => {
    const kept = async () => {
      const c = context([]);
      const args = { file_path: join(dir, 'copy.psd') };
      await photoshopAdapter.bindings.export_photo!.default!.run(args, c.ctx);
      return c.sent.find((s) => s.tool === 'ps_save_psd')!.args.keep_scene_channels;
    };
    expect(await kept()).toBeUndefined();
    setRemoteDocuments(new RemoteDocuments(true));
    expect(await kept()).toBe(true);
  });
});

describe('closing a photo', () => {
  it('says nothing of the one that is active then', async () => {
    const close = async () => {
      const { ctx } = context([]);
      const r = await photoshopAdapter.bindings.close_photo!.default!.run({}, ctx);
      return r.structuredContent;
    };
    expect(await close()).toHaveProperty('context.name', 'tax.psd');
    setRemoteDocuments(new RemoteDocuments(false));
    expect(await close()).toEqual({ closed: true });
  });
});

describe('asking what is open', () => {
  it('does not start Photoshop, and leaves out what is not for Remote control', async () => {
    const docs = new RemoteDocuments(false, [2]);
    setRemoteDocuments(docs);
    const c = context([
      { id: 1, name: 'theirs' },
      { id: 2, name: 'ours' },
    ]);
    const list = () => photoshopAdapter.listDocuments(c.ctx);
    expect((await list()).map((d) => d.name)).toEqual(['ours']);
    docs.photoshop = async () => ({ state: 'closed' });
    c.sent.length = 0;
    expect(await list()).toEqual([]);
    expect(c.sent).toEqual([]);
  });
});

describe('status', () => {
  const status = async (
    ping: Record<string, unknown> | Error = { version: '28.1.0' },
    whySilent?: (editor: string) => Promise<string | undefined>
  ) => {
    const registered = new Map<string, ToolDefinition>();
    const asked: string[] = [];
    const h = {
      abi: 2,
      registerTools: (defs: ToolDefinition[]) => {
        for (const d of defs) registered.set(d.tool.name, d);
      },
      invokeTool: async (name: string) => {
        asked.push(name);
        if (ping instanceof Error) throw ping;
        return { content: [], structuredContent: { documents: [], ...ping } };
      },
      executeScript: async () => undefined,
      hasTool: () => true,
    } as unknown as HostApi;
    createVerbsModule({
      spec: () => undefined,
      adapters: [photoshopAdapter],
      ...(whySilent ? { whySilent } : {}),
    }).register(h);
    const r = await registered.get('status')!.handler({});
    const { editors } = r.structuredContent as { editors: Record<string, unknown>[] };
    return { asked, editor: editors[0], text: (r.content[0] as { text: string }).text };
  };

  it('does not call a Photoshop connected whose ping got no answer, and passes on what to do', async () => {
    const ok = await status();
    expect(ok.text).toContain('Photoshop connected (28.1.0)');
    expect(ok.editor).not.toHaveProperty('connected');

    const silent = await status({ connected: false });
    expect(silent.text).toContain('Photoshop not answering');
    expect(silent.text).not.toContain('connected');
    expect(silent.editor).toMatchObject({ loaded: true, connected: false });

    const note = 'Photoshop has to be started again.';
    const full = await status({ connected: false, restart_photoshop: note });
    expect(full.text).toContain(`not answering.\n${note}\n`);
    expect(full.editor).toMatchObject({ connected: false, restart_photoshop: note });

    const starting = await status({ connected: false, starting: true });
    expect(starting.text).toContain('Photoshop starting');
    expect(starting.editor).not.toHaveProperty('connected');
  });

  it('says why a Photoshop is silent in place of a guess, where the reason is known', async () => {
    const late = new Error('did not answer in time');
    const why = 'This computer has no screen.';
    const known = await status(late, async (e) => (e === 'photoshop' ? why : undefined));
    expect(known.text).toContain(`Photoshop not answering.\n${why}\n`);
    expect(known.text).toContain(`Not reachable: Photoshop: ${why}`);
    expect(known.text).not.toContain('in time');
    expect(known.editor).toMatchObject({ connected: false, restart_photoshop: why });
    for (const r of [await status(late, async () => undefined), await status(late)])
      expect(r.text).toContain('Not reachable: Photoshop: did not answer in time');
  });

  it('does not start a closed Photoshop, and says when there is none', async () => {
    const docs = new RemoteDocuments(true);
    setRemoteDocuments(docs);
    const said = { closed: 'Photoshop closed', absent: 'Photoshop not found' };
    for (const state of ['closed', 'absent'] as const) {
      docs.photoshop = async () => ({ state });
      const { asked, editor, text } = await status();
      expect(asked).toEqual([]);
      expect(editor).toMatchObject({ editor: 'photoshop', loaded: true, not_running: state });
      expect(text).toContain(said[state]);
    }
    docs.photoshop = async () => {
      throw new Error('no answer');
    };
    expect((await status()).asked).toEqual([]);
    docs.photoshop = async () => ({ state: 'running', ids: ['1'] });
    const { asked, editor } = await status();
    expect(asked).toContain('ps_ping');
    expect(editor.not_running).toBeUndefined();
  });
});
