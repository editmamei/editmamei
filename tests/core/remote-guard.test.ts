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
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  REMOTE_NEVER_FIELDS,
  REMOTE_VERBS,
  remoteGuardFromEnv,
  type RemoteGuard,
} from '@editmamei/core/remote-guard.ts';
import { EditmameiServer } from '@editmamei/core/server.ts';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';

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
      'batch',
      'develop',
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
    // With no folders named, there are none: never the whole home folder.
    const bare = remoteGuardFromEnv({ EDITMAMEI_REMOTE_CONTROL: 'preview,edit,save' })!;
    expect(bare.problem('open_photo', { file_path: join(photos, 'a.jpg') })).toBeDefined();
    expect(bare.problem('export_photo', { file_path: join(out, 'new.jpg') })).toBeDefined();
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
          read?: string[];
          raw?: boolean;
          folder?: string[];
          write?: string[];
        }
      >;
    };
    expect(Object.keys(policy.verbs).sort()).toEqual(Object.keys(REMOTE_VERBS).sort());
    for (const [name, v] of Object.entries(policy.verbs)) {
      const mine = REMOTE_VERBS[name];
      expect(v.needs ?? 'look', name).toBe(mine.need);
      expect(v.look_ops ?? [], name).toEqual(mine.look ?? []);
      expect(
        (v.ops ?? []).filter((o) => mine.never?.includes(o)),
        name
      ).toEqual([]);
      expect(
        v.fields.filter((f) => REMOTE_NEVER_FIELDS.includes(f)),
        name
      ).toEqual([]);
      const path = v.read ? 'read' : v.folder ? 'folder' : v.write ? 'write' : undefined;
      expect(mine.path, name).toBe(path);
      expect(mine.raw, name).toBe(v.raw);
    }
  });
});

describe('the server under the guard', () => {
  type Inside = {
    toolRegistry: {
      register(name: string, def: { tool: object; handler: () => Promise<ToolResult> }): void;
    };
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

  it('changes nothing in an ordinary engine', async () => {
    const { s, ran } = started(undefined);
    await s.handleToolCall('run_steps', {});
    expect(ran).toEqual(['run_steps']);
  });
});
