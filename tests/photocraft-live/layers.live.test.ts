/**
 * What an edit changes in PhotoCraft, checked by the pixels: an adjustment for one layer changes
 * that layer alone, the selection is there afterwards, every setting the verb takes does
 * something, and a mask edit covers the whole mask whatever is selected.
 *
 * The canvas is a brown Background with a green layer, Top, on its right half.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodePng } from '@editmamei/verbs/reference/image.ts';
import {
  apart,
  CALL_TIMEOUT_MS,
  flat,
  LiveDoc,
  liveSettings,
  openInPhotoCraft,
  requireMode,
  startEngine,
  START_TIMEOUT_MS,
  type Answer,
  type LiveEngine,
} from './support.ts';

const W = 200;
const H = 100;
const BROWN = [128, 96, 64];
const GREEN = [64, 128, 96];
const LEFT: [number, number] = [50, 50];
const RIGHT: [number, number] = [150, 50];

let engine: LiveEngine;
let photo: string;
let half: string;

beforeAll(async () => {
  engine = await startEngine('layers', liveSettings());
  await requireMode(engine);
  photo = join(engine.home, 'brown.png');
  half = join(engine.home, 'green.png');
  writeFileSync(photo, encodePng(flat(W, H, BROWN), { alpha: false }));
  writeFileSync(half, encodePng(flat(W / 2, H, GREEN), { alpha: false }));
  // The first open starts PhotoCraft: give it the long wait once, here.
  const warm = await openInPhotoCraft(engine, photo);
  await engine.ok('close_photo', { document: warm });
}, START_TIMEOUT_MS);

afterAll(async () => {
  await engine?.close();
});

type Out = Answer;

const live = (name: string, run: (d: LiveDoc) => Promise<void>, two = true) =>
  it(
    name,
    async () => {
      const d = new LiveDoc(engine, await openInPhotoCraft(engine, photo));
      try {
        if (two) await d.ok('place_image', { file_path: half, name: 'Top', at: [W / 2, 0] });
        await run(d);
      } finally {
        await engine.call('close_photo', { document: d.id });
      }
    },
    CALL_TIMEOUT_MS
  );

const near = (got: number[], want: number[]) => expect(apart(got, want)).toBeLessThanOrEqual(2);
const moved = (got: number[], from: number[]) => expect(apart(got, from)).toBeGreaterThan(4);

const DARKER = { type: 'exposure', exposure: -1 };

describe('an adjustment for one layer', () => {
  live('changes that layer and nothing below it', async (d) => {
    const r = await d.ok('add_adjustment', { ...DARKER, layer: 'Top' });
    expect(r).toMatchObject({ adjusts_only: 'Top', masked: false });
    const [left, right] = await d.at(LEFT, RIGHT);
    near(left!, BROWN);
    moved(right!, GREEN);
  });

  live('changes the bottom layer and nothing above it', async (d) => {
    await d.ok('add_adjustment', { ...DARKER, layer: 'Background' });
    const [left, right] = await d.at(LEFT, RIGHT);
    moved(left!, BROWN);
    near(right!, GREEN);
  });

  live('goes above the edits the layer has, in the order they were made', async (d) => {
    await d.ok('add_adjustment', { ...DARKER, layer: 'Top', name: 'one' });
    await d.ok('add_adjustment', { type: 'invert', layer: 'Top', name: 'two' });
    expect(await d.names()).toEqual(['two', 'one', 'Top', 'Background']);
  });

  live('changes a whole group and nothing below it', async (d) => {
    await d.ok('layer', { op: 'group', layers: ['Top'], name: 'G' });
    await d.ok('add_adjustment', { ...DARKER, layer: 'G' });
    const [left, right] = await d.at(LEFT, RIGHT);
    near(left!, BROWN);
    moved(right!, GREEN);
  });

  live('on a clipped layer names the layer under it, which changes too', async (d) => {
    // Top on the right half, and Small clipped to it, covering its left part.
    await d.ok('place_image', { file_path: half, name: 'Small', at: [W / 2 - 50, 0] });
    await d.ok('layer', { op: 'set', layer: 'Small', clipped: true });
    await d.ok('layer', { op: 'create', name: 'Over' });
    await d.ok('layer', { op: 'set', layer: 'Over', clipped: true });
    const r = await d.ok('add_adjustment', { ...DARKER, layer: 'Small', name: 'dark' });
    expect(r).toMatchObject({ adjusts: ['Small', 'Top'] });
    expect(await d.names()).toEqual(['Over', 'dark', 'Small', 'Top', 'Background']);
    const [left, small, top] = await d.at(LEFT, [120, 50], [180, 50]);
    near(left!, BROWN);
    moved(small!, GREEN);
    moved(top!, GREEN);
  });

  live('leaves a picture clipped to the layer as it is', async (d) => {
    await d.ok('layer', { op: 'set', layer: 'Top', clipped: true });
    const r = await d.ok('add_adjustment', { ...DARKER, layer: 'Background', name: 'dark' });
    expect(r).toMatchObject({ adjusts_only: 'Background' });
    expect(await d.names()).toEqual(['Top', 'dark', 'Background']);
    const [left, right] = await d.at(LEFT, RIGHT);
    moved(left!, BROWN);
    near(right!, GREEN);
  });

  live('to be clipped to the bottom layer covers all of it', async (d) => {
    await d.select(0, 0, 20, 20);
    await d.ok('add_adjustment', { ...DARKER, layer: 'Background', name: 'corner' });
    await d.ok('add_adjustment', {
      ...DARKER,
      layer: 'Background',
      clip_to_below: true,
      mask_from_selection: false,
    });
    const [left, right] = await d.at(LEFT, RIGHT);
    moved(left!, BROWN);
    near(right!, GREEN);
  });

  live('for all below goes over the clipped edits and is not clipped', async (d) => {
    await d.ok('add_adjustment', { ...DARKER, layer: 'Top', name: 'one' });
    await d.ok('add_adjustment', {
      type: 'invert',
      layer: 'Top',
      name: 'all',
      clip_to_below: false,
    });
    expect(await d.names()).toEqual(['all', 'one', 'Top', 'Background']);
    moved((await d.at(LEFT))[0]!, BROWN);
  });

  live('with none named changes everything below', async (d) => {
    await d.ok('add_adjustment', DARKER);
    const [left, right] = await d.at(LEFT, RIGHT);
    moved(left!, BROWN);
    moved(right!, GREEN);
  });
});

describe('a color layer over a group', () => {
  live('covers the group and goes above it', async (d) => {
    await d.ok('layer', { op: 'group', layers: ['Top'], name: 'G' });
    await d.ok('fill', { op: 'color_layer', color: '#ff0000', layer: 'G', name: 'Red' });
    expect(await d.names()).toEqual(['Red', 'G', 'Top', 'Background']);
    for (const c of await d.at(LEFT, RIGHT)) near(c, [255, 0, 0]);
  });
});

describe('a shape', () => {
  live(
    'takes a new color, and goes where it is told from over the edge',
    async (d) => {
      const region = { x: 20, y: 20, width: 60, height: 40 };
      const made = await d.ok('shape', { op: 'rectangle', region, fill: '#ffff00' });
      const layer = String(made.layer);
      const red = await d.ok('fill', { op: 'color', layer, color: '#ff0000' });
      expect(red).toMatchObject({ recolored: true });
      near((await d.at(LEFT))[0]!, [255, 0, 0]);
      const over = await d.ok('transform_layer', { op: 'move', layer, by: [-50, 0] });
      expect(over.bounds).toEqual({ x: -30, y: 20, width: 60, height: 40 });
      await d.ok('transform_layer', { op: 'move', layer, by: [-100, 0] });
      const back = await d.ok('transform_layer', { op: 'move', layer, to: [100, 50] });
      expect(back.bounds).toEqual({ x: 100, y: 50, width: 60, height: 40 });
      const [inside, before, after] = await d.at([130, 70], [97, 70], [163, 70]);
      near(inside!, [255, 0, 0]);
      near(before!, BROWN);
      near(after!, BROWN);
    },
    false
  );

  live(
    'keeps its left edge when it is made wider from over the edge',
    async (d) => {
      const region = { x: 10, y: 20, width: 40, height: 40 };
      const made = await d.ok('shape', { op: 'rectangle', region, fill: '#ff0000' });
      const layer = String(made.layer);
      await d.ok('transform_layer', { op: 'move', layer, by: [-30, 0] });
      const sized = { op: 'scale', layer, width_percent: 300, height_percent: 100 };
      const wide = await d.ok('transform_layer', { ...sized, anchor: 'top_left' });
      const b = wide.bounds as { x: number; width: number };
      expect(Math.abs(b.x + 20)).toBeLessThanOrEqual(1);
      expect(Math.abs(b.width - 120)).toBeLessThanOrEqual(1);
      const [inside, after] = await d.at([95, 40], [105, 40]);
      near(inside!, [255, 0, 0]);
      near(after!, BROWN);
    },
    false
  );
});

describe('the selection', () => {
  const kept = (name: string, verb: string, args: Out, inside = true) =>
    live(`is still there after ${name}, which covers it alone`, async (d) => {
      await d.select(20, 20, 60, 60);
      const was = await d.selection();
      await d.ok(verb, args);
      expect(await d.selection()).toEqual(was);
      const [there, beside] = await d.at(LEFT, [5, 5]);
      if (inside) moved(there!, BROWN);
      else near(there!, BROWN);
      if (inside) near(beside!, BROWN);
      else moved(beside!, BROWN);
    });
  kept('an adjustment', 'add_adjustment', DARKER);
  kept('an adjustment of all but it', 'add_adjustment', { ...DARKER, invert_mask: true }, false);
  kept('a color layer', 'fill', { op: 'color_layer', color: '#ff0000' });
  kept('a gradient layer', 'fill', {
    op: 'gradient_layer',
    stops: [
      { color: '#ff0000', at: 0 },
      { color: '#0000ff', at: 100 },
    ],
  });

  live('has the same shape after an adjustment', async (d) => {
    const shape = async (adjust: boolean) => {
      await d.ok('select', {
        mode: 'ellipse',
        region: { x: 20, y: 10, width: 90, height: 70 },
        feather_px: 6,
      });
      if (adjust) {
        await d.ok('add_adjustment', { ...DARKER, name: 'dark' });
        await d.ok('layer', { op: 'set', layer: 'dark', visible: false });
      }
      await d.ok('fill', { op: 'color_layer', color: '#ff0000', name: 'red' });
      const img = await d.picture();
      await d.ok('layer', { op: 'delete', layer: 'red' });
      return img.data;
    };
    const [before, after] = [await shape(false), await shape(true)];
    expect(Math.max(...after.map((v, i) => Math.abs(v - before[i]!)))).toBeLessThanOrEqual(2);
  });

  live('is still there after a mask is made of it', async (d) => {
    await d.select(120, 20, 60, 60);
    const was = await d.selection();
    await d.ok('layer_mask', { op: 'create', layer: 'Top' });
    expect(await d.selection()).toEqual(was);
    const [inside, outside] = await d.at(RIGHT, [105, 5]);
    near(inside!, GREEN);
    near(outside!, BROWN);
  });

  live('is not used by an adjustment told to leave it', async (d) => {
    await d.select(20, 20, 60, 60);
    await d.ok('add_adjustment', { ...DARKER, mask_from_selection: false });
    moved((await d.at([5, 5]))[0]!, BROWN);
    await d.selection();
  });
});

describe('a layer mask', () => {
  live('replaces the one the layer had', async (d) => {
    await d.ok('layer_mask', { op: 'create', layer: 'Top', source: 'hide_all' });
    near((await d.at(RIGHT))[0]!, BROWN);
    await d.ok('layer_mask', { op: 'create', layer: 'Top', source: 'reveal_all' });
    near((await d.at(RIGHT))[0]!, GREEN);
  });

  live('is inverted as a whole whatever is selected', async (d) => {
    await d.select(100, 0, 50, 100);
    await d.ok('layer_mask', { op: 'create', layer: 'Top' });
    await d.select(100, 0, 20, 100);
    await d.ok('layer_mask', { op: 'invert', layer: 'Top' });
    const [selected, was, now] = await d.at([110, 50], [140, 50], [180, 50]);
    near(selected!, BROWN);
    near(was!, BROWN);
    near(now!, GREEN);
  });

  live('goes on an adjustment that covers the whole photo', async (d) => {
    await d.ok('add_adjustment', { ...DARKER, name: 'dark' });
    await d.ok('layer_mask', { op: 'invert', layer: 'dark' });
    near((await d.at(LEFT))[0]!, BROWN);
    await d.ok('layer_mask', { op: 'delete', layer: 'dark' });
    moved((await d.at(LEFT))[0]!, BROWN);
  });
});

describe('every setting of an adjustment does something and reads back', () => {
  const setting = (name: string, args: Out, settings: Out) =>
    live(
      name,
      async (d) => {
        await d.ok('add_adjustment', { ...args, name: 'edit' });
        moved((await d.at(LEFT))[0]!, BROWN);
        const layer = await d.ok('inspect', { what: 'layer', layer: 'edit' });
        expect(layer.adjustment).toMatchObject({ type: args.type, settings });
      },
      false
    );
  live(
    'a curve for all colors, without the straight ones of each color',
    async (d) => {
      const points = [
        [0, 0],
        [128, 170],
        [255, 255],
      ];
      await d.ok('add_adjustment', { type: 'curves', points, name: 'edit' });
      moved((await d.at(LEFT))[0]!, BROWN);
      const layer = await d.ok('inspect', { what: 'layer', layer: 'edit' });
      expect(layer.adjustment).toEqual({ type: 'curves', settings: { points } });
    },
    false
  );
  setting(
    'levels on one color',
    { type: 'levels', channel: 'red', gamma: 2 },
    { channels: { red: { gamma: 2 } } }
  );
  setting('exposure offset', { type: 'exposure', exposure: 0, offset: 0.1 }, { offset: 0.1 });
  setting('exposure gamma', { type: 'exposure', exposure: 0, gamma: 2 }, { gamma: 2 });
  for (const type of ['exposure', 'levels']) {
    live(
      `${type} gamma above 1 brightens`,
      async (d) => {
        await d.ok('add_adjustment', { type, gamma: 1.5 });
        const [now] = await d.at(LEFT);
        now!.forEach((v, i) => expect(v).toBeGreaterThan(BROWN[i]! + 4));
      },
      false
    );
  }
  setting(
    'vibrance saturation',
    { type: 'vibrance', vibrance: 0, saturation: 60 },
    { saturation: 60 }
  );
  setting(
    'black and white weights and tint',
    { type: 'black_and_white', weights: { reds: 90, yellows: 90 }, tint: '#c08040' },
    { weights: { reds: 90, yellows: 90 }, tint: '#c08040' }
  );
  setting(
    'color balance without the light kept',
    { type: 'color_balance', cyan_red: 60, preserve_luminosity: false },
    { preserve_luminosity: false }
  );
});
