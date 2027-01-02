/**
 * modify_selection, saved_selection and fill in PhotoCraft against a fake PhotoCraft: the commands
 * each call sends and the refusals the bindings make before PhotoCraft is asked.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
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
    layers: [{ name: 'Logo' }, { name: 'Sky edits', children: [{ name: 'Sky' }] }],
    ...opts,
  });
  setPhotoCraft(fake.backend);
  const verb = (name: string, op: string, args: Record<string, unknown>) =>
    photocraftAdapter.bindings[name]![op]!.run({ op, ...args }, ctx);
  const sent = (id: string) => fake.sent.filter((c) => c.id === id).map((c) => c.params);
  return { fake, verb, sent };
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

describe('PhotoCraft modify_selection', () => {
  it('refuses with nothing selected, before sending anything', async () => {
    const { fake, verb } = setup();
    expect(await refusal(verb('modify_selection', 'expand', { px: 5 }))).toMatch(
      /Nothing is selected/
    );
    expect(fake.sent).toEqual([]);
  });

  it('expands by whole pixels within PhotoCraft’s limit', async () => {
    const { verb, sent } = setup({ hasSelection: true });
    await verb('modify_selection', 'expand', { px: 4.6 });
    expect(sent('select.modify.expand')[0]).toMatchObject({ radius: 5 });
    expect(await refusal(verb('modify_selection', 'border', { px: 300 }))).toMatch(/at most 200/);
  });

  it('hardens through a thresholded channel it deletes afterwards', async () => {
    const { fake, verb } = setup({ hasSelection: true });
    await verb('modify_selection', 'harden', {});
    expect(fake.commands()).toEqual(
      expect.arrayContaining(['channel.new', 'image.adjustments.threshold', 'channel.delete'])
    );
    expect(fake.state.alpha).toEqual([]);
  });

  it('save_as keeps the result under a name and restores the live selection', async () => {
    const { fake, verb, sent } = setup({ hasSelection: true });
    const r = await verb('modify_selection', 'contract', { px: 3, save_as: 'Inner' });
    expect(sent('select.saveSelection')[0]).toMatchObject({ name: 'Inner', channel: 'new' });
    expect(fake.state.alpha).toEqual(['Inner']);
    expect(r.structuredContent).toMatchObject({ saved_selection: 'Inner' });
  });

  it('saves nothing when the change leaves nothing selected, and gives the selection back', async () => {
    for (const savedSelections of [[], ['Inner']]) {
      const { fake, verb, sent } = setup({
        hasSelection: true,
        empties: 'select.modify.contract',
        savedSelections,
      });
      expect(
        await refusal(verb('modify_selection', 'contract', { px: 90, save_as: 'Inner' }))
      ).toMatch(/left nothing selected.*Nothing was saved/);
      expect(sent('select.saveSelection').filter((p) => p.name === 'Inner')).toEqual([]);
      expect(fake.state.alpha).toEqual(savedSelections);
      expect(fake.state.hasSelection).toBe(true);
    }
  });

  it('saves no refined edge that selects nothing, and gives the selection back', async () => {
    const { fake, verb, sent } = setup({
      hasSelection: true,
      empties: (id, p) => id === 'select.loadSelection' && p.channel === 'mask',
    });
    expect(
      await refusal(
        verb('modify_selection', 'refine_edge', { decontaminate: true, save_as: 'Hair' })
      )
    ).toMatch(/left nothing selected.*Nothing was saved/);
    expect(sent('select.saveSelection').filter((p) => p.name === 'Hair')).toEqual([]);
    expect(fake.state.alpha).toEqual([]);
    expect(fake.state.hasSelection).toBe(true);
  });
});

describe('PhotoCraft saved_selection', () => {
  it('saves, replaces one of the same name, lists without the engine’s own channels', async () => {
    const { fake, verb, sent } = setup({
      hasSelection: true,
      savedSelections: ['editmamei-keep-1'],
    });
    await verb('saved_selection', 'save', { name: 'Sky' });
    await verb('saved_selection', 'save', { name: 'Sky' });
    expect(sent('select.saveSelection').map((p) => p.channel)).toEqual(['new', 'Sky']);
    const r = await verb('saved_selection', 'list', {});
    expect(r.structuredContent).toEqual({ saved_selections: [{ name: 'Sky' }] });
    expect(fake.state.alpha).toEqual(['editmamei-keep-1', 'Sky']);
  });

  it('loads, copies and deletes by name, refusing an unknown one', async () => {
    const { fake, verb } = setup({ savedSelections: ['Sky'] });
    await verb('saved_selection', 'load', { name: 'Sky' });
    expect(fake.state.hasSelection).toBe(true);
    await verb('saved_selection', 'duplicate', { name: 'Sky' });
    expect(fake.state.alpha).toEqual(['Sky', 'Sky copy']);
    expect(await refusal(verb('saved_selection', 'duplicate', { name: 'Sky' }))).toMatch(
      /already exists/
    );
    await verb('saved_selection', 'delete', { name: 'Sky' });
    expect(fake.state.alpha).toEqual(['Sky copy']);
    expect(await refusal(verb('saved_selection', 'load', { name: 'Sea' }))).toMatch(
      /No saved selection named "Sea"\. Saved: Sky copy/
    );
  });
});

describe('PhotoCraft fill', () => {
  it('paints a pixel layer and recolors a color fill in place', async () => {
    const { fake, verb, sent } = setup();
    let r = await verb('fill', 'color', { color: '#ff0000', layer: 'Logo' });
    expect(sent('edit.fill')[0]).toMatchObject({ contents: 'color', color: '#ff0000' });
    expect(r.structuredContent).toEqual({ layer: 'Logo', color: '#ff0000' });
    await verb('fill', 'color_layer', { color: '#1d2a44' });
    const made = fake.state.layers.find((l) => l.kind === 'Fill')!;
    r = await verb('fill', 'color', { color: '#ffffff', layer: made.name });
    expect(sent('layer.fill.solidColor.set')[0]).toEqual({ layer: made.id, color: '#ffffff' });
    expect(r.structuredContent).toMatchObject({ recolored: true });
  });

  it('gives a shape its new color in place, and refuses one filled with a gradient', async () => {
    const gradient = { gradient: { stops: [[0, '#000000']] } };
    const { fake, verb, sent } = setup({
      layers: [
        { name: 'Box', kind: 'Shape', bounds: [10, 10, 20, 20], fill: '#ffff00' },
        { name: 'Sky', kind: 'Shape', bounds: [40, 10, 20, 20], fill: gradient },
      ],
    });
    const box = fake.state.layers.find((l) => l.name === 'Box')!;
    const r = await verb('fill', 'color', { color: '#ff0000', layer: 'Box' });
    expect(sent('shape.edit')).toEqual([{ layer: box.id, fill: '#ff0000' }]);
    expect(r.structuredContent).toEqual({ layer: 'Box', color: '#ff0000', recolored: true });
    expect(await refusal(verb('fill', 'color', { color: '#ff0000', layer: 'Sky' }))).toMatch(
      /gradient or pattern/
    );
    expect(sent('shape.edit')).toHaveLength(1);
  });

  it('refuses a group or adjustment layer for color', async () => {
    const { verb } = setup();
    expect(await refusal(verb('fill', 'color', { color: '#fff', layer: 'Sky edits' }))).toMatch(
      /group layer/
    );
  });

  it('masks a color layer to the selection, or covers the image for mask_from_selection false, and keeps the selection', async () => {
    let { fake, verb, sent } = setup({ hasSelection: true });
    let r = await verb('fill', 'color_layer', {
      color: '#1d2a44',
      opacity: 40,
      blend_mode: 'soft_light',
      name: 'Tint',
    });
    expect(r.structuredContent).toEqual({ layer: 'Tint', masked: true });
    expect(sent('layer.setProps')[0]).toMatchObject({ name: 'Tint', opacity: 0.4 });
    expect(fake.commands()).not.toContain('select.deselect');
    expect(fake.state).toMatchObject({ hasSelection: true, alpha: [] });
    ({ fake, verb, sent } = setup({ hasSelection: true }));
    r = await verb('fill', 'color_layer', { color: '#1d2a44', mask_from_selection: false });
    const ids = fake.commands();
    expect(ids.indexOf('select.deselect')).toBeLessThan(
      ids.indexOf('layer.newFillLayer.solidColor')
    );
    expect(ids).toContain('select.deselect');
    expect(r.structuredContent).toMatchObject({ masked: false });
    expect(fake.state).toMatchObject({ hasSelection: true, alpha: [] });
  });

  it('invert_mask needs a selection and inverts the new mask', async () => {
    let { fake, verb } = setup();
    expect(
      await refusal(verb('fill', 'color_layer', { color: '#000', invert_mask: true }))
    ).toMatch(/invert_mask needs a selection/);
    ({ fake, verb } = setup({ hasSelection: true }));
    await verb('fill', 'color_layer', { color: '#000', invert_mask: true });
    expect(fake.commands()).toEqual(
      expect.arrayContaining([
        'channel.target.layerMask',
        'image.adjustments.invert',
        'channel.target.composite',
      ])
    );
  });

  it('puts the new layer into a named group', async () => {
    const { fake, verb } = setup();
    await verb('fill', 'color_layer', { color: '#000', group: 'Sky edits' });
    const group = fake.state.layers.find((l) => l.name === 'Sky edits')!;
    expect(group.children![0]!.kind).toBe('Fill');
    expect(await refusal(verb('fill', 'color_layer', { color: '#000', group: 'Logo' }))).toMatch(
      /not a group/
    );
  });

  const STOPS = [
    { color: '#1d2a44', at: 0 },
    { color: '#1d2a44', at: 100, opacity: 0 },
  ];

  it('gradient by angle: stops and transparency on 0..1, angle 90 by default', async () => {
    const { verb, sent } = setup();
    await verb('fill', 'gradient_layer', {
      stops: STOPS,
      scale_percent: 80,
      offset_percent: [10, -5],
    });
    expect(sent('layer.newFillLayer.gradient')[0]).toEqual({
      stops: [
        [0, '#1d2a44'],
        [1, '#1d2a44'],
      ],
      transparency: [
        [0, 100],
        [1, 0],
      ],
      angle: 90,
      scale: 80,
      offset: [10, -5],
    });
  });

  it('gradient between two points, or from a center out to a radius', async () => {
    const { verb, sent } = setup();
    await verb('fill', 'gradient_layer', { stops: STOPS, start: [0, 0], end: [100, 80] });
    expect(sent('gradient.fill.create')[0]).toMatchObject({ from: [0, 0], to: [100, 80] });
    await verb('fill', 'gradient_layer', { stops: STOPS, center: [50, 40], radius_px: 30 });
    expect(sent('gradient.fill.create')[1]).toMatchObject({
      from: [50, 40],
      to: [80, 40],
      style: 'radial',
    });
  });

  it('refuses mixed placements, falling stops, and both kinds of opacity', async () => {
    const { fake, verb } = setup();
    expect(
      await refusal(
        verb('fill', 'gradient_layer', {
          stops: STOPS,
          start: [0, 0],
          end: [1, 1],
          angle_degrees: 0,
        })
      )
    ).toMatch(/leave out angle_degrees/);
    expect(await refusal(verb('fill', 'gradient_layer', { stops: STOPS, start: [0, 0] }))).toMatch(
      /together/
    );
    expect(
      await refusal(
        verb('fill', 'gradient_layer', {
          stops: [
            { color: '#000', at: 60 },
            { color: '#fff', at: 20 },
          ],
        })
      )
    ).toMatch(/rises/);
    expect(
      await refusal(
        verb('fill', 'gradient_layer', {
          stops: STOPS,
          opacity_stops: [
            { at: 0, opacity: 100 },
            { at: 100, opacity: 0 },
          ],
        })
      )
    ).toMatch(/not both/);
    expect(fake.sent).toEqual([]);
  });
});
