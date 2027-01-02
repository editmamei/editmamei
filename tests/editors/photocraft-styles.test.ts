/**
 * layer_style, smart_object, the rest of inspect and three add_adjustment types in PhotoCraft,
 * against a fake PhotoCraft. PhotoCraft rebuilds a style from its defaults on every run and can't
 * read one back, so the settings the verb wrote live in the layer's XMP and a change merges there.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { readRecord, writeRecord } from '@editmamei/editors/photocraft/styles.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { saturationSlider } from '@editmamei/verbs/adapters/photoshop-lib.ts';
import { readAdjustment } from '@editmamei/verbs/families/core/photocraft.ts';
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
    layers: [{ name: 'Logo', smart: true }, { name: 'Title' }, { name: 'Photo' }],
    ...opts,
  });
  setPhotoCraft(fake.backend);
  const run = (name: string, op: string, args: Record<string, unknown>) =>
    photocraftAdapter.bindings[name]![op]!.run(args, ctx);
  const sent = (id: string) => fake.sent.filter((c) => c.id === id).map((c) => c.params);
  return { fake, run, sent };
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

describe('PhotoCraft layer_style', () => {
  it('adds a style with every setting, the spec defaults filling the rest, and records them', async () => {
    const { run, sent } = setup();
    await run('layer_style', 'add', {
      op: 'add',
      layer: 'Title',
      style: 'drop_shadow',
      opacity: 40,
    });
    expect(sent('layer.layerStyle.dropShadow')[0]).toEqual({
      blend: 'multiply',
      noise: 0,
      antiAlias: false,
      color: '#000000',
      opacity: 40,
      size: 12,
      spread: 0,
      distance: 8,
      angle: 90,
      useGlobalLight: false,
    });
    const xmp = sent('layer.xmpMetadata').find((p) => p.rawData !== undefined)!;
    expect(readRecord(String(xmp.rawData)).drop_shadow).toMatchObject({
      opacity: 40,
      distance_px: 8,
    });
  });

  it('changes one setting by resending the recorded ones', async () => {
    const { run, sent } = setup();
    await run('layer_style', 'add', {
      op: 'add',
      layer: 'Title',
      style: 'drop_shadow',
      distance_px: 20,
    });
    const r = await run('layer_style', 'set', {
      op: 'set',
      layer: 'Title',
      style: 'drop_shadow',
      opacity: 60,
    });
    expect(sent('layer.layerStyle.dropShadow')[1]).toMatchObject({ distance: 20, opacity: 60 });
    expect(r.structuredContent).toMatchObject({ settings: { distance_px: 20, opacity: 60 } });
  });

  it('maps spread to choke inside the layer', async () => {
    const { run, sent } = setup();
    await run('layer_style', 'add', {
      op: 'add',
      layer: 'Title',
      style: 'inner_glow',
      spread_percent: 30,
    });
    expect(sent('layer.layerStyle.innerGlow')[0]).toMatchObject({ choke: 30, technique: 'softer' });
  });

  it('refuses to change a style it has no record of, or one the layer lacks', async () => {
    const { run, fake } = setup();
    // A drop shadow added in PhotoCraft itself: no record.
    await fake.backend.command('layer.layerStyle.dropShadow', {});
    expect(
      await refusal(run('layer_style', 'set', { op: 'set', style: 'drop_shadow', opacity: 10 }))
    ).toMatch(/can't read the settings.*op add with every setting/);
    expect(
      await refusal(
        run('layer_style', 'set', { op: 'set', layer: 'Title', style: 'stroke', opacity: 10 })
      )
    ).toMatch(/has no stroke/);
  });

  it('removes one style by its place in the list and drops it from the record', async () => {
    const { run, sent } = setup();
    await run('layer_style', 'add', { op: 'add', layer: 'Title', style: 'drop_shadow' });
    await run('layer_style', 'add', { op: 'add', layer: 'Title', style: 'stroke', size_px: 4 });
    await run('layer_style', 'remove', { op: 'remove', layer: 'Title', style: 'stroke' });
    expect(sent('layer.layerStyle.clear')[0]).toMatchObject({ effect: 1 });
    const r = await run('layer_style', 'list', { op: 'list', layer: 'Title' });
    expect(r.structuredContent).toMatchObject({
      layer: 'Title',
      styles: [{ style: 'drop_shadow', enabled: true, distance_px: 8 }],
      other_styles: [],
    });
  });

  it('keeps the rest of an XMP packet it adds to', () => {
    const theirs =
      '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="r"><rdf:Description dc:title="T"/></rdf:RDF></x:xmpmeta>';
    const packet = writeRecord(theirs, { stroke: { color: '#ff0000', note: 'a "b" & <c>' } })!;
    expect(packet).toContain('dc:title="T"');
    expect(readRecord(packet)).toEqual({ stroke: { color: '#ff0000', note: 'a "b" & <c>' } });
    const again = writeRecord(packet, {})!;
    expect(readRecord(again)).toEqual({});
    expect(again.match(/editmamei:layerStyles/g)).toHaveLength(1);
    expect(writeRecord('<not-xmp/>', {})).toBeUndefined();
  });
});

describe('PhotoCraft smart_object', () => {
  it('copies a smart object with contents of its own: a duplicate wrapped again', async () => {
    const { run, sent } = setup();
    const r = await run('smart_object', 'copy', { op: 'copy', layer: 'Logo' });
    expect(sent('layer.duplicate')[0]).toMatchObject({ name: 'Logo copy' });
    expect(sent('layer.smartObjects.convertToSmartObject')).toHaveLength(1);
    expect(r.structuredContent).toEqual({ layer: 'Logo copy' });
  });

  it('refuses to copy a pixel layer or convert a smart object again', async () => {
    const { run } = setup();
    expect(await refusal(run('smart_object', 'copy', { op: 'copy', layer: 'Title' }))).toMatch(
      /not a smart object/
    );
    expect(await refusal(run('smart_object', 'convert', { op: 'convert', layer: 'Logo' }))).toMatch(
      /already/
    );
  });
});

describe('PhotoCraft add_adjustment saturation, color_temperature, clarity', () => {
  it('saturation is a Hue/Saturation layer on Photoshop’s slider', async () => {
    const { run, sent } = setup();
    await run('add_adjustment', 'saturation', { type: 'saturation', scale: 0.8 });
    expect(sent('layer.newAdjustmentLayer.hueSaturation')[0]).toMatchObject({
      hue: 0,
      lightness: 0,
      saturation: saturationSlider(0.8),
      name: 'Saturation',
    });
  });

  it('color_temperature is a Warming or Cooling Photo Filter', async () => {
    const { run, sent } = setup();
    await run('add_adjustment', 'color_temperature', {
      type: 'color_temperature',
      from_kelvin: 6500,
      to_kelvin: 7500,
    });
    const p = sent('layer.newAdjustmentLayer.photoFilter')[0]!;
    expect(p).toMatchObject({ preserveLuminosity: true, name: 'Color Temperature' });
    expect(String(p.color).toUpperCase()).toBe('#EC8A00');
  });

  it('photo_filter takes preserve_luminosity', async () => {
    const { run, sent } = setup();
    await run('add_adjustment', 'photo_filter', {
      type: 'photo_filter',
      color: '#3366ff',
      preserve_luminosity: false,
    });
    expect(sent('layer.newAdjustmentLayer.photoFilter')[0]).toMatchObject({
      color: '#3366ff',
      preserveLuminosity: false,
    });
  });

  it('clarity is a Camera Raw Smart Filter, re-tuned by edit', async () => {
    const { run, sent } = setup();
    const r = await run('add_adjustment', 'clarity', {
      type: 'clarity',
      layer: 'Photo',
      clarity: 25,
      dehaze: 10,
    });
    expect(sent('filter.convertForSmartFilters')).toHaveLength(1);
    expect(sent('filter.cameraRaw')[0]).toEqual({ clarity: 25, dehaze: 10 });
    expect(r.structuredContent).toMatchObject({ layer: 'Photo', filter_id: 1, kind: 'clarity' });
    await run('add_adjustment', 'clarity', { type: 'clarity', edit: 'Photo', clarity: -40 });
    expect(sent('layer.smartFilter.setParams')[0]).toEqual({
      layer: expect.any(Number),
      index: 0,
      params: { clarity: -40 },
    });
  });

  it('clarity keeps to a live selection, unless the layer already has live effects', async () => {
    const { run, sent } = setup({ hasSelection: true });
    const clarity = (more: object = {}) =>
      run('add_adjustment', 'clarity', { type: 'clarity', layer: 'Photo', clarity: 20, ...more });
    expect((await clarity()).structuredContent).toMatchObject({ layer: 'Photo', masked: true });
    // All of a layer's live effects share one mask, which the first made.
    expect(await refusal(clarity())).toMatch(/one mask/);
    expect(sent('filter.cameraRaw')).toHaveLength(1);
  });

  it('clarity for the whole layer joins the live effects it has', async () => {
    const { run, sent } = setup({ hasSelection: true });
    const whole = (clarity: number) =>
      run('add_adjustment', 'clarity', {
        type: 'clarity',
        layer: 'Photo',
        clarity,
        mask_from_selection: false,
      });
    await whole(20);
    expect((await whole(10)).structuredContent).toMatchObject({ masked: false, filter_id: 2 });
    expect(sent('filter.cameraRaw')).toHaveLength(2);
  });
});

describe('PhotoCraft inspect', () => {
  it('reads an adjustment layer in add_adjustment’s own fields', () => {
    expect(
      readAdjustment('levels', {
        inBlack: 10,
        inWhite: 240,
        gamma: 1.2,
        outBlack: 0,
        outWhite: 255,
      })
    ).toEqual({
      type: 'levels',
      settings: { in_low: 10, in_high: 240, gamma: 1.2, out_low: 0, out_high: 255 },
    });
    const line = [
      [0, 0],
      [255, 255],
    ];
    const lifted = [
      [0, 0],
      [128, 150],
      [255, 255],
    ];
    // Lifted blacks move the ends alone.
    const ends = [
      [20, 20],
      [255, 255],
    ];
    expect(
      readAdjustment('curves', { points: lifted, red: line, green: line, blue: line })
    ).toEqual({ type: 'curves', settings: { points: lifted } });
    expect(
      readAdjustment('curves', { points: line, red: lifted, green: ends, blue: line })
    ).toEqual({
      type: 'curves',
      settings: { points: line, channels: { red: lifted, green: ends } },
    });
    expect(readAdjustment('colorBalance', { midtones: [5, 0, -10] })).toEqual({
      type: 'color_balance',
      settings: { ranges: { midtones: { cyan_red: 5, magenta_green: 0, yellow_blue: -10 } } },
    });
  });

  it('reads one layer with its Smart Filters in add_effect’s terms', async () => {
    const { run } = setup();
    await run('add_adjustment', 'clarity', { type: 'clarity', layer: 'Photo', clarity: 25 });
    const r = await run('inspect', 'layer', { what: 'layer', layer: 'Photo' });
    expect(r.structuredContent).toMatchObject({
      layer: 'Photo',
      kind: 'smart_object',
      opacity: 100,
      blend_mode: 'normal',
      smart_object: {
        smart_filters: [
          { filter_id: 1, type: 'clarity', settings: { clarity: 25 }, visible: true },
        ],
      },
    });
  });

  it('reads File Info, and fonts filtered by name', async () => {
    const { run } = setup();
    const m = await run('inspect', 'metadata', { what: 'metadata' });
    expect(m.structuredContent).toMatchObject({
      iptc: { title: 'Falls', keywords: ['water'] },
      camera: { make: 'Canon', model: 'EOS R6' },
    });
    const f = await run('inspect', 'fonts', { what: 'fonts', filter: 'ari' });
    expect(f.structuredContent).toEqual({
      fonts: [{ family: 'Arial', styles: ['Regular', 'Bold'] }],
      count: 1,
    });
  });

  it('lists every named weight a variable font reaches', async () => {
    const { run } = setup({ fonts: ['Playfair Display'] });
    const f = await run('inspect', 'fonts', { what: 'fonts', filter: 'playfair' });
    expect(f.structuredContent).toEqual({
      fonts: [
        {
          family: 'Playfair Display',
          styles: ['Regular', 'Medium', 'SemiBold', 'Bold', 'ExtraBold', 'Black'],
        },
      ],
      count: 1,
    });
  });

  it('lists only the faces PhotoCraft lists where fixed ones stand beside a variable font', async () => {
    const { run } = setup({ fonts: ['Mixed'] });
    const f = await run('inspect', 'fonts', { what: 'fonts', filter: 'mixed' });
    expect(f.structuredContent).toEqual({
      fonts: [{ family: 'Mixed', styles: ['Bold', 'Regular', 'Thin'] }],
      count: 1,
    });
  });

  it('says whether the layer is a smart object', async () => {
    const { run } = setup();
    const no = await run('inspect', 'smart_object', { what: 'smart_object', layer: 'Title' });
    expect(no.structuredContent).toEqual({ layer: 'Title', is_smart_object: false });
    const yes = await run('inspect', 'smart_object', { what: 'smart_object', layer: 'Logo' });
    expect(yes.structuredContent).toMatchObject({
      layer: 'Logo',
      is_smart_object: true,
      source: 'embedded',
      smart_filters: [],
    });
  });
});
