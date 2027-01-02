/**
 * paint and retouch in PhotoCraft against a fake PhotoCraft: strokes sampled into points (curves,
 * closing, jitter), each tool's units, the copy each call paints, and the area fill, patch and
 * move work on, with the selection put back.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { strokePoints } from '@editmamei/editors/photocraft/paint.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { VerbError } from '@editmamei/verbs/types.ts';
import { fakePhotoCraft } from '../fixtures/photocraft-fake.ts';

afterEach(() => setPhotoCraft(undefined));

const ctx = {
  doc: { editor: 'photocraft' as const, id: '0' },
  invoke: async (): Promise<never> => {
    throw new Error('no tools');
  },
  has: () => false,
};

function setup(opts: Parameters<typeof fakePhotoCraft>[0] = {}) {
  const fake = fakePhotoCraft({
    layers: [{ name: 'Logo' }, { name: 'Title', kind: 'Type' }, { name: 'Clean' }],
    ...opts,
  });
  setPhotoCraft(fake.backend);
  const run = (name: string, op: string, args: Record<string, unknown>) =>
    photocraftAdapter.bindings[name]![op]!.run(args, ctx);
  const sent = (id: string) => fake.sent.filter((c) => c.id === id).map((c) => c.params);
  const ids = () => fake.sent.map((c) => c.id);
  return { fake, run, sent, ids };
}

async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof VerbError) return e.message;
    throw e;
  }
  return 'not refused';
}

describe('strokePoints', () => {
  it('keeps straight segments as they are and closes back to the start', () => {
    expect(
      strokePoints(
        [
          [0, 0],
          [10, 0],
        ],
        undefined
      )
    ).toEqual([
      [0, 0],
      [10, 0],
    ]);
    expect(
      strokePoints(
        [
          [0, 0],
          [10, 0],
          [10, 10],
        ],
        undefined,
        true
      ).at(-1)
    ).toEqual([0, 0]);
  });

  it('samples a curved segment, ending exactly on its anchors', () => {
    const pts = strokePoints(
      [
        [0, 0],
        [100, 0],
      ],
      [
        { in: [0, 0], out: [30, -50] },
        { in: [70, -50], out: [100, 0] },
      ]
    );
    expect(pts.length).toBeGreaterThan(8);
    expect(pts[0]).toEqual([0, 0]);
    expect(pts.at(-1)).toEqual([100, 0]);
    expect(Math.min(...pts.map((p) => p[1]))).toBeLessThan(-30);
  });

  it('jitters inner points the same way every time and leaves the ends', () => {
    const line = [
      [0, 0],
      [50, 0],
      [100, 0],
    ] as [number, number][];
    const a = strokePoints(line, undefined, false, 5);
    expect(a).toEqual(strokePoints(line, undefined, false, 5));
    expect(a[0]).toEqual([0, 0]);
    expect(a[2]).toEqual([100, 0]);
    expect(a[1]).not.toEqual([50, 0]);
    expect(Math.abs(a[1]![0] - 50)).toBeLessThanOrEqual(5);
  });
});

describe('PhotoCraft paint', () => {
  const line = [
    [10, 10],
    [60, 10],
  ];

  it('paints a brush stroke on a copy, in PhotoCraft’s 0-1 units', async () => {
    const { run, sent } = setup();
    const r = await run('paint', 'brush', {
      tool: 'brush',
      layer: 'Logo',
      points: line,
      size_px: 12,
      hardness: 50,
      opacity: 80,
      color: '#ff0000',
    });
    expect(sent('layer.duplicate')[0]).toMatchObject({ name: 'Brush Stroke (Logo)' });
    expect(sent('paint.stroke')[0]).toEqual({
      points: line,
      size: 12,
      hardness: 0.5,
      opacity: 0.8,
      color: '#ff0000',
    });
    expect(r.structuredContent).toEqual({ layer: 'Brush Stroke (Logo)' });
  });

  it('dodges in 0-100 on the layer itself with in_place, and erases with the brush', async () => {
    const { run, sent } = setup();
    await run('paint', 'dodge', {
      tool: 'dodge',
      layer: 'Logo',
      points: line,
      size_px: 40,
      opacity: 30,
      in_place: true,
    });
    expect(sent('layer.duplicate')).toEqual([]);
    expect(sent('paint.dodge')[0]).toMatchObject({
      size: 40,
      opacity: 30,
      layer: expect.any(Number),
    });
    await run('paint', 'eraser', { tool: 'eraser', layer: 'Logo', points: line, size_px: 20 });
    expect(sent('paint.stroke')[0]).toMatchObject({ erase: true, size: 20 });
  });

  it('refuses what a tool has no control for, and a layer that isn’t pixels', async () => {
    const { run } = setup();
    expect(
      await refusal(
        run('paint', 'pencil', { tool: 'pencil', points: line, size_px: 2, hardness: 50 })
      )
    ).toMatch(/hardness/);
    expect(
      await refusal(
        run('paint', 'burn', { tool: 'burn', points: line, size_px: 9, brush: 'Soft Round' })
      )
    ).toMatch(/brush/);
    expect(
      await refusal(
        run('paint', 'brush', { tool: 'brush', layer: 'Title', points: line, size_px: 9 })
      )
    ).toMatch(/rasterize/);
  });
});

describe('PhotoCraft retouch', () => {
  const region = { x: 10, y: 10, width: 20, height: 20 };

  it('fills a region on a layer of its own, and clears the selection it made', async () => {
    const { run, sent, ids } = setup();
    const r = await run('retouch', 'fill', {
      op: 'fill',
      layer: 'Logo',
      region,
      opacity: 80,
      blend_mode: 'multiply',
    });
    expect(sent('edit.contentAwareFill')[0]).toMatchObject({
      output: 'new',
      colorAdaptation: 'default',
      rotationAdaptation: 'none',
    });
    expect(sent('layer.setProps').at(-1)).toMatchObject({
      name: 'Retouch (Logo)',
      opacity: 0.8,
      blend: 'Multiply',
    });
    const order = ids();
    expect(order.indexOf('select.rect')).toBeLessThan(order.indexOf('edit.contentAwareFill'));
    expect(order.lastIndexOf('select.deselect')).toBeGreaterThan(
      order.indexOf('edit.contentAwareFill')
    );
    expect(r.structuredContent).toEqual({ layer: 'Retouch (Logo)' });
  });

  it('cuts the region to a live selection and puts the selection back', async () => {
    const { run, sent, ids } = setup({ hasSelection: true });
    await run('retouch', 'patch', { op: 'patch', layer: 'Logo', region, offset_px: [-30, 0] });
    expect(sent('select.rect')[0]).toMatchObject({ mode: 'intersect' });
    expect(sent('paint.patch')[0]).toMatchObject({
      offset: [-30, 0],
      contentAware: true,
      structure: 5,
      color: 5,
      mode: 'source',
    });
    const order = ids();
    expect(order.indexOf('channel.new')).toBeLessThan(order.indexOf('paint.patch'));
    expect(order.lastIndexOf('select.loadSelection')).toBeGreaterThan(order.indexOf('paint.patch'));
  });

  it('paints a copy of a smart object, also when in place was asked for', async () => {
    const { run, sent } = setup({ layers: [{ name: 'Car', kind: 'Smart Object' }] });
    const spots = [{ x: 5, y: 5, radius_px: 3 }];
    const args = { op: 'spot_heal', layer: 'Car', spots, in_place: true };
    const r = await run('retouch', 'spot_heal', args);
    expect(sent('layer.duplicate')).toHaveLength(1);
    expect(r.structuredContent).toEqual({ layer: 'Car (retouch)' });
    expect(JSON.stringify(r.content)).toMatch(/Car.*is a smart object.*under the copy/);
  });

  it('refuses an area it hasn’t got before making a copy', async () => {
    const { run, sent } = setup();
    expect(await refusal(run('retouch', 'move', { op: 'move', offset_px: [5, 0] }))).toMatch(
      /give region, or select the area/
    );
    expect(sent('layer.duplicate')).toEqual([]);
    expect(
      await refusal(
        run('retouch', 'move', { op: 'move', region, offset_px: [5, 0], reshuffle: false })
      )
    ).toMatch(/reshuffle/);
    expect(
      await refusal(run('retouch', 'fill', { op: 'fill', region, in_place: true, opacity: 50 }))
    ).toMatch(/opacity/);
  });

  it('heals with one offset along the stroke, clones from another layer, and spot-heals', async () => {
    const { run, sent } = setup();
    await run('retouch', 'heal', {
      op: 'heal',
      layer: 'Logo',
      points: [[20, 20]],
      offset_px: [0, -10],
      size_px: 8,
    });
    expect(sent('paint.healingBrush')[0]).toMatchObject({
      points: [[20, 20]],
      offset: [0, -10],
      size: 8,
      aligned: true,
    });
    await run('retouch', 'clone', {
      op: 'clone',
      layer: 'Logo',
      points: [[20, 20]],
      offset_px: [5, 0],
      source_layer: 'Clean',
    });
    expect(sent('paint.cloneStamp')[0]).toMatchObject({ sourceLayer: expect.any(Number) });
    await run('retouch', 'spot_heal', {
      op: 'spot_heal',
      layer: 'Logo',
      spots: [
        { x: 5, y: 5, radius_px: 3 },
        { x: 30, y: 9, radius_px: 6 },
      ],
    });
    expect(sent('paint.spotHealing').map((p) => p.size)).toEqual([6, 12]);
  });
});

describe('a layer that holds no pixels to change', () => {
  const layers = [
    { name: 'Logo' },
    { name: 'Title', kind: 'Type' },
    { name: 'Grade', kind: 'Adjustment', adjustment: 'exposure' },
  ];
  const points = [
    [5, 5],
    [20, 20],
  ];
  const region = { x: 1, y: 1, width: 9, height: 9 };
  const calls: [string, string, Record<string, unknown>, string][] = [
    ['paint', 'brush', { points, color: '#101010' }, 'paint'],
    ['retouch', 'heal', { points, offset_px: [10, 10], size_px: 8 }, 'heal'],
    ['retouch', 'fill', { region }, 'fill'],
    ['apply_image', 'apply', { source: 'Logo' }, 'apply the image to'],
  ];

  it.each(calls)('%s %s says so in a sentence', async (verb, op, args, what) => {
    const { run } = setup({ layers });
    const rest = `and only a pixel layer can take this: layer op=rasterize it first, or ${what} another layer.`;
    expect(await refusal(run(verb, op, { ...args, layer: 'Grade' }))).toBe(
      `Grade is an adjustment layer, ${rest}`
    );
    expect(await refusal(run(verb, op, { ...args, layer: 'Title' }))).toBe(
      `Title is a type layer, ${rest}`
    );
  });

  it('so do fill, bake and a re-tune of another type', async () => {
    const { run } = setup({ layers });
    const layer = 'Grade';
    expect(await refusal(run('fill', 'color', { layer, color: '#101010' }))).toMatch(
      /^Grade is an exposure layer: /
    );
    expect(await refusal(run('bake', 'in_place', { layer }))).toMatch(
      /^Grade is an adjustment layer, not a smart object/
    );
    expect(
      await refusal(
        run('add_adjustment', 'posterize', { type: 'posterize', edit: layer, levels: 4 })
      )
    ).toMatch(/^Grade is an exposure adjustment, not posterize/);
  });
});
