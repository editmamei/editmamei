import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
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
    const known = remoteDocumentsFromEnv(env('own', 'ps:12, ps:15,gimp:3,ps:x,7'))!;
    expect([12, 15, 3, 7].filter((id) => known.isOurs(id))).toEqual([12, 15]);
  });

  it('are named only when the person allows it', () => {
    const open = [{ id: '1' }, { id: '2' }];
    expect(new RemoteDocuments(false, [2]).seen(open)).toEqual([{ id: '2' }]);
    expect(new RemoteDocuments(true, [2]).seen(open)).toEqual(open);
  });

  it('that are closed are forgotten, because Photoshop uses their ids again', () => {
    const docs = new RemoteDocuments(false, [1, 2]);
    docs.seen([{ id: 2 }]);
    expect(docs.seen([{ id: 1 }, { id: 2 }])).toEqual([{ id: 2 }]);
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

  it('leaves an editor of its own as it was', () => {
    const own = remoteGuardFromEnv(env())!;
    expect(own.problem('layer', {})).toBeUndefined();
    expect(own.problem('close_photo', { document: 'pc:0' })).toBeUndefined();
  });
});

/** Photoshop as the bindings see it, with these documents open. */
function context(docs: { id: number; name: string; path?: string }[]) {
  const sent: { tool: string; args: Record<string, unknown> }[] = [];
  const during: { files: string[]; sidecar?: string }[] = [];
  const ctx: BindContext = {
    has: () => true,
    invoke: async (tool, args) => {
      sent.push({ tool, args });
      if (tool === 'ps_document') return { content: [], structuredContent: { documents: docs } };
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
      return { content: [], structuredContent: {} };
    },
    executeScript: async () => ({ id: 31, name: 'boat', layer: 'boat', smart: true }),
  };
  return { ctx, sent, during };
}
const open = (file_path: string, ctx: BindContext) =>
  photoshopAdapter.bindings.open_photo!.default!.run({ file_path }, ctx);

describe('opening a photo in the person’s own Photoshop', () => {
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
    docs.photoshop = async () => 'closed';
    c.sent.length = 0;
    expect(await list()).toEqual([]);
    expect(c.sent).toEqual([]);
  });
});

describe('status', () => {
  const status = async () => {
    const registered = new Map<string, ToolDefinition>();
    const asked: string[] = [];
    const h = {
      abi: 2,
      registerTools: (defs: ToolDefinition[]) => {
        for (const d of defs) registered.set(d.tool.name, d);
      },
      invokeTool: async (name: string) => {
        asked.push(name);
        return { content: [], structuredContent: { documents: [], version: '28.1.0' } };
      },
      executeScript: async () => undefined,
      hasTool: () => true,
    } as unknown as HostApi;
    createVerbsModule({ spec: () => undefined, adapters: [photoshopAdapter] }).register(h);
    const r = await registered.get('status')!.handler({});
    const { editors } = r.structuredContent as { editors: Record<string, unknown>[] };
    return { asked, editor: editors[0], text: (r.content[0] as { text: string }).text };
  };

  it('does not start a closed Photoshop, and says when there is none', async () => {
    const docs = new RemoteDocuments(true);
    setRemoteDocuments(docs);
    const said = { closed: 'Photoshop closed', absent: 'Photoshop not found' };
    for (const state of ['closed', 'absent'] as const) {
      docs.photoshop = async () => state;
      const { asked, editor, text } = await status();
      expect(asked).toEqual([]);
      expect(editor).toMatchObject({ editor: 'photoshop', loaded: true, not_running: state });
      expect(text).toContain(said[state]);
    }
    docs.photoshop = async () => 'running';
    const { asked, editor } = await status();
    expect(asked).toContain('ps_ping');
    expect(editor.not_running).toBeUndefined();
  });
});
