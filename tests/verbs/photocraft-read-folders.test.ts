/** open_photo and place_image in PhotoCraft on a file outside the folders it may read. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { PhotoCraftError } from '@editmamei/backends/photocraft/backend.ts';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { VerbError } from '@editmamei/verbs/types.ts';
import { fakePhotoCraft } from '../fixtures/photocraft-fake.ts';

let root: string;
let photos: string;
beforeAll(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'em-read-folders-')));
  photos = join(root, 'Photos');
  for (const d of ['Photos', 'Drive']) {
    mkdirSync(join(root, d));
    writeFileSync(join(root, d, 'harbor.jpg'), 'jpeg');
  }
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
afterEach(() => setPhotoCraft(undefined));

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
