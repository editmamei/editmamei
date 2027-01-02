/** Files outside the folders PhotoCraft may read, and folders allowed or taken away meanwhile. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PhotoCraftError } from '@editmamei/backends/photocraft/backend.ts';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { encodeGrayPng } from '@editmamei/editors/photocraft/image.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { VerbError } from '@editmamei/verbs/types.ts';
import { setRawMachine } from '@editmamei/verbs/raw-develop.ts';
import { FAKE_TOOLS, fakeLibRaw } from '../fixtures/fake-libraw.ts';
import { fakePhotoCraft } from '../fixtures/photocraft-fake.ts';

let root: string;
let photos: string;
beforeAll(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'em-read-folders-')));
  photos = join(root, 'Photos');
  for (const d of ['Photos', 'Drive']) {
    mkdirSync(join(root, d));
    writeFileSync(join(root, d, 'harbor.jpg'), 'jpeg');
    writeFileSync(join(root, d, 'harbor.CR2'), 'raw');
    writeFileSync(join(root, d, 'mask.png'), encodeGrayPng(Uint8Array.from([255]), 1, 1));
  }
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
afterEach(() => {
  setPhotoCraft(undefined);
  setRawMachine(undefined);
});

function setup(mode: 'bridge' | 'headless') {
  const pc = fakePhotoCraft({ layers: [], mode, readRoots: [photos] });
  setPhotoCraft(pc.backend);
  const run = (verb: string, file_path: string) =>
    photocraftAdapter.bindings[verb]![verb === 'open_photo' ? 'default' : 'file']!.run(
      { file_path },
      {
        doc: { editor: 'photocraft', id: '0' },
        invoke: async (): Promise<never> => {
          throw new Error('no tools');
        },
        has: () => false,
      }
    );
  return { pc, run };
}

const refused = async (p: Promise<unknown>): Promise<VerbError> => {
  const e = await p.then(
    () => undefined,
    (x: unknown) => x
  );
  expect(e).toBeInstanceOf(VerbError);
  return e as VerbError;
};

describe.each(['open_photo', 'place_image'])('%s outside the folders PhotoCraft may read', (v) => {
  it('is refused before PhotoCraft is asked, with what to do about it', async () => {
    for (const name of ['harbor.jpg', 'missing.jpg']) {
      const { pc, run } = setup('headless');
      const e = await refused(run(v, join(root, 'Drive', name)));
      expect(e.code).toBe('bad_input');
      expect(e.extra).toMatchObject({ fields: ['file_path'] });
      expect(e.message).toContain(photos);
      expect(e.message).toMatch(/Move the file .* EDITMAMEI_PHOTOCRAFT_READ_ROOTS/);
      expect(pc.log.some((l) => l.tool === 'doc_open')).toBe(false);
      expect(pc.commands()).toEqual([]);
    }
  });

  it('opens one inside them', async () => {
    const { pc, run } = setup('headless');
    await run(v, join(photos, 'harbor.jpg'));
    expect(pc.log.filter((l) => l.tool === 'doc_open')).toHaveLength(1);
  });

  it('asks a PhotoCraft that alone knows its folders, and says its refusal in the same words', async () => {
    const { pc, run } = setup('bridge');
    const outside = join(root, 'Drive', 'harbor.jpg');
    await run(v, outside);
    expect(pc.log.filter((l) => l.tool === 'doc_open')).toHaveLength(1);

    const call = pc.backend.call.bind(pc.backend);
    vi.spyOn(pc.backend, 'call').mockImplementation(async (tool, params) => {
      if (tool !== 'doc_open') return call(tool, params) as never;
      throw new PhotoCraftError(
        'PhotoCraft refused doc_open: {"error":"automation path rejected: absolute paths must be inside an automation read root"}',
        'command_failed'
      );
    });
    const e = await refused(run(v, join(root, 'Drive', 'other.jpg')));
    expect(e.code).toBe('bad_input');
    expect(e.message).toMatch(/^file_path is outside the folders PhotoCraft may read/);
  });
});

describe('the folders of an open PhotoCraft window, which can change while connected', () => {
  const files: Array<[string, string, string, Record<string, unknown>]> = [
    ['open_photo', 'default', 'harbor.jpg', {}],
    ['open_photo', 'default', 'harbor.CR2', {}],
    ['develop', 'open_raw', 'harbor.CR2', { op: 'open_raw' }],
    ['place_image', 'file', 'harbor.jpg', {}],
    ['saved_selection', 'import', 'mask.png', { op: 'import', name: 'Subject' }],
  ];
  function window(folders: string[]) {
    const raw = fakeLibRaw();
    setRawMachine(() => ({
      discover: { platform: 'linux', env: {}, isFile: () => false, readDir: () => [] },
      libraw: FAKE_TOOLS,
      run: raw.run,
    }));
    const granted = { read_folders: folders };
    const pc = fakePhotoCraft({
      layers: [],
      mode: 'auto',
      readRoots: [root],
      agentFolders: () => granted,
    });
    setPhotoCraft(pc.backend);
    const run = (verb: string, op: string, args: Record<string, unknown>) =>
      photocraftAdapter.bindings[verb]![op]!.run(args, {
        doc: { editor: 'photocraft', id: '0' },
        invoke: async (): Promise<never> => {
          throw new Error('no tools');
        },
        has: () => false,
      });
    return { pc, raw, granted, run };
  }

  it.each(files)('%s (%s) takes %s once its folder is allowed', async (verb, op, name, more) => {
    const { pc, raw, granted, run } = window([photos]);
    const args = { ...more, file_path: join(root, 'Drive', name) };
    const e = await refused(run(verb, op, args));
    expect(e.code).toBe('bad_input');
    expect(e.message).toContain(photos);
    expect(pc.log.some((l) => l.tool === 'doc_open')).toBe(false);
    expect(raw.calls).toEqual([]);

    granted.read_folders = [photos, join(root, 'Drive')];
    await expect(run(verb, op, args)).resolves.toBeDefined();
    expect(pc.log.filter((l) => l.tool === 'command_list' && l.args.compact)).toHaveLength(1);
  });

  it.each(files)(
    '%s (%s) refuses %s once its folder is taken away',
    async (verb, op, name, more) => {
      const { raw, granted, run } = window([photos]);
      const args = { ...more, file_path: join(photos, name) };
      await expect(run(verb, op, args)).resolves.toBeDefined();
      const read = raw.calls.length;
      granted.read_folders = [join(root, 'Drive')];
      const e = await refused(run(verb, op, args));
      expect(e.message).toContain(join(root, 'Drive'));
      expect(raw.calls).toHaveLength(read);
    }
  );
});
