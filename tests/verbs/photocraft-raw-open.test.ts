/**
 * open_photo and develop op=open_raw on a raw file in PhotoCraft: developed first, and only from the
 * folders it may read.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { CORE_VERBS } from '@editmamei/verbs/catalog.ts';
import { checkVerbArgs } from '@editmamei/verbs/check-args.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { setRawMachine } from '@editmamei/verbs/raw-develop.ts';
import { fakePhotoCraft } from '../fixtures/photocraft-fake.ts';
import { FAKE_TOOLS, fakeLibRaw } from '../fixtures/fake-libraw.ts';

let root: string;
let photos: string;
beforeAll(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'em-raw-open-')));
  photos = join(root, 'Photos');
  for (const d of ['Photos', 'Private']) mkdirSync(join(root, d));
  for (const f of ['Photos/harbor.CR2', 'Private/other.CR2']) writeFileSync(join(root, f), 'raw');
});
afterAll(() => rmSync(root, { recursive: true, force: true }));
afterEach(() => {
  setPhotoCraft(undefined);
  setRawMachine(undefined);
});

function setup() {
  const raw = fakeLibRaw();
  setRawMachine(() => ({
    discover: { platform: 'linux', env: {}, isFile: () => false, readDir: () => [] },
    libraw: FAKE_TOOLS,
    run: raw.run,
  }));
  const pc = fakePhotoCraft({ layers: [{ name: 'Photo' }], readRoots: [photos] });
  setPhotoCraft(pc.backend);
  const run = (name: string, op: string) => (args: Record<string, unknown>) =>
    photocraftAdapter.bindings[name]![op]!.run(
      checkVerbArgs(
        CORE_VERBS.find((v) => v.name === name)!,
        op,
        args
      ),
      {
        doc: { editor: 'photocraft', id: '0' },
        invoke: async (tool: string): Promise<never> => {
          throw new Error(`called ${tool}`);
        },
        has: () => false,
      }
    );
  return { raw, pc, open: run('open_photo', 'default'), develop: run('develop', 'open_raw') };
}

describe('open_photo on a raw file in PhotoCraft', () => {
  it('develops it at 16 bits and opens the picture under the photo’s name', async () => {
    const { raw, pc, open } = setup();
    const r = await open({ file_path: join(photos, 'harbor.CR2') });
    expect(r.structuredContent).toMatchObject({ name: 'harbor.tiff', bit_depth: 16 });
    expect(String(r.structuredContent?.document)).toMatch(/^pc:\d+$/);
    expect(raw.decodeCalls()).toHaveLength(1);
    expect(raw.decodeCalls()[0].args).toContain('-6');
    const opened = pc.log.filter((l) => l.tool === 'doc_open').map((l) => String(l.args.path));
    expect(opened).toHaveLength(1);
    expect(opened[0]).not.toMatch(/CR2/);
  });

  it('takes 8 bits, and says that 32 is not to be had', async () => {
    const { raw, open } = setup();
    const file_path = join(photos, 'harbor.CR2');
    await open({ file_path, bit_depth: 8 });
    expect(raw.decodeCalls()[0].args).not.toContain('-6');
    await expect(open({ file_path, bit_depth: 32 })).rejects.toMatchObject({
      code: 'unsupported_field',
    });
  });

  it('develop op=open_raw develops one from those folders with its settings', async () => {
    const { raw, develop } = setup();
    const r = await develop({
      op: 'open_raw',
      file_path: join(photos, 'harbor.CR2'),
      exposure: 0.5,
    });
    expect(r.structuredContent).toMatchObject({ name: 'harbor.tiff', settings: { exposure: 0.5 } });
    expect(raw.decodeCalls()).toHaveLength(1);
  });

  it.each([
    ['open_photo', 'open'],
    ['develop op=open_raw', 'develop'],
  ] as const)('%s runs no developer on a file outside the folders it may read', async (_n, by) => {
    const said = new Set<string>();
    for (const f of [
      join(root, 'Private', 'other.CR2'),
      join(root, 'Private', 'none.CR2'),
      `${photos}/../Private/other.CR2`,
    ]) {
      const { raw, pc, ...run } = setup();
      await expect(
        run[by]({ ...(by === 'develop' ? { op: 'open_raw' } : {}), file_path: f }).catch(
          (e: Error) => {
            said.add(e.message.replace(/\(.*\)/, ''));
            throw e;
          }
        )
      ).rejects.toMatchObject({ code: 'bad_input' });
      expect(raw.calls).toEqual([]);
      expect(pc.log.some((l) => l.tool === 'doc_open')).toBe(false);
    }
    // The same words whether or not the file is there.
    expect(said.size).toBe(1);
  });
});
