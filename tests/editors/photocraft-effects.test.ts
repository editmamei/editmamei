/**
 * add_effect, manage_filters and bake in PhotoCraft against a fake PhotoCraft: the filter each
 * type sends, Smart Filters (added, re-tuned, listed in add_effect's terms, shown, blended,
 * removed) and the two bakes.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { readFilter, UNNAMED } from '@editmamei/verbs/families/adjust/photocraft-effects.ts';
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
  const fake = fakePhotoCraft({ layers: [{ name: 'Logo' }], ...opts });
  setPhotoCraft(fake.backend);
  const verb = (name: string, op: string, args: Record<string, unknown>) =>
    photocraftAdapter.bindings[name]![op]!.run(
      name === 'add_effect' ? { type: op, ...args } : { op, ...args },
      ctx
    );
  const sent = (id: string) => fake.sent.filter((c) => c.id === id).map((c) => c.params);
  const logo = () => fake.state.layers.find((l) => l.name === 'Logo')!;
  return { fake, verb, sent, logo };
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

describe('PhotoCraft add_effect', () => {
  it('refuses an adjustment layer by name, before sending anything', async () => {
    const { fake, verb } = setup({
      layers: [{ name: 'Photo' }, { name: 'Contrast', adjustment: 'curves' }],
    });
    const msg = await refusal(verb('add_effect', 'vignette', { amount: 20, layer: 'Contrast' }));
    expect(msg).toContain('Contrast is an adjustment layer');
    expect(msg).toContain('name the photo layer');
    expect(fake.commands()).toEqual([]);
  });

  it('makes the layer a smart object and adds the filter as a Smart Filter', async () => {
    const { fake, verb, logo } = setup();
    const r = await verb('add_effect', 'gaussian_blur', { radius_px: 4, opacity: 60 });
    expect(fake.commands()).toContain('filter.convertForSmartFilters');
    expect(logo().smartFilters).toEqual([
      {
        command: 'filter.blur.gaussianBlur',
        params: { radius: 4 },
        visible: true,
        opacity: 0.6,
        blend: 'Normal',
      },
    ]);
    expect(r.structuredContent).toEqual({ layer: 'Logo', smart: true, filter_id: 1 });
  });

  it('maps each field onto the filter’s own parameter', async () => {
    const { sent, verb } = setup();
    await verb('add_effect', 'motion_blur', { length_px: 30, angle_degrees: 15 });
    await verb('add_effect', 'vignette', { amount: 40, feather: 60 });
    await verb('add_effect', 'stylize', { style: 'wind', wind_direction: 'left' });
    await verb('add_effect', 'offset', { shift_px: [20, -5] });
    expect(sent('filter.blur.motionBlur')[0]).toEqual({ distance: 30, angle: 15 });
    // Through the shared vignette table: Camera Raw's slider for the same corners.
    expect(sent('filter.cameraRaw')[0]).toEqual({
      vignetteAmount: -37.283,
      vignetteMidpoint: 1,
      vignetteFeather: 88,
    });
    expect(sent('filter.stylize.wind')[0]).toEqual({ direction: 'fromRight' });
    expect(sent('filter.other.offset')[0]).toEqual({ horizontal: 20, vertical: -5 });
  });

  it('keeps a vignette that lightens as it is, until the call gives an amount', async () => {
    const { verb, logo } = setup();
    await verb('add_effect', 'vignette', { amount: 30 });
    const now = () => logo().smartFilters![0]!.params as Record<string, number>;
    // Made lighter by hand in PhotoCraft.
    now().vignetteAmount = 30;
    const listed = await verb('manage_filters', 'list', {});
    const [filter] = listed.structuredContent!.filters as { settings: { amount: number } }[];
    expect(filter!.settings.amount).toBeLessThan(0);
    await verb('add_effect', 'vignette', { edit: '1', feather: 80 });
    expect(now().vignetteAmount).toBe(30);
    expect(now().vignetteFeather).toBeGreaterThan(88);
    await verb('add_effect', 'vignette', { edit: '1', amount: 40 });
    expect(now().vignetteAmount).toBeLessThan(0);
  });

  it('bakes into a pixel layer with smart false; refuses that on a smart object', async () => {
    const { fake, verb } = setup({ layers: [{ name: 'Logo' }, { name: 'Portrait', smart: true }] });
    const r = await verb('add_effect', 'median', { radius_px: 2, smart: false, layer: 'Logo' });
    expect(fake.commands()).not.toContain('filter.convertForSmartFilters');
    expect(r.structuredContent).toEqual({ layer: 'Logo', smart: false });
    expect(
      await refusal(verb('add_effect', 'median', { radius_px: 2, smart: false, layer: 'Portrait' }))
    ).toMatch(/is a smart object/);
    expect(await refusal(verb('add_effect', 'equalize', { layer: 'Portrait' }))).toMatch(
      /is a smart object/
    );
  });

  it('on_copy bakes it into a copy and leaves the original', async () => {
    const { fake, verb, logo } = setup();
    const r = await verb('add_effect', 'gaussian_blur', { radius_px: 2, on_copy: true });
    expect(r.structuredContent).toEqual({ layer: 'Logo copy', smart: false });
    expect(logo().kind).toBe('Pixel');
    expect(fake.commands()).toContain('layer.duplicate');
    expect(
      await refusal(
        verb('add_effect', 'gaussian_blur', { radius_px: 2, on_copy: true, opacity: 5 })
      )
    ).toMatch(/on_copy bakes/);
  });

  it('refuses fields PhotoCraft’s filter has no control for, by name', async () => {
    const { verb, fake } = setup();
    expect(
      await refusal(verb('add_effect', 'smart_sharpen', { amount: 100, shadow_fade: 20 }))
    ).toMatch(/smart_sharpen has no control for shadow_fade/);
    expect(await refusal(verb('add_effect', 'distort', { style: 'twirl', amount: 20 }))).toMatch(
      /distort twirl has no control for amount/
    );
    expect(await refusal(verb('add_effect', 'color_lookup', { lut: 'Moonlight.3DL' }))).toMatch(
      /its own looks/
    );
    expect(fake.sent).toEqual([]);
  });

  it('takes a name it can’t keep, and says so instead of failing', async () => {
    const { verb } = setup();
    const r = await verb('add_effect', 'gaussian_blur', { radius_px: 2, name: 'Soft' });
    expect(r.structuredContent).toMatchObject({ layer: 'Logo', note: UNNAMED });
  });

  it('fades a baked effect to its opacity, and leaves a full one alone', async () => {
    const { verb, sent } = setup();
    await verb('add_effect', 'median', { radius_px: 2, smart: false, opacity: 40 });
    expect(sent('edit.fade')).toEqual([{ opacity: 40 }]);
    await verb('add_effect', 'equalize', { opacity: 25 });
    expect(sent('edit.fade')).toEqual([{ opacity: 40 }, { opacity: 25 }]);
    await verb('add_effect', 'median', { radius_px: 2, smart: false });
    expect(sent('edit.fade')).toHaveLength(2);
  });

  it('re-tunes a Smart Filter of its own type, merging the fields given', async () => {
    const { verb, logo } = setup();
    await verb('add_effect', 'radial_blur', { style: 'zoom', amount: 20 });
    await verb('add_effect', 'radial_blur', { edit: 1, style: 'spin' });
    expect(logo().smartFilters![0]!.params).toEqual({ amount: 20, method: 'spin' });
    expect(await refusal(verb('add_effect', 'median', { edit: 1, radius_px: 3 }))).toMatch(
      /Filter 1 on this layer is radial_blur spin, not median/
    );
    expect(await refusal(verb('add_effect', 'median', { edit: 2, radius_px: 3 }))).toMatch(
      /filter_id runs from 1 to 1/
    );
  });
});

describe('PhotoCraft manage_filters', () => {
  it('lists Smart Filters from the bottom in add_effect’s terms', async () => {
    const { verb } = setup();
    await verb('add_effect', 'grain', { amount: 25 });
    await verb('add_effect', 'vignette', { amount: 30 });
    await verb('manage_filters', 'set_blend', {
      filter_id: 2,
      blend_mode: 'soft_light',
      opacity: 50,
    });
    await verb('manage_filters', 'hide', { filter_id: 1 });
    const r = await verb('manage_filters', 'list', {});
    expect(r.structuredContent).toEqual({
      layer: 'Logo',
      filters: [
        {
          filter_id: 1,
          type: 'grain',
          settings: { amount: 25 },
          visible: false,
          opacity: 100,
          blend_mode: 'normal',
        },
        {
          filter_id: 2,
          type: 'vignette',
          settings: { amount: 30, midpoint: 50, feather: 50 },
          visible: true,
          opacity: 50,
          blend_mode: 'soft_light',
        },
      ],
    });
  });

  it('removes several, highest first so the ids hold', async () => {
    const { verb, sent, logo } = setup();
    for (const r of [1, 2, 3]) await verb('add_effect', 'median', { radius_px: r });
    await verb('manage_filters', 'remove', { filter_ids: [1, 3] });
    expect(sent('layer.smartFilter.delete').map((p) => p.index)).toEqual([2, 0]);
    expect(logo().smartFilters!.map((f) => f.params.radius)).toEqual([2]);
    expect(await refusal(verb('manage_filters', 'remove', {}))).toMatch(/one of them/);
  });

  it('reads stored settings back through the same table', () => {
    const size = { width: 200, height: 100 };
    expect(
      readFilter('filter.blur.radialBlur', { method: 'zoom', centerX: 0.25, centerY: 0.5 }, size)
    ).toEqual({
      type: 'radial_blur',
      style: 'zoom',
      settings: { center: [50, 50], center_percent: [25, 50] },
    });
    expect(readFilter('filter.distort.wave', { undefinedAreas: 'wrap' }, size)).toEqual({
      type: 'distort',
      style: 'wave',
      settings: { undefined_areas: 'wrap_around' },
    });
  });
});

describe('PhotoCraft bake', () => {
  it('in_place rasterizes a smart object, or all of them; refuses a pixel layer', async () => {
    const { verb, sent, logo } = setup();
    expect(await refusal(verb('bake', 'in_place', {}))).toMatch(/not a smart object/);
    await verb('add_effect', 'median', { radius_px: 2 });
    await verb('bake', 'in_place', { layer: 'Logo' });
    expect(sent('layer.rasterize.smartObject')).toHaveLength(1);
    expect(logo().kind).toBe('Pixel');
    // all: every layer with live effects; a plain smart object stays one.
    const two = setup({ layers: [{ name: 'A' }, { name: 'B' }, { name: 'Placed', smart: true }] });
    await two.verb('add_effect', 'median', { radius_px: 2, layer: 'A' });
    await two.verb('add_effect', 'median', { radius_px: 2, layer: 'B' });
    await two.verb('bake', 'in_place', { all: true });
    expect(two.fake.state.layers.map((l) => l.kind).slice(0, 3)).toEqual([
      'Pixel',
      'Pixel',
      'Smart Object',
    ]);
  });

  it('new_layer stamps the layer alone and puts the others back', async () => {
    const { fake, verb, sent } = setup({ layers: [{ name: 'Top' }, { name: 'Logo' }] });
    const r = await verb('bake', 'new_layer', { layer: 'Logo' });
    expect(r.structuredContent).toEqual({ layer: 'Logo baked' });
    const hidden = sent('layer.setProps')
      .filter((p) => p.visible === false)
      .map((p) => p.layer);
    const names = hidden.map((id) => fake.state.layers.find((l) => l.id === id)?.name);
    expect(names.sort()).toEqual(['Background', 'Top']);
    expect(fake.state.layers.every((l) => l.visible)).toBe(true);
    expect(fake.state.layers.map((l) => l.name)).toEqual([
      'Top',
      'Logo baked',
      'Logo',
      'Background',
    ]);
  });
});
