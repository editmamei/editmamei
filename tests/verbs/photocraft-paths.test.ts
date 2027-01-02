/**
 * PhotoCraft's file-path fields follow the engine's local-path rule: a network share or relative
 * path is refused before PhotoCraft or the file system sees it, as in the other editors.
 * export_photo also takes a bare name, placed in the output folder, and refuses to replace an
 * existing file unless told to.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { CORE_VERBS } from '@editmamei/verbs/catalog.ts';
import { checkVerbArgs } from '@editmamei/verbs/check-args.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { setPathPlatformForTests } from '@editmamei/utils/local-path.ts';
import { fakePhotoCraft } from '../fixtures/photocraft-fake.ts';

const CTX = {
  doc: { editor: 'photocraft' as const, id: '0' },
  invoke: async (tool: string): Promise<never> => {
    throw new Error(`a direct binding called the tool ${tool}`);
  },
  has: () => false,
};

async function run(verbName: string, op: string, args: Record<string, unknown>) {
  const verb = CORE_VERBS.find((v) => v.name === verbName)!;
  return photocraftAdapter.bindings[verbName]![op]!.run(checkVerbArgs(verb, op, args), CTX);
}

/** A network share written each way Windows takes it. */
const SHARES = ['\\\\server\\share', '//server/share'];
const NETWORK = /network shares/;
const RELATIVE = /must be an absolute path/;

afterEach(() => setPhotoCraft(undefined));
afterAll(() => setPathPlatformForTests(undefined));

describe('PhotoCraft file paths', () => {
  setPathPlatformForTests('win32');

  const fields: Array<[string, string, (path: string) => Record<string, unknown>]> = [
    ['open_photo', 'default', (p) => ({ file_path: `${p}/photo.jpg` })],
    ['place_image', 'file', (p) => ({ file_path: `${p}/logo.png` })],
    ['export_photo', 'default', (p) => ({ file_path: `${p}/out.jpg` })],
    ['add_effect', 'displace', (p) => ({ type: 'displace', file_path: `${p}/map.psd` })],
    ['add_effect', 'color_lookup', (p) => ({ type: 'color_lookup', lut: `${p}/film.cube` })],
    ['add_adjustment', 'color_lookup', (p) => ({ type: 'color_lookup', lut: `${p}/film.cube` })],
  ];
  const refused: Array<[string, string, Record<string, unknown>, RegExp]> = [
    ...fields.flatMap(([verb, op, args]) =>
      SHARES.map(
        (share) =>
          [verb, op, args(share), NETWORK] as [string, string, Record<string, unknown>, RegExp]
      )
    ),
    ['open_photo', 'default', { file_path: 'photo.jpg' }, RELATIVE],
    ['add_effect', 'color_lookup', { type: 'color_lookup', lut: 'looks/film.cube' }, RELATIVE],
    ['add_adjustment', 'color_lookup', { type: 'color_lookup', lut: 'looks/film.cube' }, RELATIVE],
  ];

  it.each(refused)(
    '%s %s refuses %j before reaching PhotoCraft',
    async (verb, op, args, message) => {
      const pc = fakePhotoCraft({ mode: 'headless', layers: [{ name: 'Photo' }] });
      setPhotoCraft(pc.backend);
      await expect(run(verb, op, args)).rejects.toMatchObject({
        code: 'bad_input',
        message: expect.stringMatching(message),
      });
      // Reads of the document may come first; the path itself never reaches PhotoCraft.
      expect(JSON.stringify(pc.log)).not.toMatch(/server|film\.cube|photo\.jpg/);
      expect(pc.sent).toEqual([]);
    }
  );

  it('takes a name with %20 in it as written, which PhotoCraft does not decode', async () => {
    setPathPlatformForTests(undefined);
    try {
      const photo = join(tmpdir(), 'my%20photo.jpg');
      const look = join(tmpdir(), 'my%20look.cube');
      const calls: Array<[string, string, Record<string, unknown>]> = [
        ['open_photo', 'default', { file_path: photo }],
        ['place_image', 'file', { file_path: photo }],
        ['export_photo', 'default', { file_path: 'my%20photo.psd' }],
        ['add_adjustment', 'color_lookup', { type: 'color_lookup', lut: look }],
        ['add_effect', 'displace', { type: 'displace', file_path: photo }],
      ];
      for (const [verb, op, args] of calls) {
        const pc = fakePhotoCraft({ mode: 'headless', layers: [{ name: 'Photo', smart: true }] });
        setPhotoCraft(pc.backend);
        const file = String(args.file_path ?? args.lut);
        const full = verb === 'export_photo' ? join(pc.backend.writeRoot, file) : file;
        await run(verb, op, { ...args, ...(args.lut ? {} : { file_path: full }) });
        expect(JSON.stringify([pc.log, pc.sent]), verb).toContain(JSON.stringify(full));
      }
    } finally {
      setPathPlatformForTests('win32');
    }
  });

  it('export_photo takes a bare name inside the output folder', async () => {
    const pc = fakePhotoCraft({ mode: 'headless', layers: [{ name: 'Photo' }] });
    setPhotoCraft(pc.backend);
    await run('export_photo', 'default', { file_path: 'out/plain.psd' });
    expect(pc.log.find((l) => l.tool === 'doc_save')?.args.path).toBe(
      join(pc.backend.writeRoot, 'out', 'plain.psd')
    );
  });

  it('export_photo refuses a bare name that is a stream or device name', async () => {
    for (const file_path of ['photo.jpg:hidden.jpg', 'out/CON.jpg']) {
      const pc = fakePhotoCraft({ mode: 'headless', layers: [{ name: 'Photo' }] });
      setPhotoCraft(pc.backend);
      await expect(run('export_photo', 'default', { file_path })).rejects.toMatchObject({
        code: 'bad_input',
      });
      expect(pc.log.some((l) => l.tool === 'doc_save' || l.tool === 'doc_export')).toBe(false);
    }
  });

  it('export_photo refuses to replace a file unless overwrite is set', async () => {
    const pc = fakePhotoCraft({ mode: 'headless', layers: [{ name: 'Photo' }] });
    setPhotoCraft(pc.backend);
    mkdirSync(join(pc.backend.writeRoot, 'out'), { recursive: true });
    writeFileSync(join(pc.backend.writeRoot, 'out', 'taken.psd'), '');
    await expect(
      run('export_photo', 'default', { file_path: 'out/taken.psd' })
    ).rejects.toMatchObject({
      code: 'bad_input',
      message: expect.stringMatching(/exists\. Pass overwrite true/),
    });
    expect(pc.log.some((l) => l.tool === 'doc_save')).toBe(false);
    await run('export_photo', 'default', { file_path: 'out/taken.psd', overwrite: true });
    expect(pc.log.some((l) => l.tool === 'doc_save')).toBe(true);
  });
});
