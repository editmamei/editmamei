/**
 * PhotoCraft's file-path fields follow the engine's local-path rule: a network share or relative
 * path is refused before PhotoCraft or the file system sees it, as in the other editors.
 * export_photo also takes a bare name, placed in the output folder, and refuses to replace an
 * existing file unless told to.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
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

const SHARE = '\\\\server\\share\\photo.jpg';

afterEach(() => setPhotoCraft(undefined));
afterAll(() => setPathPlatformForTests(undefined));

describe('PhotoCraft file paths', () => {
  setPathPlatformForTests('win32');

  const refused: Array<[string, string, Record<string, unknown>]> = [
    ['open_photo', 'default', { file_path: SHARE }],
    ['open_photo', 'default', { file_path: 'photo.jpg' }],
    ['place_image', 'default', { file_path: SHARE }],
    ['export_photo', 'default', { file_path: '\\\\server\\share\\out.jpg' }],
    ['add_effect', 'displace', { type: 'displace', file_path: '\\\\server\\share\\map.psd' }],
    ['add_effect', 'color_lookup', { type: 'color_lookup', lut: '\\\\server\\share\\film.cube' }],
  ];

  it.each(refused)('%s %s refuses %j before reaching PhotoCraft', async (verb, op, args) => {
    const pc = fakePhotoCraft({ mode: 'headless', layers: [{ name: 'Photo' }] });
    setPhotoCraft(pc.backend);
    await expect(run(verb, op, args)).rejects.toMatchObject({
      code: 'bad_input',
      message: expect.stringMatching(/network shares|absolute path|drive letter|own drives/),
    });
    // Reads of the document may come first; the path itself never reaches PhotoCraft.
    expect(JSON.stringify(pc.log)).not.toContain('server');
    expect(pc.sent).toEqual([]);
  });

  it('export_photo takes a bare name inside the output folder', async () => {
    const pc = fakePhotoCraft({ mode: 'headless', layers: [{ name: 'Photo' }] });
    setPhotoCraft(pc.backend);
    await run('export_photo', 'default', { file_path: 'out/plain.psd' });
    expect(pc.log.some((l) => l.tool === 'doc_save')).toBe(true);
  });

  it('export_photo refuses to replace a file unless overwrite is set', async () => {
    const pc = fakePhotoCraft({ mode: 'headless', layers: [{ name: 'Photo' }] });
    setPhotoCraft(pc.backend);
    mkdirSync(join(pc.backend.writeRoot, 'out'), { recursive: true });
    writeFileSync(join(pc.backend.writeRoot, 'out', 'taken.psd'), '');
    await expect(run('export_photo', 'default', { file_path: 'out/taken.psd' })).rejects.toThrow(
      /exists\. Pass overwrite true/
    );
    expect(pc.log.some((l) => l.tool === 'doc_save')).toBe(false);
    await run('export_photo', 'default', { file_path: 'out/taken.psd', overwrite: true });
    expect(pc.log.some((l) => l.tool === 'doc_save')).toBe(true);
  });
});
