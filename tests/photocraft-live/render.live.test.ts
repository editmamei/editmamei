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
  /** What a document shows, made by `make`, against the same region of the whole. */
  async function sameAsWhole(make: () => Promise<unknown>): Promise<void> {
    const index = await newDocument(400, 300, 'white');
    await make();
    const whole = await exactComposite(pc);
    const history = (await pc.readHistory()).names;
    const region = { x: 100, y: 100, width: 120, height: 90 };
    const part = (await renderPicture(pc, index, { region, exact: true })).image;
    expect([part.width, part.height]).toEqual([120, 90]);
    let worst = 0;
    for (let y = 0; y < 90; y++) {
      for (let x = 0; x < 120; x++) {
        const [a, b] = [at(part, x, y), at(whole, x + 100, y + 100)];
        for (let c = 0; c < 4; c++) worst = Math.max(worst, Math.abs(a[c]! - b[c]!));
      }
    }
    expect(worst).toBeLessThanOrEqual(1);
    expect((await pc.readHistory()).names).toEqual(history);
    expect((await pc.session()).active).toBe(index);
  }

  /** A layer the region's edge cuts through. */
  const mark = async () => {
    await run('layer.new.layer', { name: 'Mark' });
    await box(60, 60, 100, 80, '#cc3311');
  };
  const cases: Array<[string, () => Promise<unknown>]> = [
    [
      'a blur that looks past it, under an adjustment',
      async () => {
        await run('filter.noise.addNoise', { amount: 60 });
        await run('layer.smartObjects.convertToSmartObject');
        await run('filter.blur.gaussianBlur', { radius: 12 });
        await run('layer.newAdjustmentLayer.invert');
      },
    ],
    [
      'a shadow on a layer its edge cuts',
      async () => {
        await mark();
        await run('layer.layerStyle.dropShadow', { distance: 12, size: 10 });
      },
    ],
    [
      'a shadow that falls into it from a layer outside',
      async () => {
        await run('layer.new.layer', { name: 'Out' });
        await box(40, 120, 55, 40, '#cc3311');
        await run('layer.layerStyle.dropShadow', { distance: 14, size: 6, angle: 180 });
      },
    ],
    [
      'a stroke',
      async () => {
        await mark();
        await run('layer.layerStyle.stroke', { size: 6, color: '#0000ff' });
      },
    ],
    ['a gradient over the canvas', () => run('layer.newFillLayer.gradient', {})],
    [
      'a gradient, with a hidden layer active',
      async () => {
        await run('layer.newFillLayer.gradient', {});
        await mark();
        await run('layer.setProps', { visible: false });
      },
    ],
    [
      'a faint, multiplied gradient in a masked group, under an adjustment',
      async () => {
        await mark();
        await run('layer.newFillLayer.gradient', {});
        await run('layer.setProps', { opacity: 0.6, blend: 'Multiply' });
        await run('layer.groupLayers', { name: 'Set' });
        await run('select.rect', { x: 80, y: 80, width: 200, height: 70 });
        await run('layer.layerMask.revealSelection');
        await run('layer.newAdjustmentLayer.invert');
      },
    ],
    [
      'a gradient clipped to a layer its edge cuts',
      async () => {
        await mark();
        await run('layer.newFillLayer.gradient', {});
        await run('layer.setProps', { clipped: true });
      },
    ],
    [
      'a gradient over clear canvas',
      async () => {
        const all = (await layerState(pc)).all;
        await run('layer.newFillLayer.gradient', {});
        await run('layer.setProps', { opacity: 0.5 });
        await run('layer.setProps', { layer: all[0]!.id, visible: false });
      },
    ],
    [
      'text its edge cuts',
      () => run('type.create', { text: 'Hello there', x: 60, y: 150, size: 50 }),
    ],
  ];
  for (const [what, make] of cases) {
    it(
      `a region is the same as that part of the whole: ${what}`,
      () => sameAsWhole(make),
      CALL_TIMEOUT_MS
    );
  }

  it(
    'a layer in a clipped, faint, hidden group shows alone',
    async () => {
      const index = await newDocument(200, 150, 'white');
      await run('layer.new.layer', { name: 'Base' });
      await box(0, 0, 40, 40, '#00aa00');
      await run('layer.new.layer', { name: 'Red' });
      await box(60, 50, 80, 60, '#ff0000');
      await run('layer.groupLayers', { name: 'Set' });
      const all = (await layerState(pc)).all;
      const [set, red] = ['Set', 'Red'].map((n) => all.find((l) => l.name === n)!);
      await run('layer.setProps', { layer: set!.id, clipped: true, opacity: 0.4, visible: false });
      for (const layer of [red!.id, set!.id]) {
        const p = await renderPicture(pc, index, { layer });
        expect(p.area).toEqual({ x: 60, y: 50, width: 80, height: 60 });
        expect(at(p.image, 40, 30)).toEqual([255, 0, 0, 255]);
      }
    },
    CALL_TIMEOUT_MS
  );

  it(
    'the Background shows alone',
    async () => {
      const index = await newDocument(200, 150, 'white');
      const [background] = (await layerState(pc)).all;
      await mark();
      const p = await renderPicture(pc, index, { layer: background!.id });
      expect(p.area).toEqual({ x: 0, y: 0, width: 200, height: 150 });
      expect(at(p.image, 100, 100)).toEqual([255, 255, 255, 255]);
    },
    CALL_TIMEOUT_MS
  );

  it(
    'a fill layer shows alone, as it is on the whole canvas',
    async () => {
      const index = await newDocument(400, 300, 'white');
      await run('layer.newFillLayer.gradient', {});
      const whole = await exactComposite(pc);
      const fill = (await layerState(pc)).all.find((l) => l.kind === 'Fill')!;
      const region = { x: 100, y: 100, width: 50, height: 50 };
      const p = (await renderPicture(pc, index, { layer: fill.id, region, exact: true })).image;
      let worst = 0;
      for (let y = 0; y < 50; y++) {
        for (let x = 0; x < 50; x++) {
          const [a, b] = [at(p, x, y), at(whole, x + 100, y + 100)];
          for (let c = 0; c < 4; c++) worst = Math.max(worst, Math.abs(a[c]! - b[c]!));
        }
      }
      expect(worst).toBeLessThanOrEqual(1);
    },
    CALL_TIMEOUT_MS
  );

  it(
    'one layer shows alone, though hidden, faint and clipped',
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
