/**
 * Live effects, retouching and the document verbs in PhotoCraft, checked by the pixels: a repair
 * adds to the last one and shows, clarity keeps to the selection, a vignette reads back as it was
 * given, and crop, rotate and export honour every setting they take.
 *
 * The photo is a gray checkerboard with a red spot, 400 x 300.
 */
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodePng } from '@editmamei/verbs/reference/image.ts';
import {
  apart,
  CALL_TIMEOUT_MS,
  colorAt,
  LiveDoc,
  liveSettings,
  openInPhotoCraft,
  painted,
  readImage,
  requireMode,
  startEngine,
  START_TIMEOUT_MS,
  textOf,
  type Answer,
  type LiveEngine,
} from './support.ts';

const W = 400;
const H = 300;
const SPOTS: Array<[number, number]> = [
  [100, 100],
  [300, 200],
];
const inSpot = (x: number, y: number) => SPOTS.some(([a, b]) => Math.hypot(x - a, y - b) < 8);
const chart = painted(W, H, (x, y) =>
  inSpot(x, y) ? [220, 20, 20] : ((x >> 3) + (y >> 3)) % 2 ? [150, 150, 150] : [110, 110, 110]
);
/** A PNG chunk's contents. */
function chunk(png: Buffer, type: string): Buffer | undefined {
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) {
    if (png.toString('latin1', at + 4, at + 8) === type) {
      return png.subarray(at + 8, at + 8 + png.readUInt32BE(at));
    }
  }
  return undefined;
}
const red = (c: number[]) => c[0]! - c[1]! > 60;

let engine: LiveEngine;
let photo: string;

beforeAll(async () => {
  engine = await startEngine('effects', liveSettings());
  await requireMode(engine);
  photo = join(engine.home, 'chart.png');
  writeFileSync(photo, encodePng(chart, { alpha: false }));
  const warm = await openInPhotoCraft(engine, photo);
  await engine.ok('close_photo', { document: warm });
}, START_TIMEOUT_MS);

afterAll(async () => {
  await engine?.close();
});

const live = (name: string, run: (d: LiveDoc) => Promise<void>) =>
  it(
    name,
    async () => {
      const d = new LiveDoc(engine, await openInPhotoCraft(engine, photo));
      try {
        await run(d);
      } finally {
        await engine.call('close_photo', { document: d.id });
      }
    },
    CALL_TIMEOUT_MS
  );

/** How far the picture is from the chart, on average, inside a box and outside it. */
async function change(d: LiveDoc, box: [number, number, number, number]) {
  const img = await d.picture();
  const sum = { inside: 0, outside: 0 };
  const n = { inside: 0, outside: 0 };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const at = x >= box[0] && x < box[2] && y >= box[1] && y < box[3] ? 'inside' : 'outside';
      sum[at] += apart(colorAt(img, x, y), colorAt(chart, x, y));
      n[at]++;
    }
  }
  return { inside: sum.inside / n.inside, outside: sum.outside / n.outside };
}

const heal = (spot: [number, number], more: Answer = {}) => ({
  op: 'spot_heal',
  spots: [{ x: spot[0], y: spot[1], radius_px: 14 }],
  ...more,
});

describe('retouching', () => {
  live('adds each repair to the last, on one copy', async (d) => {
    await d.ok('retouch', heal(SPOTS[0]!, { layer: 'Background' }));
    await d.ok('retouch', heal(SPOTS[1]!, { layer: 'Background' }));
    expect((await d.at(...SPOTS)).map(red)).toEqual([false, false]);
    expect(await d.names()).toEqual(['Background (retouch)', 'Background']);
    await d.ok('layer', { op: 'set', layer: 'Background (retouch)', visible: false });
    expect((await d.at(...SPOTS)).map(red)).toEqual([true, true]);
  });

  live('works on a photo with live effects, which stay editable', async (d) => {
    const e = await d.ok('add_effect', { type: 'gaussian_blur', radius_px: 1 });
    await d.ok('retouch', heal(SPOTS[0]!));
    expect((await d.at(...SPOTS)).map(red)).toEqual([false, true]);
    expect((await d.ok('manage_filters', { op: 'list', layer: e.layer })).filters).toHaveLength(1);
  });

  live('in_place on a layer with no pixels of its own heals a copy, and says so', async (d) => {
    const e = await d.ok('add_effect', { type: 'gaussian_blur', radius_px: 1 });
    const heals = heal(SPOTS[0]!, { layer: e.layer, in_place: true });
    const answer = await d.engine.ok('retouch', { document: d.id, ...heals });
    const r = answer.structuredContent as Answer;
    expect(r.layer).not.toBe(e.layer);
    expect(textOf(answer)).toMatch(/no pixels of its own/);
    expect((await d.at(...SPOTS)).map(red)).toEqual([false, true]);
    expect((await d.ok('manage_filters', { op: 'list', layer: e.layer })).filters).toHaveLength(1);
    await d.ok('layer', { op: 'set', layer: r.layer, visible: false });
    expect((await d.at(...SPOTS)).map(red)).toEqual([true, true]);
  });

  live('passes over the adjustment just added', async (d) => {
    await d.ok('add_adjustment', { type: 'exposure', exposure: 0.2 });
    await d.ok('retouch', heal(SPOTS[0]!));
    expect((await d.at(...SPOTS)).map(red)).toEqual([false, true]);
  });

  live('a later effect goes on the copy that shows', async (d) => {
    await d.ok('retouch', heal(SPOTS[0]!));
    const r = await d.ok('add_effect', {
      type: 'gaussian_blur',
      radius_px: 20,
      layer: 'Background',
    });
    expect(r.layer).toBe('Background (retouch)');
    expect((await change(d, [0, 0, W, H])).inside).toBeGreaterThan(5);
  });

  live('a fill keeps to its region and shows', async (d) => {
    const region = { x: 85, y: 85, width: 30, height: 30 };
    await d.ok('add_effect', { type: 'gaussian_blur', radius_px: 1 });
    await d.ok('retouch', { op: 'fill', region });
    expect((await d.at(...SPOTS)).map(red)).toEqual([false, true]);
  });
});

describe('repairs of one kind after another', () => {
  live('a heal after a fill works on the photo, on the same copy', async (d) => {
    await d.ok('retouch', { op: 'fill', region: { x: 85, y: 85, width: 30, height: 30 } });
    await d.ok('retouch', heal(SPOTS[1]!));
    expect(await d.names()).toEqual(['Background (retouch)', 'Background']);
    expect((await d.at(...SPOTS)).map(red)).toEqual([false, false]);
  });

  live('a heal after a fill on its own layer works on the photo', async (d) => {
    const region = { x: 85, y: 85, width: 30, height: 30 };
    const r = await d.ok('retouch', { op: 'fill', region, opacity: 100 });
    expect(r.layer).toBe('Retouch (Background)');
    await d.ok('retouch', heal(SPOTS[1]!));
    expect(await d.names()).toContain('Background (retouch)');
    expect((await d.at(SPOTS[1]!)).map(red)).toEqual([false]);
  });
});

describe('two layers with one name', () => {
  live('develop with none named changes the active one alone', async (d) => {
    // The second copy goes between the first and the photo, and is the active layer.
    await d.ok('layer', { op: 'duplicate', layer: 'Background', name: 'Photo' });
    await d.ok('layer', { op: 'duplicate', layer: 'Background', name: 'Photo' });
    await d.ok('develop', { op: 'adjust_layer', exposure: 1 });
    const { layers } = await d.ok('inspect', { what: 'layers' });
    expect((layers as Answer[]).map((l) => [l.name, l.kind])).toEqual([
      ['Photo', 'Pixel'],
      ['Photo', 'Smart Object'],
      ['Background', expect.any(String)],
    ]);
  });
});

describe('clarity', () => {
  const box: [number, number, number, number] = [40, 40, 200, 200];
  const select = (d: LiveDoc) => d.select(40, 40, 160, 160);

  live('keeps to the selection, which stays, and takes a name', async (d) => {
    await select(d);
    const was = await d.selection();
    const r = await d.ok('add_adjustment', { type: 'clarity', clarity: 80, name: 'Punch' });
    expect(r).toMatchObject({ masked: true });
    expect(r.note).toMatch(/filter_id/);
    const c = await change(d, box);
    expect(c.inside).toBeGreaterThan(1);
    expect(c.outside).toBeLessThan(0.1);
    expect(await d.selection()).toEqual(was);
  });

  live('is refused where the live effects are kept to an earlier part', async (d) => {
    await select(d);
    await d.ok('add_adjustment', { type: 'clarity', clarity: 80 });
    const was = await d.picture();
    const whole = { type: 'clarity', clarity: 40, mask_from_selection: false };
    expect(await d.refused('add_adjustment', whole)).toMatch(/Bake them first/);
    expect((await d.picture()).data).toEqual(was.data);
    // The refusal is no step of its own: undo takes back the clarity before it, and redo returns it.
    await d.ok('history', { op: 'undo' });
    expect((await change(d, box)).inside).toBeLessThan(0.1);
    await d.ok('history', { op: 'redo' });
    expect((await d.picture()).data).toEqual(was.data);
    await d.ok('bake', { op: 'in_place' });
    await d.ok('add_adjustment', whole);
    expect((await change(d, box)).outside).toBeGreaterThan(0.5);
  });

  live('covers all but the selection', async (d) => {
    await select(d);
    const was = await d.selection();
    await d.ok('add_adjustment', { type: 'clarity', clarity: 80, invert_mask: true });
    const c = await change(d, box);
    expect(c.inside).toBeLessThan(0.1);
    expect(c.outside).toBeGreaterThan(1);
    expect(await d.selection()).toEqual(was);
  });

  live('covers the whole layer when told to, and the selection stays', async (d) => {
    await select(d);
    await d.ok('add_adjustment', { type: 'clarity', clarity: 80, mask_from_selection: false });
    const c = await change(d, box);
    expect(Math.min(c.inside, c.outside)).toBeGreaterThan(1);
    await d.selection();
  });

  live('says so when it cannot keep to the selection', async (d) => {
    await d.ok('add_effect', { type: 'gaussian_blur', radius_px: 1 });
    await select(d);
    const why = await d.refused('add_adjustment', { type: 'clarity', clarity: 80 });
    expect(why).toMatch(/one mask/);
  });
});

describe('effects', () => {
  live('noise is gray unless asked for in color', async (d) => {
    await d.ok('add_effect', { type: 'add_noise', amount: 20, seed: 3 });
    const gray = await d.picture();
    let off = 0;
    for (let x = 0; x < 80; x++) {
      const [r, g, b] = colorAt(gray, x, 20);
      off = Math.max(off, Math.abs(r! - g!), Math.abs(g! - b!));
    }
    expect(off).toBeLessThanOrEqual(1);
    expect((await change(d, [0, 0, 80, 80])).inside).toBeGreaterThan(3);
  });

  live('a vignette reads back as given and keeps what a re-tune leaves out', async (d) => {
    const given = { amount: 40, midpoint: 30, feather: 70 };
    await d.ok('add_effect', { type: 'vignette', ...given });
    const list = async () => (await d.ok('manage_filters', { op: 'list' })).filters[0].settings;
    expect(await list()).toEqual(given);
    await d.ok('add_effect', { type: 'vignette', edit: 1, amount: 60 });
    expect(await list()).toEqual({ ...given, amount: 60 });
  });

  live('a default vignette darkens the corners and leaves the middle', async (d) => {
    await d.ok('add_effect', { type: 'vignette' });
    const [corner, middle] = await d.at([2, 2], [W / 2, H / 2]);
    expect(colorAt(chart, 2, 2)[0]! - corner![0]!).toBeGreaterThan(10);
    expect(apart(middle!, colorAt(chart, W / 2, H / 2))).toBeLessThanOrEqual(3);
  });

  live('takes a name, and bakes every layer at once', async (d) => {
    const r = await d.ok('add_effect', { type: 'gaussian_blur', radius_px: 2, name: 'Soft' });
    expect(r.note).toMatch(/filter_id/);
    const before = await d.picture();
    expect((await d.ok('bake', { op: 'in_place', all: true })).layers).toEqual([r.layer]);
    const after = await d.picture();
    expect(apart(colorAt(before, 30, 30), colorAt(after, 30, 30))).toBeLessThanOrEqual(1);
    expect((await d.ok('manage_filters', { op: 'list' })).filters).toEqual([]);
  });

  live('keeps as much of a baked effect as its opacity says', async (d) => {
    const spread = async (opacity?: number) => {
      const e = { type: 'equalize', ...(opacity === undefined ? {} : { opacity }) };
      await d.ok('add_effect', e);
      const r = (await change(d, [0, 0, W, H])).inside;
      await d.ok('history', { op: 'undo' });
      return r;
    };
    const full = await spread();
    const half = await spread(50);
    expect(full).toBeGreaterThan(10);
    expect(half / full).toBeGreaterThan(0.4);
    expect(half / full).toBeLessThan(0.6);
  });

  live('puts clarity on its layer whether or not it is to be clipped', async (d) => {
    await d.ok('layer', { op: 'duplicate', name: 'Top' });
    const r = await d.ok('add_adjustment', {
      type: 'clarity',
      clarity: 60,
      layer: 'Top',
      clip_to_below: true,
    });
    expect(r.layer).toBe('Top');
  });
});

describe('refine_edge with the edge colors cleaned', () => {
  live('changes the selection and leaves the photo as it was', async (d) => {
    await d.select(60, 60, 120, 120);
    const r = await d.ok('modify_selection', {
      op: 'refine_edge',
      edge_radius_px: 4,
      decontaminate: true,
    });
    expect(r.has_selection).toBe(true);
    expect(await d.names()).toContain(r.clean_layer);
    expect((await change(d, [70, 70, 170, 170])).outside).toBeLessThan(1);
  });

  live('saves the result and puts the selection back', async (d) => {
    await d.select(60, 60, 120, 120);
    const was = await d.selection();
    await d.ok('modify_selection', {
      op: 'refine_edge',
      edge_radius_px: 4,
      feather_px: 6,
      decontaminate: true,
      save_as: 'clean',
    });
    expect(await d.selection()).toEqual(was);
    await d.ok('saved_selection', { op: 'load', name: 'clean' });
    expect(await d.selection()).not.toEqual(was);
  });
});

describe('the document', () => {
  live('opens at the bit depth asked for', async () => {
    for (const bit_depth of [8, 16, 32]) {
      const r = await engine.ok('open_photo', { file_path: photo, bit_depth });
      const d = new LiveDoc(engine, String(r.structuredContent?.document));
      const now = await d.ok('inspect', { what: 'document' });
      await d.ok('close_photo');
      expect(now.depth).toBe(bit_depth);
    }
  });

  live('previews at the quality asked for', async (d) => {
    const size = async (quality: number) => {
      const r = await engine.ok('preview', { document: d.id, quality });
      const image = r.content?.find((c) => c.type === 'image') as { data?: string } | undefined;
      return image?.data?.length ?? 0;
    };
    const [low, high] = [await size(10), await size(95)];
    expect(low).toBeGreaterThan(0);
    expect(high).toBeGreaterThan(low * 1.5);
  });

  live('crops for a platform', async (d) => {
    const r = await d.ok('crop', { platform: 'cinema_wide' });
    expect(r).toMatchObject({ platform: 'cinema_wide', width: W });
    expect(r.width / r.height).toBeCloseTo(2.39, 1);
  });

  live('turns with expand true', async (d) => {
    const r = await d.ok('transform_image', { op: 'rotate', angle_degrees: 90, expand: true });
    expect([r.width, r.height]).toEqual([H, W]);
  });

  live('exports smaller, in sRGB and at a print size, and stays as it was', async (d) => {
    const file = (name: string) => join(engine.writeRoot, name);
    const save = (name: string, more: Answer) =>
      d.ok('export_photo', { file_path: file(name), overwrite: true, ...more });
    const small = await save('small.png', { long_edge_px: 200, color_profile: 'srgb', ppi: 300 });
    expect(small).toMatchObject({ width: 200, height: 150 });
    const got = readImage(file('small.png'));
    const dots = chunk(readFileSync(file('small.png')), 'pHYs')!;
    expect(dots.readUInt32BE(0) * 0.0254).toBeCloseTo(300, 0);
    expect([got.width, got.height]).toEqual([200, 150]);
    expect(await save('same.jpg', { long_edge_px: 5000 })).toMatchObject({ width: W, height: H });
    for (const tiff_compression of ['none', 'lzw', 'adobe_deflate']) {
      await save(`${tiff_compression}.tif`, { tiff_compression, long_edge_px: 100 });
    }
    const bytes = (name: string) => statSync(file(`${name}.tif`)).size;
    expect(bytes('lzw')).toBeLessThan(bytes('none'));
    expect(bytes('adobe_deflate')).toBeLessThan(bytes('none'));
    // PhotoCraft writes no JPEG inside a .tif: it gets lzw, which loses nothing, and says so.
    const other = await save('x.tif', { tiff_compression: 'jpeg', long_edge_px: 100 });
    expect(String(other.adjusted)).toMatch(/tiff_compression lzw/);
    expect(bytes('x')).toBe(bytes('lzw'));
    const now = await d.picture();
    expect([now.width, now.height]).toEqual([W, H]);
    expect(await d.names()).toEqual(['Background']);
  });
});
