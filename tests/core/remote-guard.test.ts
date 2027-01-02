import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { InMemoryTransport } from '@modelcontextprotocol/client';
import {
  NEW_DESIGN_FIELDS,
  REMOTE_NEVER_FIELDS,
  REMOTE_VERBS,
  remoteGuardFromEnv,
  RemoteGuard,
  sharedFoldersFromEnv,
} from '@editmamei/core/remote-guard.ts';
import { RemoteDocuments, setRemoteDocuments } from '@editmamei/core/remote-documents.ts';
import { holdDocument, leftActive } from '@editmamei/core/steady-document.ts';
import { processIdsFromCore, processIdsIn } from '@editmamei/platform/windows-runner.ts';
import { currentToolBudget } from '@editmamei/utils/tool-budget-context.ts';
import { EditmameiServer } from '@editmamei/core/server.ts';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { CORE_VERBS } from '@editmamei/verbs/catalog.ts';
import { PLAN_EDIT_INPUT } from '@editmamei/verbs/pro-schemas.ts';
import type { OpRegistry } from '@editmamei/verbs/providers.ts';

let root: string;
let photos: string;
let out: string;
const env = (allowed: string) => ({
  EDITMAMEI_REMOTE_CONTROL: allowed,
  EDITMAMEI_PHOTOCRAFT_READ_ROOTS: [photos, out].join(delimiter),
  EDITMAMEI_PHOTOCRAFT_WRITE_ROOT: out,
});
const guard = (allowed = 'preview,edit,save'): RemoteGuard => remoteGuardFromEnv(env(allowed))!;

beforeAll(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'editmamei-guard-')));
  photos = join(root, 'Photos');
  out = join(root, 'Out');
  for (const d of ['Photos', 'Photos2', 'Out', 'Private']) mkdirSync(join(root, d));
  for (const f of [
    'Photos/a.jpg',
    'Photos/phone.HEIC',
    'Photos/raw.NEF',
    'Photos/notes.txt',
    'Photos2/c.jpg',
    'Private/d.jpg',
    'Out/done.jpg',
  ])
    writeFileSync(join(root, f), 'x');
  symlinkSync(join(root, 'Private'), join(photos, 'way-out'), 'junction');
});
afterAll(() => {
  rmSync(join(photos, 'way-out'), { force: true, recursive: false });
  rmSync(root, { recursive: true, force: true });
});

describe('the engine that serves another device', () => {
  it('is an ordinary engine unless it is started for that', () => {
    expect(remoteGuardFromEnv({})).toBeUndefined();
    expect(remoteGuardFromEnv({ EDITMAMEI_REMOTE_CONTROL: '' })).toBeDefined();
  });

  it('runs nothing that is not on its list', () => {
    for (const v of [
      'run_steps',
      'actions',
      'relight',
      'execute_script',
      'report_problem',
      'make_video',
      'pc_run_steps',
      'ps_open',
      'constructor',
      '',
    ])
      expect(guard().problem(v, {}), v).toBeDefined();
    expect(guard().problem('retouch', { op: 'generative_remove' })).toBeDefined();
    expect(guard().problem('saved_selection', { op: 'import', name: 'x' })).toBeDefined();
    for (const f of REMOTE_NEVER_FIELDS)
      expect(guard().problem('layer', { op: 'set', [f]: true }), f).toBeDefined();
    expect(
      guard().problem('add_effect', { type: 'displace', file_path: join(photos, 'a.jpg') })
    ).toBeDefined();
  });

  it('develops an open photo, and no file', () => {
    expect(guard().problem('develop', { op: 'adjust_layer', exposure: 0.5 })).toBeUndefined();
    expect(guard('look').problem('develop', { op: 'read_layer' })).toBeUndefined();
    expect(guard('look').problem('develop', { op: 'adjust_layer' })).toBeDefined();
    for (const op of ['read_file', 'adjust_file', 'open_raw', 'list_presets'])
      expect(guard().problem('develop', { op }), op).toBeDefined();
    const raw = { op: 'adjust_layer', file_path: join(photos, 'raw.NEF') };
    expect(guard().problem('develop', raw)).toBeDefined();
  });

  it('draws a font with edits on, saves it with saving on, and deletes none', () => {
    const font = (allowed: string, args: object) =>
      guard(allowed).problem('make_font', { ...args });
    const all = 'preview,edit,save';
    const words = { op: 'draw', styles: [{ start: 'rounded' }] };
    const photo = { op: 'draw', document: 'pc:1', whose: 'mine' };
    const change = { op: 'change', font: 'f1:B', style: { weight: 90 } };
    const save = { op: 'save', font: 'f1:B', name: 'Paper Moon' };
    for (const args of [words, photo, change, save]) {
      expect(font(all, args), args.op).toBeUndefined();
      expect(font('preview,save', args), args.op).toBeDefined();
    }
    for (const op of ['guide', 'list']) expect(font('look', { op }), op).toBeUndefined();
    expect(font('preview,edit', save)).toContain('Saving');
    expect(font('preview,edit', change)).toBeUndefined();
    // The words read in a photo tell what is in it.
    expect(font('edit,save', photo)).toContain('Previews');
    expect(font('edit,save', words)).toBeUndefined();
    expect(font(all, { op: 'delete', font: 'Paper Moon' })).toBeDefined();
    expect(font(all, { ...words, file_path: join(photos, 'a.jpg') })).toBeDefined();
    expect(guard(all).runs('make_font', 'delete')).toBe(false);
    expect(guard('preview,edit').runs('make_font', 'save')).toBe(false);
    expect(guard('preview,edit').runs('make_font', 'draw')).toBe(true);
  });

  it('takes the name of a drawn path for no file, in that verb alone', () => {
    const path = join(root, 'Private');
    expect(guard().problem('path', { op: 'fill', path: 'Sail' })).toBeUndefined();
    expect(guard().problem('path', { op: 'fill', file_path: path })).toBeDefined();
    expect(guard('look').problem('path', { op: 'list' })).toBeUndefined();
    expect(guard('look').problem('path', { op: 'fill', path: 'Sail' })).toBeDefined();
    for (const v of ['guides', 'apply_image', 'warp_layer', 'read_scene', 'layer']) {
      expect(guard().problem(v, {}), v).toBeUndefined();
      expect(guard().problem(v, { path }), v).toBeDefined();
    }
  });

  it('puts in a sky by its name only, and lists the names without a photo', () => {
    const file = join(photos, 'a.jpg');
    expect(guard().problem('replace_sky', { op: 'replace', sky: 'Blue Sky 002' })).toBeUndefined();
    expect(guard().problem('replace_sky', { op: 'replace', sky_file: file })).toBeDefined();
    expect(guard('look').problem('replace_sky', { op: 'list_skies' })).toBeUndefined();
    expect(guard('look').problem('replace_sky', { op: 'replace' })).toBeDefined();
  });

  it('reads each photo of a list from the shared folders, and writes in the output folder or one straight in it', () => {
    mkdirSync(join(out, 'spring'), { recursive: true });
    mkdirSync(join(photos, 'Trip'), { recursive: true });
    const a = join(photos, 'a.jpg');
    const raw = join(photos, 'raw.NEF');
    const verbs = [
      ['batch', 'run', 'input_files', 'output_folder'],
      ['edit_set', 'start', 'sources', 'out'],
    ] as const;
    for (const [verb, op, from, to] of verbs) {
      const call = (files: unknown, folder: unknown, more = {}) =>
        guard().problem(verb, { op, [from]: files, [to]: folder, ...more });
      for (const folder of [out, join(out, 'spring'), join(out, 'new one')])
        expect(call([a, raw], folder), folder).toBeUndefined();
      for (const folder of [
        undefined,
        '',
        root,
        photos,
        join(root, 'Private'),
        join(out, 'done.jpg', 'x'),
        join(out, 'spring', 'deeper'),
        join(photos, 'way-out'),
        `${out}/../Private`,
        `${out}/../new`,
        join(out, 'a:b'),
        'spring',
      ])
        expect(call([a], folder), String(folder)).toBeDefined();
      for (const files of [
        undefined,
        [],
        a,
        [a, join(root, 'Private', 'd.jpg')],
        [join(photos, 'way-out', 'd.jpg')],
        [join(photos, 'notes.txt')],
        [join(photos, 'Trip')],
        [a, 7],
      ])
        expect(call(files, out), JSON.stringify(files)).toBeDefined();
      for (const f of ['overwrite', 'source_folder', 'destination_folder', 'raw', 'atn_path'])
        expect(call([a], out, { [f]: true }), f).toBeDefined();
      for (const allowed of ['edit', 'save', 'look,preview'])
        expect(guard(allowed).problem(verb, { op, [from]: [a], [to]: out }), allowed).toBeDefined();
    }
    expect(guard().problem('batch', { op: 'export_action' })).toBeDefined();
    expect(guard().problem('batch', { op: 'other', input_files: [a] })).toBeDefined();
    expect(guard().problem('edit_set', { op: 'refit', set: 'ab12' })).toBeUndefined();
    expect(guard().problem('edit_set', { op: 'refit', set: 'ab12', out })).toBeDefined();
    expect(guard('look').problem('edit_set', { op: 'status', set: 'ab12' })).toBeUndefined();
  });

  it('does not take a link in the output folder for a folder in it', () => {
    const link = join(out, 'elsewhere');
    symlinkSync(join(root, 'Private'), link, 'junction');
    try {
      const call = { op: 'run', input_files: [join(photos, 'a.jpg')], output_folder: link };
      expect(guard().problem('batch', call)).toBeDefined();
    } finally {
      rmSync(link, { force: true, recursive: false });
    }
  });

  it('shows the person’s own mindsets, and makes or deletes none', () => {
    for (const op of ['list', 'show'])
      expect(guard('look').problem('my_mindset', { op }), op).toBeUndefined();
    for (const op of ['questions', 'build', 'save', 'delete'])
      expect(guard().problem('my_mindset', { op }), op).toBeDefined();
  });

  it('says which steps a plan may name', () => {
    expect(guard().runs('retouch', 'heal')).toBe(true);
    expect(guard().runs('crop')).toBe(true);
    expect(guard().runs('retouch', 'generative_remove')).toBe(false);
    expect(guard().runs('relight', 'apply')).toBe(false);
    expect(guard('look').runs('crop')).toBe(false);
    expect(guard('look').runs('layer_style', 'list')).toBe(true);
    expect(guard('edit').runs('batch', 'run')).toBe(false);
  });

  it('holds previews, edits and saving to what the person allows', () => {
    const save = { file_path: join(out, 'new.jpg') };
    const calls = [
      ['preview', {}],
      ['add_adjustment', { type: 'curves' }],
      ['export_photo', save],
    ] as const;
    const refused = (allowed: string) =>
      calls.filter(([v, a]) => guard(allowed).problem(v, a)).map(([v]) => v);
    expect(refused('preview,edit,save')).toEqual([]);
    expect(refused('edit,save')).toEqual(['preview']);
    expect(refused('preview,save')).toEqual(['add_adjustment']);
    expect(refused('preview,edit')).toEqual(['export_photo']);
    for (const none of ['look', '', 'all', '*']) expect(refused(none), none).toHaveLength(3);
    // Reading stays.
    expect(guard('look').problem('layer_style', { op: 'list' })).toBeUndefined();
    expect(guard('look').problem('layer_style', {})).toBeDefined();
    expect(
      guard('look').problem('open_photo', { file_path: join(photos, 'a.jpg') })
    ).toBeUndefined();
  });

  it('takes a cut-out from a shared file, or from an open photo it may see', () => {
    const cut = (from: object, verb = 'place_image') =>
      guard().problem(verb, { op: 'cut_out', label: 'dog', ...from });
    expect(cut({ file_path: join(photos, 'a.jpg') })).toBeUndefined();
    expect(cut({ from_document: 'gimp:2' })).toBeUndefined();
    expect(cut({})).toBeDefined();
    expect(cut({ file_path: join(root, 'Private', 'd.jpg') })).toBeDefined();
    // One allowed source never excuses the other.
    const both = { from_document: 'gimp:2', file_path: join(root, 'Private', 'd.jpg') };
    expect(cut(both)).toBeDefined();
    expect(cut({ from_document: 'gimp:2' }, 'layer')).toBeDefined();
    expect(guard().problem('place_image', { op: 'file' })).toBeDefined();
  });

  it('opens photos in the shared folders only', () => {
    const open = (file_path: unknown) => guard().problem('open_photo', { file_path });
    expect(open(join(photos, 'a.jpg'))).toBeUndefined();
    expect(open(join(photos, 'phone.HEIC'))).toBeUndefined();
    const raw = { file_path: join(photos, 'raw.NEF') };
    expect(guard().problem('open_photo', raw)).toBeUndefined();
    expect(guard().problem('place_image', raw)).toBeDefined();
    for (const f of [
      join(root, 'Private', 'd.jpg'),
      join(root, 'Photos2', 'c.jpg'),
      join(photos, 'way-out', 'd.jpg'),
      join(photos, 'notes.txt'),
      join(photos, 'none.jpg'),
      `${photos}/../Private/d.jpg`,
      photos,
      'a.jpg',
      '',
      undefined,
      ['x'],
      '\\\\host\\share\\a.jpg',
    ])
      expect(open(f), String(f)).toBeDefined();
    expect(guard().problem('list_folder', { path: photos })).toBeUndefined();
    expect(guard().problem('list_folder', { path: root })).toBeDefined();
    // With no path it is about every shared folder. An empty one, or one that is no text, is still a mistake.
    expect(guard().problem('list_folder', { find: 'boat', page: 2 })).toBeUndefined();
    for (const path of ['', null, 3, ['x']])
      expect(guard().problem('list_folder', { path }), String(path)).toBeDefined();
    // With no folders named, there are none: never the whole home folder.
    const bare = remoteGuardFromEnv({ EDITMAMEI_REMOTE_CONTROL: 'preview,edit,save' })!;
    expect(bare.problem('open_photo', { file_path: join(photos, 'a.jpg') })).toBeDefined();
    expect(bare.problem('export_photo', { file_path: join(out, 'new.jpg') })).toBeDefined();
  });

  it('shows small pictures only when previews are allowed', () => {
    const only = (allowed: string) =>
      new RemoteGuard(allowed, [photos], out).problem('list_folder', { sheet: true });
    expect(only('preview')).toBeUndefined();
    expect(only('look,edit,save')).toContain('Previews are switched off');
    expect(new RemoteGuard('look', [photos], out).problem('list_folder', { sheet: false })).toBe(
      undefined
    );
  });

  it('leaves out a shared folder that has become a link', () => {
    const env = (...roots: string[]) => ({
      EDITMAMEI_REMOTE_CONTROL: 'look',
      EDITMAMEI_PHOTOCRAFT_READ_ROOTS: roots.join(delimiter),
      EDITMAMEI_PHOTOCRAFT_WRITE_ROOT: out,
    });
    const at = (p: string) => realpathSync.native(p);
    expect(sharedFoldersFromEnv({})).toBeUndefined();
    expect(sharedFoldersFromEnv({ ...env(at(photos), at(out)) })).toEqual({
      folders: [at(photos)],
      output: at(out) === out ? out : undefined,
    });
    expect(sharedFoldersFromEnv(env(join(at(photos), 'way-out')))!.folders).toEqual([]);
  });

  it('saves only a new photo, straight in the output folder', () => {
    const save = (file_path: string) => guard().problem('export_photo', { file_path });
    expect(save(join(out, 'new.jpg'))).toBeUndefined();
    for (const f of [
      join(out, 'done.jpg'),
      join(photos, 'new.jpg'),
      join(out, 'sub', 'new.jpg'),
      join(out, 'new.exe'),
      join(out, 'new.heic'),
      join(out, 'new.nef'),
      `${join(out, 'new.exe')}:x.jpg`,
      `${out}/../new.jpg`,
      'new.jpg',
    ])
      expect(save(f), f).toBeDefined();
  });

  it('agrees with the list Desktop is built with', () => {
    const policy = JSON.parse(
      readFileSync(
        new URL('../../desktop/src-tauri/src/remote/policy.json', import.meta.url),
        'utf8'
      )
    ) as {
      verbs: Record<
        string,
        {
          needs?: string;
          look_ops?: string[];
          ops?: string[];
          fields: string[];
          field_needs?: Record<string, string>;
          read?: string[];
          raw?: boolean;
          folder?: string[];
          write?: string[];
          photos?: string[];
          documents?: string[];
          from?: string;
          also?: string;
          op_needs?: Record<string, string>;
          read_each?: string;
          read_folder?: string;
          write_folder?: string;
          new_folder?: string;
        }
      >;
    };
    // Desktop takes run_steps apart, and never sends it.
    const { run_steps, ...verbs } = policy.verbs;
    expect(run_steps.fields).toEqual(['steps', 'on_error', 'return']);
    expect(Object.keys(verbs).sort()).toEqual(Object.keys(REMOTE_VERBS).sort());
    for (const [name, v] of Object.entries(verbs)) {
      const mine = REMOTE_VERBS[name];
      expect(v.needs ?? 'look', name).toBe(mine.need);
      expect(v.look_ops ?? [], name).toEqual(mine.look ?? []);
      expect(v.field_needs ?? {}, name).toEqual(mine.fields ?? {});
      expect(
        (v.ops ?? []).filter((o) => mine.never?.includes(o)),
        name
      ).toEqual([]);
      // Desktop puts the photos of a folder in the list, and never sends the folder.
      expect(
        v.fields.filter((f) => REMOTE_NEVER_FIELDS.includes(f) && f !== v.read_folder),
        name
      ).toEqual([]);
      expect(v.also, name).toBe(mine.also);
      expect(v.op_needs ?? {}, name).toEqual(mine.ops ?? {});
      expect(v.read_each, name).toBe(mine.files?.from);
      expect(v.write_folder ?? v.new_folder, name).toBe(mine.files?.to);
      expect(v.documents, name).toEqual(mine.documents ? ['documents'] : undefined);
      const path = v.read ? 'read' : v.folder ? 'folder' : v.write ? 'write' : undefined;
      expect(mine.path, name).toBe(path);
      expect(mine.raw, name).toBe(v.raw);
      expect(v.photos, name).toEqual(mine.photos ? ['photos'] : undefined);
      expect(v.from, name).toBe(mine.from ? 'from_document' : undefined);
    }
    // The engine asks for a checklist at the first edit, so Desktop has to let the whole plan through.
    expect([...policy.verbs.plan_edit.fields].sort()).toEqual(
      [...Object.keys(PLAN_EDIT_INPUT.properties!), 'document'].sort()
    );
    // Its op is a field that every call names, so a list without it lets no picture be placed.
    const place = CORE_VERBS.find((v) => v.name === 'place_image')!;
    expect([...policy.verbs.place_image.fields].sort()).toEqual(
      [...Object.keys(place.input.properties!), 'document', 'replace_last'].sort()
    );
    expect(policy.verbs.place_image.ops).toEqual(place.ops.map((o) => o.name));
  });
});

describe('the server under the guard', () => {
  type Inside = {
    toolRegistry: {
      register(
        name: string,
        def: { tool: object; handler: () => Promise<ToolResult>; budgetMs?: number }
      ): void;
    };
    kernel: { ops: OpRegistry };
    advertisedTools(): { name: string }[];
    handleToolCall(name: string, args: Record<string, unknown>): Promise<ToolResult>;
  };
  const tool = (name: string, ran: string[]) => ({
    tool: { name, description: 'x', inputSchema: { type: 'object', properties: {} } },
    handler: async () => {
      ran.push(name);
      return { content: [{ type: 'image' as const, data: 'AAAA', mimeType: 'image/png' }] };
    },
  });
  function started(allowed: string | undefined): { s: Inside; ran: string[] } {
    vi.stubEnv('EDITMAMEI_REMOTE_CONTROL', allowed);
    try {
      const s = new EditmameiServer() as unknown as Inside;
      const ran: string[] = [];
      for (const n of ['run_steps', 'inspect']) s.toolRegistry.register(n, tool(n, ran));
      return { s, ran };
    } finally {
      vi.unstubAllEnvs();
    }
  }

  it('looks for a file in every shared folder when the call names none, and only for another device', async () => {
    for (const [k, v] of Object.entries(env('preview'))) vi.stubEnv(k, v);
    try {
      const s = new EditmameiServer() as unknown as Inside;
      const r = await s.handleToolCall('list_folder', { find: 'a.jpg' });
      expect(r.isError ?? false, JSON.stringify(r.content)).toBe(false);
      const { entries } = r.structuredContent as { entries: { path: string }[] };
      expect(entries.map((e) => e.path)).toEqual([join(photos, 'a.jpg')]);
      vi.stubEnv('EDITMAMEI_REMOTE_CONTROL', undefined);
      const own = new EditmameiServer() as unknown as Inside;
      expect((await own.handleToolCall('list_folder', { find: 'a.jpg' })).isError).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('neither lists nor runs a tool that is not for another device', async () => {
    const { s, ran } = started('preview,edit,save');
    const names = s.advertisedTools().map((t) => t.name);
    expect(names).toContain('inspect');
    expect(names.filter((n) => !Object.hasOwn(REMOTE_VERBS, n))).toEqual([]);
    const r = await s.handleToolCall('run_steps', {});
    expect([r.isError, (r.structuredContent as { code: string }).code]).toEqual([
      true,
      'remote_refused',
    ]);
    expect(ran).toEqual([]);
  });

  it('lets no picture out while previews are off, whichever tool made it', async () => {
    const { s, ran } = started('edit,save');
    const r = await s.handleToolCall('inspect', {});
    expect(ran).toEqual(['inspect']);
    expect(r.content.some((c) => c.type === 'image')).toBe(false);
  });

  it('does not say where the app keeps the person’s own mindsets, in PhotoCraft either', async () => {
    const { s } = started('look');
    const folder = 'C:\\Users\\me\\.editmamei\\mindsets';
    s.toolRegistry.register('my_mindset', {
      ...tool('my_mindset', []),
      handler: async () => ({
        content: [{ type: 'text' as const, text: `They are in ${folder}` }],
        structuredContent: { folder },
      }),
    });
    const r = await s.handleToolCall('my_mindset', { op: 'list' });
    expect(JSON.stringify(r)).not.toContain('Users');
    expect(r.structuredContent).toEqual({ folder: 'mindsets' });
  });

  it('names a saved font’s file, and not the folder it is in, in PhotoCraft either', async () => {
    const { s } = started('look,edit,save');
    const file = 'C:\\Users\\Ann Lee\\.editmamei\\fonts\\mine\\Paper Moon-Regular.ttf';
    let fails = false;
    s.toolRegistry.register('make_font', {
      ...tool('make_font', []),
      handler: async () => {
        if (fails) throw new Error(`could not write ${file}`);
        return {
          content: [
            { type: 'text' as const, text: `Saved "Paper Moon". The font file is ${file}.` },
          ],
          structuredContent: { file, fonts: [{ name: 'Paper Moon', file }] },
        };
      },
    });
    const save = { op: 'save', font: 'f1:B', name: 'Paper Moon' };
    for (const args of [save, { op: 'list' }]) {
      const r = await s.handleToolCall('make_font', args);
      expect(r.content).toEqual([
        {
          type: 'text',
          text: 'Saved "Paper Moon". The font file is Paper Moon-Regular.ttf.',
        },
      ]);
      expect(r.structuredContent).toEqual({
        file: 'Paper Moon-Regular.ttf',
        fonts: [{ name: 'Paper Moon', file: 'Paper Moon-Regular.ttf' }],
      });
    }
    fails = true;
    const r = await s.handleToolCall('make_font', save);
    expect(r.isError).toBe(true);
    expect(JSON.stringify(r)).toContain('Paper Moon-Regular.ttf');
    expect(JSON.stringify(r)).not.toMatch(/Ann|Users/);
  });

  it('changes nothing in an ordinary engine', async () => {
    const { s, ran } = started(undefined);
    await s.handleToolCall('run_steps', {});
    expect(ran).toEqual(['run_steps']);
  });

  describe('in the person’s own Photoshop', () => {
    afterEach(() => setRemoteDocuments(undefined));
    const inPhotoshop = (docs: RemoteDocuments | undefined) => {
      setRemoteDocuments(docs);
      for (const [k, v] of Object.entries(env('preview,edit,save'))) vi.stubEnv(k, v);
      vi.stubEnv('EDITMAMEI_REMOTE_CONTROL', docs ? 'preview,edit,save' : undefined);
      try {
        const s = new EditmameiServer() as unknown as Inside;
        if (docs) docs.photoshop = async () => ({ state: 'running', ids: ['77'] });
        return s;
      } finally {
        vi.unstubAllEnvs();
      }
    };
    const answers = (
      s: Inside,
      name: string,
      handler: () => Promise<ToolResult>,
      budgetMs?: number
    ) => s.toolRegistry.register(name, { ...tool(name, []), handler, budgetMs });
    const told = (document: string, more = {}) => ({
      content: [],
      structuredContent: { document, ...more },
    });

    it.each([
      ['from another device', () => new RemoteDocuments(true)],
      ['of the person’s own apps', () => undefined],
    ])('holds each call %s to its document', async (_whose, docs) => {
      const held: string[] = [];
      const call = async (docs: RemoteDocuments | undefined) => {
        const s = inPhotoshop(docs);
        answers(s, 'inspect', async () => {
          held.push(holdDocument());
          leftActive(7);
          held.push(holdDocument());
          return told('ps:7');
        });
        await s.handleToolCall('inspect', { document: 'ps:7' });
      };
      await call(docs());
      expect(held[0]).toBe('');
      expect(held[1]).toContain('=== 7');
    });

    it('takes a photo for its own only when the call opened it', async () => {
      const docs = new RemoteDocuments(false);
      const s = inPhotoshop(docs);
      const file_path = join(photos, 'a.jpg');
      const opens = async (r: ToolResult) => {
        answers(s, 'open_photo', async () => r);
        return s.handleToolCall('open_photo', { file_path });
      };
      await opens(told('ps:1', { already_open: true }));
      await opens({ ...told('ps:2'), isError: true });
      const r = await opens(told('ps:3'));
      expect([1, 2, 3].filter((id) => docs.isOurs(id))).toEqual([3]);
      // Which Photoshop it is open in, for the engine after this one.
      expect(r.structuredContent).toEqual({ document: 'ps:3', run: '77' });
      answers(s, 'new_canvas', async () => told('ps:4'));
      await s.handleToolCall('new_canvas', {});
      expect(docs.isOurs(4)).toBe(true);
    });

    it('tells a call that goes through several photos that the person stopped it, and no other call', async () => {
      const stops = async (allowed: string | undefined, name: string, requestId: number) => {
        for (const [k, v] of Object.entries(env(''))) vi.stubEnv(k, v);
        vi.stubEnv('EDITMAMEI_REMOTE_CONTROL', allowed);
        const s = new EditmameiServer() as unknown as Inside & { serve(wire: unknown): void };
        vi.unstubAllEnvs();
        let began = () => {};
        const running = new Promise<void>((r) => (began = r));
        answers(s, name, async () => {
          const stopped = currentToolBudget()?.stopped;
          const before = stopped?.();
          began();
          for (let i = 0; i < 20 && !stopped?.(); i++) await new Promise((r) => setTimeout(r, 5));
          return { content: [], structuredContent: { before, after: stopped?.() } };
        });
        const [desktop, wire] = InMemoryTransport.createLinkedPair();
        const said = new Map<unknown, (m: { result?: ToolResult }) => void>();
        desktop.onmessage = (m) => said.get((m as { id?: unknown }).id)?.(m as object);
        const ask = (id: number, method: string, params: Record<string, unknown>) =>
          new Promise<{ result?: ToolResult }>((r) => {
            said.set(id, r);
            void desktop.send({ jsonrpc: '2.0', id, method, params });
          });
        s.serve(wire);
        await desktop.start();
        const clientInfo = { name: 'x', version: '1' };
        await ask(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo });
        await desktop.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
        const args = {
          op: 'run',
          output_folder: join(out, 'small'),
          input_files: [join(photos, 'a.jpg')],
        };
        const answer = ask(7, 'tools/call', {
          name,
          arguments:
            name === 'batch' ? args : { op: name === 'edit_set' ? 'refit' : 'list', set: 'ab12' },
        });
        await Promise.race([running, answer]);
        const method = 'notifications/editmamei/stop';
        await desktop.send({ jsonrpc: '2.0', method, params: { requestId } });
        // It gets its answer: Desktop goes by that to know when the call is over.
        const r = await answer;
        await desktop.close();
        return r.result?.structuredContent;
      };
      expect(await stops('preview,edit,save', 'batch', 7)).toEqual({ before: false, after: true });
      expect(await stops('preview,edit,save', 'batch', 6)).toEqual({ before: false, after: false });
      expect(await stops('preview,edit,save', 'edit_set', 7)).toEqual({
        before: false,
        after: true,
      });
      expect(await stops('preview,edit,save', 'make_font', 7)).toEqual({
        before: false,
        after: true,
      });
      // One that ends by itself soon enough has nothing to ask.
      expect(await stops('preview,edit,save', 'my_mindset', 7)).toEqual({});
      expect(await stops(undefined, 'batch', 7)).toEqual({});
    });

    it('lays out a design with photos it may reach, and goes on with what it made', async () => {
      const docs = new RemoteDocuments(false, [3], '77');
      const s = inPhotoshop(docs);
      const page = { op: 'build', html: '<p>Hi</p>', width: 100, height: 100 };
      const make = (more: object) => s.handleToolCall('make_graphic', { ...page, ...more });
      const said = (r: ToolResult) => (r.content[0] as { text: string }).text;
      // An engine without it says what to do instead.
      expect(said(await make({}))).toContain('new_canvas');
      let ran = 0;
      let left = 0;
      answers(
        s,
        'make_graphic',
        async () => {
          ran++;
          left = (currentToolBudget()?.deadline ?? Infinity) - Date.now();
          return told(`ps:${8 + ran}`);
        },
        600_000
      );
      for (const photos of [
        { p1: 'ps:4' },
        { p1: 'ps:3', p2: 'ps:4' },
        { p1: 3 },
        { p1: ' ps:3' },
        { p1: 'gimp:3' },
        ['ps:3'],
        'ps:3',
        null,
      ])
        expect((await make({ photos })).isError, JSON.stringify(photos)).toBe(true);
      expect((await make({ slots: { p1: join(photos, 'a.jpg') } })).isError).toBe(true);
      expect(ran).toBe(0);
      const r = await make({ photos: { p1: 'ps:3' } });
      expect(r.structuredContent).toEqual({ document: 'ps:9', run: '77' });
      expect(docs.isOurs(9)).toBe(true);
      expect(left).toBeGreaterThan(100_000);
      expect(left).toBeLessThanOrEqual(105_000);
      expect((await make({})).isError ?? false).toBe(false);
      // With what the person has open allowed too, a layout may show it.
      expect(
        new RemoteGuard('edit', [], undefined, new RemoteDocuments(true)).problem('make_graphic', {
          ...page,
          photos: { p1: 'ps:4' },
        })
      ).toBeUndefined();
      expect(
        new RemoteGuard('look,preview', [], undefined, docs).problem('make_graphic', page)
      ).toBeDefined();
      expect(guard().problem('layer', { op: 'set', photos: {} })).toBeDefined();
    });

    it('gives a font no longer than a call from another device has', async () => {
      const s = inPhotoshop(new RemoteDocuments(false, [3], '77'));
      let left = 0;
      answers(
        s,
        'make_font',
        async () => {
          left = (currentToolBudget()?.deadline ?? Infinity) - Date.now();
          return { content: [] };
        },
        300_000
      );
      await s.handleToolCall('make_font', { op: 'draw', document: 'ps:3', whose: 'mine' });
      expect(left).toBeGreaterThan(100_000);
      expect(left).toBeLessThanOrEqual(105_000);
    });

    it('reads the lettering of a photo it may reach, and draws from words with none', () => {
      const docs = new RemoteDocuments(false, [3], '77');
      const font = (more: object, d = docs) =>
        new RemoteGuard('preview,edit,save', [], undefined, d).problem('make_font', {
          op: 'draw',
          ...more,
        });
      expect(font({ styles: [{ start: 'marker' }] })).toBeUndefined();
      expect(font({ document: 'ps:3', whose: 'mine' })).toBeUndefined();
      for (const document of ['ps:4', 'gimp:3', 4, null, ''])
        expect(font({ document, whose: 'mine' }), String(document)).toBeDefined();
      expect(font({ document: 'ps:4', whose: 'mine' }, new RemoteDocuments(true))).toBeUndefined();
      expect(font({ op: 'save', font: 'f1:B', name: 'Paper Moon' })).toBeUndefined();
    });

    it('plans only for photos it may reach, and goes on with the hero a set opened', async () => {
      const docs = new RemoteDocuments(false, [3, 5], '77');
      const g = new RemoteGuard('edit,save', [photos], out, docs);
      const plan = (a: object) => g.problem('plan_edit', { op: 'review', ...a });
      expect(plan({ document: 'ps:3' })).toBeUndefined();
      expect(plan({ documents: ['ps:3', 'ps:5'] })).toBeUndefined();
      expect(plan({ op: 'find', request: 'warm' })).toBeUndefined();
      for (const a of [
        {},
        { op: 'plan' },
        { document: 'ps:4' },
        { documents: ['ps:3', 'ps:4'] },
        { documents: 'ps:3' },
        { documents: [] },
        { documents: [3] },
        { document: 'ps:4', documents: ['ps:3', 'ps:5'] },
      ])
        expect(plan(a), JSON.stringify(a)).toBeDefined();
      expect(
        g.problem('layer', { op: 'set', document: 'ps:3', documents: ['ps:3'] })
      ).toBeDefined();

      const s = inPhotoshop(docs);
      let left = 0;
      answers(
        s,
        'edit_set',
        async () => {
          left = (currentToolBudget()?.deadline ?? Infinity) - Date.now();
          return told('ps:9', { set: 'ab12' });
        },
        300_000
      );
      const sources = [join(photos, 'a.jpg'), join(photos, 'phone.HEIC')];
      await s.handleToolCall('edit_set', { op: 'start', sources, out: join(out, 'set') });
      expect(docs.isOurs(9)).toBe(true);
      expect(left).toBeLessThanOrEqual(105_000);
    });

    it('plans a new design with no document, and reaches no photo that way', async () => {
      const docs = new RemoteDocuments(false, [3], '77');
      const g = new RemoteGuard('edit', [], undefined, docs);
      const design = { op: 'plan', job: 'design' };
      const plan = (more: object) => g.problem('plan_edit', { ...design, ...more });
      expect(plan({})).toBeUndefined();
      expect(plan({ mindset: 'art_director', deliverable: 'a menu' })).toBeUndefined();
      expect(plan({ document: 'ps:3' })).toBeUndefined();
      // Another name for a document is none that a new design may have.
      for (const a of [
        { document: 'ps:4' },
        { document: null },
        { photo: 'ps:4' },
        { image: 4 },
        { doc_id: 'ps:4' },
        { on: 'dog' },
        { documents: [] },
        { documents: ['ps:4'] },
        { op: 'review' },
        { op: undefined },
        { job: 'food' },
        { job: ['design'] },
      ])
        expect(plan(a), JSON.stringify(a)).toBeDefined();
      expect(
        new RemoteGuard('look', [], undefined, docs).problem('plan_edit', design)
      ).toBeDefined();
      // Every field plan_edit has is either one a new design may have, or a list of photos.
      expect([...NEW_DESIGN_FIELDS, 'documents'].sort()).toEqual(
        Object.keys(PLAN_EDIT_INPUT.properties!).sort()
      );
    });

    it('plans no new design with a module that would plan the active photo instead', async () => {
      const withJobs = async (
        docs: RemoteDocuments | undefined,
        jobs?: string[],
        ops = true,
        more = {}
      ) => {
        const s = inPhotoshop(docs);
        const ran: unknown[] = [];
        if (jobs) {
          const planner = tool('ps_plan_edit', []);
          planner.tool.inputSchema.properties = jobs.length ? { job: { enum: jobs } } : {};
          s.toolRegistry.register('ps_plan_edit', planner);
        }
        if (jobs && ops)
          s.kernel.ops.register('pro', [
            {
              verb: 'plan_edit',
              editor: 'photoshop',
              ops: {
                plan: {
                  needs: ['ps_plan_edit'],
                  run: async (_args, ctx) => {
                    ran.push(ctx.doc ?? null);
                    return { content: [] };
                  },
                },
              },
            },
          ]);
        const r = await s.handleToolCall('plan_edit', { op: 'plan', job: 'design', ...more });
        const { code, needs_pro } = r.structuredContent ?? {};
        return { ran, code, needs_pro };
      };
      const remote = () => new RemoteDocuments(true, [3], '77');
      const refused = { ran: [], code: 'remote_refused', needs_pro: undefined };
      expect(await withJobs(remote(), ['food'])).toEqual(refused);
      expect(await withJobs(remote(), [])).toEqual(refused);
      expect(await withJobs(remote(), ['food'], true, { documents: ['ps:3'] })).toEqual(refused);
      const planned = { ran: [null], code: undefined, needs_pro: undefined };
      expect(await withJobs(remote(), ['food', 'design'])).toEqual(planned);
      // An ordinary engine is held to none of this.
      expect(await withJobs(undefined, ['food'])).toEqual(planned);
      // With no module, or a tool that only explains why it cannot run, there is the general plan.
      const general = { ran: [], code: undefined, needs_pro: true };
      expect(await withJobs(remote())).toEqual(general);
      expect(await withJobs(remote(), [], false)).toEqual(general);
    });

    it('says no path outside the shared folders, in a failure either', async () => {
      const s = inPhotoshop(new RemoteDocuments(true));
      const secret = join(root, 'Private', 'x y.psd');
      const shared = join(photos, 'a.jpg');
      const fields = { document: { full_path: secret }, files: [shared, 'C:\\Users\\me\\b.nef'] };
      answers(s, 'inspect', async () => ({
        content: [{ type: 'text', text: `Metadata:\n${JSON.stringify(fields, null, 2)}` }],
        structuredContent: fields,
      }));
      const r = await s.handleToolCall('inspect', { document: 'ps:1' });
      const cut = { document: { full_path: 'x y.psd' }, files: [shared, 'b.nef'] };
      expect(r.structuredContent).toEqual(cut);
      const text = (r.content[0] as { text: string }).text;
      expect(JSON.parse(text.slice(text.indexOf('{')))).toEqual(cut);
      answers(s, 'inspect', async () => {
        throw new Error(`Could not open "${secret}" (or ${secret}): 1/2 of http://a.b/c read`);
      });
      const failed = await s.handleToolCall('inspect', { document: 'ps:1' });
      expect((failed.content[0] as { text: string }).text).toContain(
        'Could not open "x y.psd" (or x y.psd): 1/2 of http://a.b/c read'
      );
    });

    it('tells the shared folders from the others, whatever they are called', () => {
      // Straight to the guard: the list in the environment is parted by a colon on a Mac.
      const guard = new RemoteGuard(
        '',
        ["C:\\Users\\me\\Mom's photos", 'D:\\A (1)+b', '\\\\nas\\Share', 'E:\\'],
        "C:\\Users\\me\\Mom's out"
      );
      const whole = [
        "C:\\Users\\me\\Mom's photos",
        "C:\\Users\\me\\Mom's photos\\Bob's day\\a b.jpg",
        "c:/users/me/mom's photos/a.jpg",
        "C:\\Users\\me\\Mom's out\\done.jpg",
        'D:\\A (1)+b\\home\\x.jpg',
        "D:\\A (1)+b\\James'\\a\\x.jpg",
        '\\\\nas\\Share\\x.jpg',
        'E:\\x\\y.jpg',
      ];
      const cut = {
        "D:\\Bob's divorce\\papers.psd": 'papers.psd',
        "D:\\Users'\\a\\papers.psd": 'papers.psd',
        "C:\\Users\\me\\Mom's photos 2\\x.jpg": 'x.jpg',
        "C:\\Users\\me\\Mom's photosé\\x.jpg": 'x.jpg',
        "C:\\Users\\me\\Mom's": "Mom's",
        '\\\\nas\\Shared\\x.jpg': 'x.jpg',
        '\\\\other\\Share\\x.jpg': 'x.jpg',
        '/Users/me/Desktop/x.jpg': 'x.jpg',
        '~/Desktop/x.jpg': 'x.jpg',
        '/c/Users/me/x.jpg': 'x.jpg',
        'C:\\x.jpg': 'x.jpg',
      };
      const said = (v: unknown) => {
        const text = (t: string) => [{ type: 'text' as const, text: t }];
        const r = guard.withoutPaths({
          content: [...text(JSON.stringify(v)), ...text(JSON.stringify(JSON.stringify(v)))],
          structuredContent: { v },
        });
        const [once, twice] = r.content.map((c) => (c as { text: string }).text);
        return { field: r.structuredContent!.v, once, twice };
      };
      for (const p of whole) {
        const { field, once } = said(p);
        expect([field, JSON.parse(once)], p).toEqual([p, p]);
      }
      for (const [p, name] of Object.entries(cut)) {
        const { field, once, twice } = said(p);
        expect([field, JSON.parse(once)], p).toEqual([name, name]);
        expect(twice, p).not.toMatch(/Users|divorce|Desktop|nas|other/);
      }
      // In a sentence, several on a line.
      const line = (t: string) => said(t).field;
      expect(line("Read D:\\A (1)+b\\x.jpg and 'D:\\Tax\\y.psd' or (\\\\pc\\z\\w.psd)")).toBe(
        "Read D:\\A (1)+b\\x.jpg and 'w.psd)"
      );
      expect(line('D:\\A (1)+b has 2 photos')).toBe('D:\\A (1)+b has 2 photos');
      expect(line('See https://a.b/home/x and 1/2, f/2.8, 16:9')).toBe(
        'See https://a.b/home/x and 1/2, f/2.8, 16:9'
      );
    });

    it('leaves a list of a shared folder whole', async () => {
      const s = inPhotoshop(new RemoteDocuments(true));
      const r = await s.handleToolCall('list_folder', { path: photos });
      const text = (r.content[0] as { text: string }).text;
      expect(r.isError ?? false, text).toBe(false);
      expect(text).toContain(photos);
      expect(JSON.stringify(r.structuredContent)).toContain(JSON.stringify(photos).slice(1, -1));
    });

    it('does not take a computer that says nothing for a closed Photoshop', async () => {
      const docs = new RemoteDocuments(true);
      setRemoteDocuments(docs);
      const s = new EditmameiServer() as unknown as {
        session: { getConnection(): Record<string, unknown> };
      };
      const said: (number[] | undefined)[] = [];
      s.session.getConnection = () => ({
        ensureDetected: async () => ({}),
        processIds: async () => said.shift(),
      });
      said.push(undefined, undefined, [5]);
      expect(await docs.photoshop()).toEqual({ state: 'running', ids: ['5'] });
      said.push([]);
      expect(await docs.photoshop()).toEqual({ state: 'closed' });
      await expect(docs.photoshop()).rejects.toThrow(/did not say/);
    });
  });
});

it('reads the processes of Photoshop from tasklist', () => {
  const line = (id: number) => `"Photoshop.exe","${id}","Console","1","1,181,188 K"`;
  expect(processIdsIn(`${line(3868)}\r\n${line(41)}\r\n`)).toEqual([3868, 41]);
  expect(processIdsIn('INFO: No tasks are running which match the specified criteria.')).toEqual(
    []
  );
});

it('takes only a list of processes from the core for one', () => {
  expect(processIdsFromCore('{"ids":[3868,41]}\n')).toEqual([3868, 41]);
  expect(processIdsFromCore('{"ids":[]}')).toEqual([]);
  // Taken for "none", any of these would forget every open photo.
  for (const no of [
    '',
    'usage',
    'null',
    '[]',
    '{}',
    '{"ids":null}',
    '{"ids":["41"]}',
    '{"ids":[0]}',
  ])
    expect(processIdsFromCore(no), no).toBeUndefined();
});
