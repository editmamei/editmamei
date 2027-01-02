/**
 * add_adjustment edit: re-tuning an adjustment in place. Photoshop reads the layer's whole
 * settings, changes the fields the call gave and writes them back whole (the trees here were read
 * from Photoshop 27); GIMP hands the filter_id to its own merging re-edit.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { photoshopAdapter } from '@editmamei/verbs/adapters/photoshop.ts';
import { gimpAdapter } from '@editmamei/verbs/adapters/gimp.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import {
  DESC_LIB,
  pickAdjustmentScript,
  READ_ADJUSTMENT,
  writeAdjustmentScript,
  type PsDesc,
} from '@editmamei/verbs/adapters/ps-descriptor.ts';
import {
  ADJUSTMENT_CLASS_TYPE,
  colorLookupLoadScript,
  PS_ADJUSTMENT_CODECS,
  readColorLookup,
} from '@editmamei/verbs/families/core/ps-adjustments.ts';
import { saturationSlider, temperatureFilter } from '@editmamei/verbs/adapters/photoshop-lib.ts';
import { checkVerbArgs } from '@editmamei/verbs/check-args.ts';
import { addAdjustment } from '@editmamei/verbs/families/core/spec.ts';
import { VerbError, type BindContext, type EditorAdapter } from '@editmamei/verbs/types.ts';
import { recorder } from './helpers.ts';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { fakePhotoCraft } from '../fixtures/photocraft-fake.ts';

const TREES = JSON.parse(
  readFileSync(new URL('../fixtures/ps-adjustment-trees.json', import.meta.url), 'utf8')
) as Record<string, { cls: string; settings: PsDesc }>;

const tree = (k: string) => structuredClone(TREES[k]);
const codec = (k: string) => PS_ADJUSTMENT_CODECS[TREES[k].cls];

async function refused(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof VerbError) return e.code;
    throw e;
  }
  return 'not refused';
}

describe('the descriptor trees Photoshop gave', () => {
  it('name an add_adjustment type for every adjustment layer kind', () => {
    const KIND: Record<string, string> = {
      clarity_dehaze: 'clarity',
      selective_color_all: 'selective_color',
      channel_mixer_mono: 'channel_mixer',
      gradient_map3: 'gradient_map',
    };
    for (const [label, t] of Object.entries(TREES)) {
      expect(ADJUSTMENT_CLASS_TYPE[t.cls], label).toBe(KIND[label] ?? label);
    }
  });

  it('read back as the values each was made with', () => {
    expect(codec('curves').read(tree('curves').settings)).toEqual({
      curves: {
        value: [
          [0, 0],
          [64, 80],
          [192, 205],
          [255, 255],
        ],
        red: [
          [0, 0],
          [128, 140],
          [255, 255],
        ],
      },
    });
    expect(codec('levels').read(tree('levels').settings)).toEqual({
      levels: { value: { in_low: 12, in_high: 240, gamma: 1.1, out_low: 3, out_high: 250 } },
    });
    // Made with exposure 0.5, offset -0.01, gamma 0.95 (Photoshop stores 32-bit floats).
    const exp = codec('exposure').read(tree('exposure').settings) as Record<string, number>;
    expect(exp.exposure).toBe(0.5);
    expect(exp.offset).toBeCloseTo(-0.01, 6);
    expect(exp.gamma).toBeCloseTo(0.95, 6);
    expect(codec('vibrance').read(tree('vibrance').settings)).toEqual({
      vibrance: 25,
      saturation: 5,
    });
    expect(codec('clarity_dehaze').read(tree('clarity_dehaze').settings)).toEqual({
      clarity: 25,
      dehaze: 10,
    });
    expect(codec('photo_filter').read(tree('photo_filter').settings)).toEqual({
      color: '#ec8a00',
      density: 30,
      preserve_luminosity: true,
    });
    expect(codec('brightness_contrast').read(tree('brightness_contrast').settings)).toEqual({
      brightness: 20,
      contrast: 10,
    });
    expect(codec('hue_saturation').read(tree('hue_saturation').settings)).toEqual({
      hue: 10,
      saturation: -30,
      lightness: 5,
    });
    expect(codec('color_balance').read(tree('color_balance').settings)).toEqual({
      shadows: { cyan_red: -5, magenta_green: 0, yellow_blue: 0 },
      midtones: { cyan_red: 8, magenta_green: 0, yellow_blue: -10 },
      highlights: { cyan_red: 0, magenta_green: 4, yellow_blue: 0 },
      preserve_luminosity: true,
    });
  });
});

describe('changing only the fields a call gives', () => {
  it('leaves the settings as they were when the call changes nothing', () => {
    for (const t of Object.values(TREES)) {
      const c = PS_ADJUSTMENT_CODECS[t.cls];
      if (!c) continue;
      expect(c.apply(t.settings, { type: c.type }), t.cls).toBe(t.settings);
    }
  });

  it('brightness_contrast keeps Modern mode: only contrast moves', () => {
    const s = tree('brightness_contrast').settings;
    const next = codec('brightness_contrast').apply(s, { contrast: 40 });
    expect(next).toEqual({ ...s, center: { t: 'i', v: 40 } });
    expect(next.useLegacy).toEqual({ t: 'b', v: false });
  });

  it('curves replaces one channel and keeps the others', () => {
    const s = tree('curves').settings;
    const c = codec('curves');
    const red = c.apply(s, {
      channel: 'red',
      points: [
        [0, 0],
        [128, 120],
        [255, 255],
      ],
    });
    expect(c.read(red)).toEqual({
      curves: {
        value: c.read(s).curves && (c.read(s).curves as Record<string, unknown>).value,
        red: [
          [0, 0],
          [128, 120],
          [255, 255],
        ],
      },
    });
    const green = c.apply(s, {
      channel: 'green',
      points: [
        [0, 10],
        [255, 255],
      ],
    });
    expect(Object.keys(c.read(green).curves as object)).toEqual(['value', 'red', 'green']);
    expect(green.presetKind).toEqual({ t: 'e', e: 'presetKindType', v: 'presetKindCustom' });
    expect(green.transferFunction).toEqual(s.transferFunction);
  });

  it('black and white reads and writes its six weights and its tint color', () => {
    const s = tree('black_and_white').settings;
    const c = codec('black_and_white');
    expect(c.read(s)).toEqual({
      weights: { reds: 50, yellows: 97, greens: 86, cyans: 90, blues: 30, magentas: 57 },
      tint: 'none',
    });
    const toned = c.apply(s, { weights: { greens: 120 }, tint: '#704214' });
    expect(c.read(toned)).toEqual({
      weights: { reds: 50, yellows: 97, greens: 120, cyans: 90, blues: 30, magentas: 57 },
      tint: '#704214',
    });
    expect(toned.grain).toEqual({ t: 'i', v: 120 });
    expect(c.read(c.apply(toned, { tint: 'none' })).tint).toBe('none');
  });

  it('curves reads a list Photoshop emptied (an identity curve) as linear', () => {
    const s = { ...tree('curves').settings, adjustment: { t: 'l' as const, v: [] } };
    expect(codec('curves').read(s)).toEqual({
      curves: {
        value: [
          [0, 0],
          [255, 255],
        ],
      },
    });
  });

  it('levels merges a row, and refuses a black point at or above the white point', () => {
    const s = tree('levels').settings;
    const c = codec('levels');
    expect(c.read(c.apply(s, { gamma: 1.3 }))).toEqual({
      levels: { value: { in_low: 12, in_high: 240, gamma: 1.3, out_low: 3, out_high: 250 } },
    });
    expect(() => c.apply(s, { in_low: 245 })).toThrow(/in_low \(245\) must stay below/);
  });

  it('hue_saturation changes the master entry and keeps the rest', () => {
    const s = tree('hue_saturation').settings;
    const next = codec('hue_saturation').apply(s, { saturation: 20 });
    expect(codec('hue_saturation').read(next)).toEqual({ hue: 10, saturation: 20, lightness: 5 });
    expect(next.OriginalColors).toEqual(s.OriginalColors);
    const colorized = { ...s, colorize: { t: 'b' as const, v: true } };
    expect(() => codec('hue_saturation').apply(colorized, { hue: 5 })).toThrow(/Colorize/);
  });

  it('color_balance changes the range asked for only', () => {
    const s = tree('color_balance').settings;
    const c = codec('color_balance');
    const r = c.read(c.apply(s, { range: 'shadows', yellow_blue: 12 }));
    expect(r.shadows).toEqual({ cyan_red: -5, magenta_green: 0, yellow_blue: 12 });
    expect(r.midtones).toEqual({ cyan_red: 8, magenta_green: 0, yellow_blue: -10 });
    expect(c.read(c.apply(s, { preserve_luminosity: false })).preserve_luminosity).toBe(false);
  });

  it('the slider kinds and photo_filter change only the setting given', () => {
    for (const [label, field, v] of [
      ['vibrance', 'vibrance', 40],
      ['vibrance', 'saturation', -15],
      ['posterize', 'levels_count', 4],
      ['threshold', 'level', 90],
      ['clarity_dehaze', 'clarity', 60],
      ['clarity_dehaze', 'dehaze', -20],
      ['exposure', 'offset', 0.05],
      ['exposure', 'gamma', 1.2],
    ] as const) {
      const t = tree(label);
      const c = PS_ADJUSTMENT_CODECS[t.cls];
      const next = c.apply(t.settings, { [field]: v });
      const before = c.read(t.settings);
      const after = c.read(next);
      expect(after[field], `${label} ${field}`).toBe(v);
      for (const k of Object.keys(before)) if (k !== field) expect(after[k], k).toEqual(before[k]);
      expect(Object.keys(next), label).toEqual(Object.keys(t.settings));
    }
    const pf = codec('photo_filter');
    const next = pf.apply(tree('photo_filter').settings, { color: '#1060c0' });
    expect(pf.read(next)).toEqual({ color: '#1060c0', density: 30, preserve_luminosity: true });
    const off = pf.apply(tree('photo_filter').settings, { preserve_luminosity: false });
    expect(off.preserveLuminosity).toEqual({ t: 'b', v: false });
  });

  it('channel_mixer merges a channel, and switches to monochrome with gray only', () => {
    const c = codec('channel_mixer');
    const s = tree('channel_mixer').settings;
    expect(c.read(c.apply(s, { green: { red: 20 } }))).toEqual({
      monochrome: false,
      red: { red: 90, green: 10, blue: 0, constant: 0 },
      green: { red: 20, green: 100, blue: 0, constant: 0 },
      blue: { red: 0, green: 0, blue: 100, constant: 0 },
    });
    const mono = c.apply(s, { monochrome: true, gray: { blue: 50 } });
    expect(c.read(mono)).toEqual({
      monochrome: true,
      gray: { red: 40, green: 40, blue: 50, constant: 0 },
    });
    expect(mono.red).toBeUndefined();
    expect(c.read(tree('channel_mixer_mono').settings)).toEqual({
      monochrome: true,
      gray: { red: 30, green: 60, blue: 10, constant: 2 },
    });
    expect(() => c.apply(tree('channel_mixer_mono').settings, { red: { red: 1 } })).toThrow(
      /gray only/
    );
  });

  it('selective_color knows all nine families by Photoshop’s names, and merges inks', () => {
    const c = PS_ADJUSTMENT_CODECS.selectiveColor;
    const all = tree('selective_color_all').settings;
    const r = c.read(all) as { colors: Record<string, Record<string, number>>; method: string };
    expect(Object.keys(r.colors)).toEqual([
      'reds',
      'yellows',
      'greens',
      'cyans',
      'blues',
      'magentas',
      'whites',
      'neutrals',
      'blacks',
    ]);
    expect(r.colors.blacks).toEqual({ cyan: 9, magenta: 1, yellow: 2, black: 3 });
    const next = c.read(
      c.apply(tree('selective_color').settings, {
        colors: { reds: { black: 4 }, blues: { cyan: 12 } },
        method: 'absolute',
      })
    );
    expect(next).toEqual({
      colors: {
        reds: { cyan: -10, magenta: 0, yellow: 5, black: 4 },
        blues: { cyan: 12, magenta: 0, yellow: 0, black: 0 },
      },
      method: 'absolute',
    });
    expect(() => c.apply(all, { colors: { pinks: { cyan: 1 } } })).toThrow(/no color family pinks/);
  });

  it('gradient_map reads its stops in percent and replaces them, keeping transparency', () => {
    const c = PS_ADJUSTMENT_CODECS.gradientMapClass;
    const s = tree('gradient_map3').settings;
    expect(c.read(s)).toEqual({
      stops: [
        { color: '#000000', at: 0 },
        { color: '#c81e28', at: 40 },
        { color: '#ffffff', at: 100 },
      ],
      reverse: false,
      dither: false,
    });
    const flipped = c.read(c.apply(s, { reverse: true, dither: true }));
    expect(flipped).toMatchObject({ reverse: true, dither: true });
    expect(flipped.stops).toEqual(c.read(s).stops);
    const next = c.apply(s, {
      stops: [
        { color: '#102030', at: 0 },
        { color: '#f0e0d0', at: 100 },
      ],
    });
    expect(c.read(next)).toEqual({
      stops: [
        { color: '#102030', at: 0 },
        { color: '#f0e0d0', at: 100 },
      ],
      reverse: false,
      dither: false,
    });
    const g = (d: PsDesc) => (d.gradient as { v: PsDesc }).v;
    expect(g(next).transparency).toEqual(g(s).transparency);
    expect(g(next).name).toEqual(g(s).name);
  });

  it('never reuses a library function name for a variable', () => {
    const lib = new Set([...DESC_LIB.matchAll(/function (__\w+)\(/g)].map((m) => m[1]));
    expect(lib.size).toBeGreaterThan(5);
    for (const body of [
      pickAdjustmentScript('x'),
      READ_ADJUSTMENT,
      writeAdjustmentScript('curves', {}),
    ]) {
      const vars = [...body.matchAll(/var (__\w+)=/g)].map((m) => m[1]);
      expect(vars.filter((v) => lib.has(v))).toEqual([]);
    }
  });

  it('writes the whole descriptor, every key carried', () => {
    const s = tree('brightness_contrast').settings;
    const body = writeAdjustmentScript('brightnessEvent', s);
    expect(body).toContain(JSON.stringify(s));
    expect(body).toContain("executeAction(charIDToTypeID('setd')");
  });
});

/**
 * A Photoshop holding one adjustment layer (plus `others`, other layers' names): it answers the
 * find-and-read script and takes the writer, which reads back.
 */
function fakePhotoshop(label: string, layerName = 'Adj', others: string[] = []) {
  const state = {
    ...tree(label),
    layer: layerName,
    writes: 0,
    scripts: 0,
    picked: [] as string[],
  };
  const r = recorder();
  const read = () => ({
    kind: 'adjustment',
    layer: state.layer,
    cls: state.cls,
    settings: state.settings,
  });
  const ctx = (): BindContext => ({
    ...r.ctx({ editor: 'photoshop', id: '7' }),
    executeScript: async (body: string) => {
      state.scripts++;
      const pick = /var __want=("[^\n]*");/.exec(body);
      if (pick) {
        const want = JSON.parse(pick[1]) as string;
        state.picked.push(want);
        const count = [state.layer, ...others].filter((n) => n === want).length;
        if (count === 0) return { kind: 'none' };
        if (count > 1) return { kind: 'ambiguous', count };
        return read();
      }
      const m = /__id\("([^"]+)"\),__bd\((.*)\)\);\nexecuteAction/s.exec(body);
      if (!m) throw new Error('unexpected script');
      state.cls = m[1];
      state.settings = JSON.parse(m[2]) as PsDesc;
      state.writes++;
      return read();
    },
  });
  return { state, calls: r.calls, ctx };
}

function bindingOf(a: EditorAdapter, type: string) {
  const b = a.bindings.add_adjustment?.[type];
  if (!b) throw new Error(`no ${a.editor} add_adjustment ${type}`);
  return b;
}

describe('add_adjustment edit in Photoshop', () => {
  it('re-tunes the named layer and returns its settings', async () => {
    const ps = fakePhotoshop('brightness_contrast', 'Pop');
    const res = await bindingOf(photoshopAdapter, 'brightness_contrast').run(
      { type: 'brightness_contrast', edit: 'Pop', contrast: 35 },
      ps.ctx()
    );
    expect(ps.state.picked).toEqual(['Pop']);
    expect(ps.calls.some((c) => c.tool === 'ps_select_layer')).toBe(false);
    expect(ps.state.writes).toBe(1);
    expect(ps.state.scripts).toBe(2);
    expect(ps.state.settings.useLegacy).toEqual({ t: 'b', v: false });
    expect(res.structuredContent).toMatchObject({
      type: 'brightness_contrast',
      layer: 'Pop',
      edited: true,
      settings: { brightness: 20, contrast: 35 },
    });
  });

  it('re-tunes a color_temperature Photo Filter and a saturation Hue/Saturation from their own fields', async () => {
    const pf = fakePhotoshop('photo_filter', 'Warm');
    const t = await bindingOf(photoshopAdapter, 'color_temperature').run(
      { type: 'color_temperature', edit: 'Warm', from_kelvin: 6500, to_kelvin: 9000 },
      pf.ctx()
    );
    const want = temperatureFilter(6500, 9000);
    expect(pf.state.writes).toBe(1);
    expect(pf.state.settings.density).toEqual({ t: 'i', v: want.density });
    expect(t.structuredContent).toMatchObject({
      type: 'color_temperature',
      edited: true,
      settings: { to_kelvin: 9000, density: want.density },
    });

    const hs = fakePhotoshop('hue_saturation', 'Sat');
    await bindingOf(photoshopAdapter, 'saturation').run(
      { type: 'saturation', edit: 'Sat', scale: 0.4 },
      hs.ctx()
    );
    expect(hs.state.writes).toBe(1);
    expect(PS_ADJUSTMENT_CODECS.hueSaturation.read(hs.state.settings).saturation).toBe(
      saturationSlider(0.4)
    );
  });

  it('refuses to re-tune a custom-color Photo Filter as a color temperature', async () => {
    const pf = fakePhotoshop('photo_filter', 'Tint');
    pf.state.settings = PS_ADJUSTMENT_CODECS.photoFilter.apply(pf.state.settings, {
      color: '#3366cc',
    });
    await expect(
      bindingOf(photoshopAdapter, 'color_temperature').run(
        { type: 'color_temperature', edit: 'Tint', to_kelvin: 5500 },
        pf.ctx()
      )
    ).rejects.toThrow(/Photo Filter in #3366cc.*type photo_filter/);
    expect(pf.state.writes).toBe(0);
  });

  it('writes nothing when nothing changes, and renames with name', async () => {
    const ps = fakePhotoshop('exposure', 'E');
    await bindingOf(photoshopAdapter, 'exposure').run(
      { type: 'exposure', edit: 'E', name: 'Exposure lift' },
      ps.ctx()
    );
    expect(ps.state.writes).toBe(0);
    expect(ps.state.scripts).toBe(1);
    expect(ps.calls.at(-1)).toEqual({
      tool: 'ps_set_layer',
      args: { property: 'name', name: 'Exposure lift' },
    });
  });

  it('writes nothing when the value only differs by float noise', async () => {
    const ps = fakePhotoshop('exposure', 'E');
    const exp = (ps.state.settings.exposure as { v: number }).v;
    (ps.state.settings.exposure as { v: number }).v = exp + 1.5e-9;
    await bindingOf(photoshopAdapter, 'exposure').run(
      { type: 'exposure', edit: 'E', exposure: exp },
      ps.ctx()
    );
    expect(ps.state.writes).toBe(0);
  });

  it('refuses a name two layers share, and writes nothing', async () => {
    const ps = fakePhotoshop('curves', 'Tone', ['Background', 'Tone']);
    await expect(
      bindingOf(photoshopAdapter, 'curves').run(
        {
          type: 'curves',
          edit: 'Tone',
          points: [
            [0, 0],
            [255, 255],
          ],
        },
        ps.ctx()
      )
    ).rejects.toThrow(/2 layers are named "Tone"/);
    expect(ps.state.writes).toBe(0);
  });

  it('refuses another type, a kind it cannot re-tune yet, and edit with layer', async () => {
    const ps = fakePhotoshop('levels', 'L');
    await expect(
      bindingOf(photoshopAdapter, 'curves').run(
        {
          type: 'curves',
          edit: 'L',
          points: [
            [0, 0],
            [255, 255],
          ],
        },
        ps.ctx()
      )
    ).rejects.toThrow(/a levels adjustment: re-tune it with type levels/);
    const e = fakePhotoshop('exposure', 'E');
    await expect(
      bindingOf(photoshopAdapter, 'curves').run({ type: 'curves', edit: 'E' }, e.ctx())
    ).rejects.toThrow(/an exposure adjustment: re-tune it with type exposure/);
    // A layer class no codec reads (every kind add_adjustment makes has one today).
    const v = fakePhotoshop('grain', 'V');
    v.state.cls = 'saturation';
    expect(
      await refused(
        bindingOf(photoshopAdapter, 'saturation').run({ type: 'saturation', edit: 'V' }, v.ctx())
      )
    ).toBe('unsupported_op');
    expect(
      await refused(
        bindingOf(photoshopAdapter, 'levels').run(
          { type: 'levels', edit: 'L', layer: 'x' },
          ps.ctx()
        )
      )
    ).toBe('bad_input');
    expect(ps.state.writes).toBe(0);
  });

  it('re-tunes a Color Lookup layer by loading the new LUT from its path', async () => {
    const lutTree = (name: string): PsDesc => ({
      lookupType: { t: 'e', e: 'colorLookupType', v: '3DLUT' },
      name: { t: 's', v: name },
      profile: { t: 'x', why: 'DescValueType.RAWTYPE' },
    });
    const scripts: string[] = [];
    let now = lutTree('Candlelight.CUBE');
    const read = () => ({ kind: 'adjustment', layer: 'Look', cls: 'colorLookup', settings: now });
    const r = recorder();
    const ctx = (): BindContext => ({
      ...r.ctx({ editor: 'photoshop', id: '7' }),
      executeScript: async (body: string) => {
        scripts.push(body);
        const load = /var __lut=("[^\n;]*");/.exec(body);
        if (load) now = lutTree(String(JSON.parse(load[1])).replace(/^.*[\\/]/, ''));
        return read();
      },
    });
    const run = (a: Record<string, unknown>) =>
      bindingOf(photoshopAdapter, 'color_lookup').run({ type: 'color_lookup', ...a }, ctx());

    const res = await run({ edit: 'Look', lut: 'Moonlight.3DL' });
    expect(scripts).toHaveLength(2);
    expect(scripts[1]).toContain("putPath(__S('from')");
    expect(scripts[1]).toContain("__S('colorLookup')");
    expect(scripts[1]).not.toContain('LUT3DFileData');
    expect(res.structuredContent).toMatchObject({
      edited: true,
      layer: 'Look',
      settings: { lut: 'Moonlight.3DL' },
    });
    // The LUT it already has: nothing is loaded.
    scripts.length = 0;
    await run({ edit: 'Look', lut: 'Moonlight.3DL' });
    expect(scripts).toHaveLength(1);
  });

  it('loads a LUT by path the way the old tool does: .3dl becomes .cube, .look is refused', () => {
    const s = colorLookupLoadScript('C:\\LUTs\\My Look.3dl');
    expect(s).toContain('var __lut="C:\\\\LUTs\\\\My Look.3dl";');
    expect(s).toContain('var __k=((__r*__n+__g)*__n+__b)*3;');
    expect(s).toContain('/\\.look$/i.test(__path)');
    expect(s).toContain("Folder.temp+'/editmamei-lut-'");
    // It ends by reading the layer back.
    expect(s.endsWith(READ_ADJUSTMENT)).toBe(true);
    expect(readColorLookup({ name: { t: 's', v: 'Candlelight.CUBE' } })).toEqual({
      lut: 'Candlelight.CUBE',
    });
  });

  it('refuses a name no layer has', async () => {
    const ps = fakePhotoshop('exposure', 'E');
    await expect(
      bindingOf(photoshopAdapter, 'exposure').run({ type: 'exposure', edit: 'Nope' }, ps.ctx())
    ).rejects.toThrow(/No layer is named "Nope"/);
  });

  it('refuses a layer that is not an adjustment', async () => {
    const r = recorder();
    const ctx = {
      ...r.ctx({ editor: 'photoshop' as const, id: '7' }),
      executeScript: async () => ({ kind: 'not_adjustment', layer: 'Background' }),
    };
    await expect(
      bindingOf(photoshopAdapter, 'exposure').run({ type: 'exposure', edit: 'Background' }, ctx)
    ).rejects.toThrow(/not an adjustment layer/);
  });
});

describe('add_adjustment edit elsewhere', () => {
  const gdoc = { editor: 'gimp' as const, id: '3' };

  it('GIMP passes the filter_id to its merging re-edit, with no mask', async () => {
    const r = recorder();
    await bindingOf(gimpAdapter, 'hue_saturation').run(
      { type: 'hue_saturation', edit: '12', saturation: 10 },
      r.ctx(gdoc)
    );
    expect(r.calls).toEqual([
      {
        tool: 'gimp_add_adjustment',
        args: { image: 3, filter_id: 12, type: 'hue_saturation', saturation: 10 },
      },
    ]);
  });

  it('GIMP refuses a filter_id that is not a number, and the curves-made types for now', async () => {
    const r = recorder();
    expect(
      await refused(
        bindingOf(gimpAdapter, 'exposure').run({ type: 'exposure', edit: 'Lift' }, r.ctx(gdoc))
      )
    ).toBe('bad_input');
    expect(
      await refused(
        bindingOf(gimpAdapter, 'color_balance').run(
          { type: 'color_balance', edit: '4' },
          r.ctx(gdoc)
        )
      )
    ).toBe('unsupported_op');
    expect(r.calls).toEqual([]);
  });

  it('GIMP refuses name, and a curve on another channel than the filter holds', async () => {
    const r = recorder({
      gimp_filter: () => ({
        content: [],
        structuredContent: {
          filters: [{ filter_id: 3, type: 'curves', params: { channel: 'value', points: [] } }],
        },
      }),
    });
    expect(
      await refused(
        bindingOf(gimpAdapter, 'exposure').run(
          { type: 'exposure', edit: '2', name: 'x' },
          r.ctx(gdoc)
        )
      )
    ).toBe('unsupported_field');
    await expect(
      bindingOf(gimpAdapter, 'curves').run(
        {
          type: 'curves',
          edit: '3',
          channel: 'blue',
          points: [
            [0, 0],
            [255, 255],
          ],
        },
        r.ctx(gdoc)
      )
    ).rejects.toThrow(/Filter 3 is the value curves; in GIMP each channel is its own filter/);
    await bindingOf(gimpAdapter, 'curves').run(
      {
        type: 'curves',
        edit: '3',
        channel: 'value',
        points: [
          [0, 0],
          [255, 250],
        ],
      },
      r.ctx(gdoc)
    );
    expect(r.calls.map((c) => c.tool)).toEqual([
      'gimp_filter',
      'gimp_filter',
      'gimp_add_adjustment',
    ]);
  });

  it('PhotoCraft re-tunes in place: only the fields given, on a layer of the same kind', async () => {
    const r = recorder();
    const ctx = r.ctx({ editor: 'photocraft', id: '0' });
    const fake = fakePhotoCraft({
      layers: [
        { name: 'E', adjustment: 'exposure' },
        { name: 'B', adjustment: 'colorBalance' },
      ],
    });
    setPhotoCraft(fake.backend);
    try {
      await bindingOf(photocraftAdapter, 'exposure').run(
        { type: 'exposure', edit: 'E', exposure: 1 },
        ctx
      );
      const e = fake.sent.find((c) => c.id === 'layer.setAdjustment')!;
      expect(e.params).toEqual({ layer: expect.any(Number), exposure: 1 });
      expect(fake.commands().some((id) => id.startsWith('layer.newAdjustmentLayer.'))).toBe(false);
      // A color balance range is one triple: the parts left out keep their current values.
      fake.state.layers[1].adjustment!.params = { shadows: [5, 6, 7] };
      await bindingOf(photocraftAdapter, 'color_balance').run(
        { type: 'color_balance', edit: 'B', range: 'shadows', magenta_green: -9 },
        ctx
      );
      expect(fake.sent.filter((c) => c.id === 'layer.setAdjustment')[1].params).toMatchObject({
        shadows: [5, -9, 7],
      });
      // Another kind, a layer that isn't an adjustment, or a field about its place: refused.
      for (const [args, code] of [
        [{ type: 'vibrance', edit: 'E', vibrance: 1 }, 'bad_input'],
        [{ type: 'exposure', edit: 'Background', exposure: 1 }, 'bad_input'],
        [{ type: 'exposure', edit: 'E', exposure: 1, group: 'G' }, 'unsupported_field'],
      ] as const) {
        expect(
          await refused(
            Promise.resolve().then(() =>
              bindingOf(photocraftAdapter, args.type).run({ ...args }, ctx)
            )
          ),
          JSON.stringify(args)
        ).toBe(code);
      }
    } finally {
      setPhotoCraft(undefined);
    }
  });
});

describe('presets', () => {
  const prep = (op: string, a: Record<string, unknown>) =>
    addAdjustment.prepare!(op, checkVerbArgs(addAdjustment, op, { type: op, ...a }));

  it('turn into the field they stand for, for every editor', () => {
    expect(prep('photo_filter', { preset: 'cooling_80', density: 30 })).toEqual({
      type: 'photo_filter',
      color: '#006dff',
      density: 30,
    });
    expect(prep('gradient_map', { preset: 'sepia' }).stops).toEqual([
      { color: '#331900', at: 0 },
      { color: '#996633', at: 50 },
      { color: '#f0dcb4', at: 100 },
    ]);
    // A re-tune can take a preset too.
    expect(prep('photo_filter', { edit: 'F', preset: 'warming_85' })).toMatchObject({
      color: '#ec8a00',
    });
  });

  it("refuses another type's preset, a preset with its field, and an empty gradient map", () => {
    expect(() => prep('photo_filter', { preset: 's_curve_light' })).toThrow(
      /No photo_filter preset is named s_curve_light. Its presets: warming_85/
    );
    expect(() => prep('curves', { preset: 'sepia' })).toThrow(/No curves preset/);
    expect(() => prep('photo_filter', { preset: 'sepia', color: '#112233' })).toThrow(
      /Give color or a preset, not both/
    );
    expect(() => prep('gradient_map', {})).toThrow(/needs stops or preset/);
    expect(() => prep('exposure', { exposure: 1, preset: 'sepia' })).toThrow(VerbError);
  });
});

describe('the edit field', () => {
  it('lifts the fields a new adjustment requires, and takes a filter_id given as a number', () => {
    expect(() => addAdjustment.prepare!('curves', { type: 'curves' })).toThrow(
      /needs points or preset/
    );
    expect(addAdjustment.prepare!('curves', { type: 'curves', edit: 'Curves 1' })).toEqual({
      type: 'curves',
      edit: 'Curves 1',
    });
    expect(
      checkVerbArgs(addAdjustment, 'curves', { type: 'curves', edit: 'Curves 1' })
    ).toMatchObject({
      edit: 'Curves 1',
    });
    expect(checkVerbArgs(addAdjustment, 'exposure', { type: 'exposure', edit: 12 })).toMatchObject({
      edit: '12',
    });
  });
});
