/**
 * place_image op=cut_out in PhotoCraft, checked by the pixels: what is selected in one document
 * lands in another at the size and place given, masked, in one undo step, and the temporary
 * document is gone. The selection is a rectangle, so no model decides what this test sees.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  PhotoCraftBackend,
  photoCraftConfigFromEnv,
} from '@editmamei/backends/photocraft/backend.ts';
import { findPhotoCraftCli } from '@editmamei/backends/photocraft/detect.ts';
import { withPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { photocraftCutOut as kit } from '@editmamei/verbs/families/layers/cut-out-photocraft.ts';
import { encodePng, type RgbaImage } from '@editmamei/verbs/reference/image.ts';
import type { BindContext } from '@editmamei/verbs/types.ts';
import { readImage, START_TIMEOUT_MS } from './support.ts';

/** Gray `around`, with `value` inside `box` ([x0, y0, x1, y1]). */
function picture(width: number, height: number, around: number, value: number, box: number[]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const v = x >= box[0]! && x < box[2]! && y >= box[1]! && y < box[3]! ? value : around;
      data.set([v, v, v, 255], (y * width + x) * 4);
    }
  }
  return { width, height, data } satisfies RgbaImage;
}

const home = mkdtempSync(join(tmpdir(), 'em-pc-live-cut-out-'));
const out = join(home, 'out');
const cleanEnv = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !k.startsWith('EDITMAMEI_'))
);
let pc: PhotoCraftBackend;

const at = (id: string): BindContext => ({
  doc: { editor: 'photocraft', id },
  invoke: async (): Promise<never> => {
    throw new Error('no tools');
  },
  has: () => false,
});
const run = (verb: string, op: string, args: Record<string, unknown>, id = '0') =>
  photocraftAdapter.bindings[verb]![op]!.run(args, at(id));

beforeAll(async () => {
  mkdirSync(out, { recursive: true });
  const installHome = process.env.EDITMAMEI_PC_LIVE_HOME?.trim() || homedir();
  const config = photoCraftConfigFromEnv(
    {
      ...cleanEnv,
      EDITMAMEI_PHOTOCRAFT: 'headless',
      EDITMAMEI_PHOTOCRAFT_WRITE_ROOT: out,
      EDITMAMEI_PHOTOCRAFT_READ_ROOTS: home,
    },
    { find: (env) => findPhotoCraftCli({ env, homedir: installHome }) }
  );
  if (!config || config.mode !== 'headless') throw new Error('No headless PhotoCraft here.');
  pc = new PhotoCraftBackend(config);
  writeFileSync(
    join(home, 'black.png'),
    encodePng(picture(200, 160, 0, 0, [0, 0, 0, 0]), { alpha: false })
  );
  // White from (20, 10) to (40, 30), on gray.
  writeFileSync(
    join(home, 'thing.png'),
    encodePng(picture(80, 60, 128, 255, [20, 10, 40, 30]), { alpha: false })
  );
}, START_TIMEOUT_MS);

afterAll(async () => {
  await pc?.close();
  rmSync(home, { recursive: true, force: true });
});

it(
  'lands where it is told, masked, in one undo step, and leaves its photo as it was',
  () =>
    withPhotoCraft(pc, async () => {
      await run('open_photo', 'default', { file_path: join(home, 'black.png') });
      await run('open_photo', 'default', { file_path: join(home, 'thing.png') });
      const before = await photocraftAdapter.listDocuments(at('0'));
      const box = { x: 20, y: 10, width: 20, height: 20 };
      await run('select', 'rectangle', { mode: 'rectangle', region: box }, '1');
      const copy = await kit.copy(at('1'), true);
      const size = { width: 80, height: 60 };
      expect(await kit.measure(at(copy.id))).toEqual({ ...size, box });
      // Only the part in a strip, and the whole is still selected after.
      const strip = { x: 0, y: 25, width: 30, height: 10 };
      expect(await kit.measure(at(copy.id), strip)).toEqual({
        ...size,
        box: { x: 20, y: 25, width: 10, height: 5 },
      });
      expect(await kit.measure(at(copy.id))).toEqual({ ...size, box });

      // The thing doubled, at (60, 40): the 10 px kept around it land outside that.
      const keep = { x: 10, y: 0, width: 40, height: 40 };
      const to = { x: 40, y: 20, width: 80, height: 80 };
      expect(await kit.put(at('0'), copy, { keep, to, name: 'Thing' })).toEqual({ layer: 'Thing' });
      await kit.close(at(copy.id));
      const docs = await photocraftAdapter.listDocuments(at('0'));
      expect(docs.map((d) => d.id)).toEqual(before.map((d) => d.id));

      const save = async (name: string, id: string) => {
        const file_path = join(out, name);
        await run('export_photo', 'default', { file_path, overwrite: true }, id);
        return readImage(file_path);
      };
      const img = await save('placed.png', '0');
      const v = (x: number, y: number) => img.data[(y * img.width + x) * 4]!;
      expect([v(62, 42), v(97, 77), v(80, 60)].every((n) => n > 250)).toBe(true);
      // Gray came along behind the mask, and none of it shows.
      expect([v(56, 60), v(104, 60), v(80, 36), v(80, 84)]).toEqual([0, 0, 0, 0]);
      const source = await save('source.png', '1');
      expect(source.data[0]).toBe(128);
      expect((await kit.measure(at('1'))).box).toEqual(box);

      await run('history', 'undo', { op: 'undo' });
      const undone = await save('undone.png', '0');
      expect(Math.max(...undone.data.filter((_, i) => i % 4 < 3))).toBe(0);
    }),
  120_000
);
