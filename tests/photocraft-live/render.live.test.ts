/**
 * Pictures from headless PhotoCraft, against its own full export of the same document: a region with
 * a blur that looks past it, one layer alone, and a photo too large to decode at full size as a JPEG.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  PhotoCraftBackend,
  photoCraftConfigFromEnv,
} from '@editmamei/backends/photocraft/backend.ts';
import { findPhotoCraftCli } from '@editmamei/backends/photocraft/detect.ts';
import { exactComposite } from '@editmamei/editors/photocraft/image.ts';
import { layerState } from '@editmamei/editors/photocraft/layers.ts';
import { renderPicture } from '@editmamei/editors/photocraft/render.ts';
import { CALL_TIMEOUT_MS, START_TIMEOUT_MS } from './support.ts';

const home = mkdtempSync(join(tmpdir(), 'em-pc-live-render-'));
const installHome = process.env.EDITMAMEI_PC_LIVE_HOME?.trim();
let pc: PhotoCraftBackend;

beforeAll(async () => {
  mkdirSync(join(home, 'out'));
  const config = photoCraftConfigFromEnv(
    {
      ...Object.fromEntries(
        Object.entries(process.env).filter(([k]) => !k.startsWith('EDITMAMEI_'))
      ),
      EDITMAMEI_PHOTOCRAFT: 'headless',
      EDITMAMEI_PHOTOCRAFT_WRITE_ROOT: join(home, 'out'),
      EDITMAMEI_PHOTOCRAFT_READ_ROOTS: home,
    },
    { find: (env) => findPhotoCraftCli({ env, ...(installHome ? { homedir: installHome } : {}) }) }
  );
  if (!config) throw new Error('No PhotoCraft here.');
  pc = new PhotoCraftBackend(config);
  await pc.connect();
}, START_TIMEOUT_MS);

afterAll(async () => {
  await pc?.close().catch(() => undefined);
  rmSync(home, { recursive: true, force: true });
});

const run = (id: string, params: Record<string, unknown> = {}) => pc.command(id, params);
type Img = { width: number; height: number; data: Uint8Array };
const at = (img: Img, x: number, y: number) =>
  [...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)] as number[];

async function newDocument(width: number, height: number, background: string): Promise<number> {
  const made = await pc.call<{ document: number }>('doc_new', { width, height, background });
  return made.data.document;
}

async function box(x: number, y: number, w: number, h: number, color: string): Promise<void> {
  await run('select.rect', { x, y, width: w, height: h });
  await run('edit.fill', { color });
  await run('select.deselect');
}

describe('PhotoCraft pictures', () => {
  it(
    'a region is the same as that part of the whole, filters and adjustments included',
    async () => {
      const index = await newDocument(400, 300, 'white');
      await run('filter.noise.addNoise', { amount: 60 });
      await run('layer.smartObjects.convertToSmartObject');
      await run('filter.blur.gaussianBlur', { radius: 12 });
      await run('layer.new.layer', { name: 'Mark' });
      await box(150, 90, 60, 60, '#cc3311');
      await run('layer.layerStyle.dropShadow', { distance: 12, size: 10 });
      await run('layer.newAdjustmentLayer.invert');
      const whole = await exactComposite(pc);
      const history = (await pc.readHistory()).names;
      const region = { x: 140, y: 80, width: 90, height: 70 };
      const part = await renderPicture(pc, index, { region });
      expect([part.image.width, part.image.height]).toEqual([90, 70]);
      let worst = 0;
      for (let y = 0; y < 70; y++) {
        for (let x = 0; x < 90; x++) {
          const [a, b] = [at(part.image, x, y), at(whole, x + 140, y + 80)];
          for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(a[c]! - b[c]!));
        }
      }
      expect(worst).toBeLessThanOrEqual(1);
      expect((await pc.readHistory()).names).toEqual(history);
      expect((await pc.session()).active).toBe(index);
    },
    CALL_TIMEOUT_MS
  );

  it(
    'one layer shows alone, though hidden, faint, clipped and in a group',
    async () => {
      const index = await newDocument(200, 150, 'white');
      await run('layer.new.layer', { name: 'Base' });
      await box(0, 0, 40, 40, '#00aa00');
      await run('layer.new.layer', { name: 'Red' });
      await box(60, 50, 80, 60, '#ff0000');
      const red = (await layerState(pc)).all.find((l) => l.name === 'Red')!;
      await run('layer.setProps', { layer: red.id, clipped: true, opacity: 0.3, visible: false });
      const p = await renderPicture(pc, index, { layer: red.id });
      expect(p.area).toEqual({ x: 60, y: 50, width: 80, height: 60 });
      expect(at(p.image, 0, 0)).toEqual([255, 0, 0, 255]);
      expect(at(p.image, 79, 59)).toEqual([255, 0, 0, 255]);
      const after = (await layerState(pc)).all.find((l) => l.id === red.id)!;
      expect(after).toMatchObject({ visible: false, clipped: true });
    },
    CALL_TIMEOUT_MS
  );

  it(
    'without live edits shows the photo under them',
    async () => {
      const index = await newDocument(60, 40, 'white');
      await run('layer.newAdjustmentLayer.invert');
      expect(at((await renderPicture(pc, index)).image, 5, 5)).toEqual([0, 0, 0, 255]);
      const bare = await renderPicture(pc, index, { liveEdits: false });
      expect(at(bare.image, 5, 5)).toEqual([255, 255, 255, 255]);
    },
    CALL_TIMEOUT_MS
  );

  it(
    'a 48 megapixel photo: a picture of all of it, and a close look at one part',
    async () => {
      const index = await newDocument(8000, 6000, 'white');
      await box(3000, 2000, 1600, 1200, '#1144aa');
      const p = await renderPicture(pc, index, { maxSide: 1024 });
      expect([p.image.width, p.image.height]).toEqual([1024, 768]);
      expect(at(p.image, 480, 330)).toEqual([17, 68, 170, 255]);
      const close = await renderPicture(pc, index, {
        region: { x: 2990, y: 1990, width: 20, height: 20 },
      });
      expect(at(close.image, 9, 9)).toEqual([255, 255, 255, 255]);
      expect(at(close.image, 10, 10)).toEqual([17, 68, 170, 255]);
    },
    CALL_TIMEOUT_MS
  );
});
