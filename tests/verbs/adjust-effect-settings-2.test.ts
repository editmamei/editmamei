/**
 * add_effect wave settings and fill gradient settings: bindings, refusals, old-call conversion,
 * Smart Filter read-back; and the old ps_filter fields that map onto an existing verb field.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { photoshopAdjust } from '@editmamei/verbs/families/adjust/photoshop.ts';
import { gimpAdjust } from '@editmamei/verbs/families/adjust/gimp.ts';
import { PS_FILTER_CODECS } from '@editmamei/verbs/families/adjust/ps-filters.ts';
import { addEffect, fill } from '@editmamei/verbs/families/adjust/spec.ts';
import { checkVerbArgs } from '@editmamei/verbs/check-args.ts';
import { convertCall } from '@editmamei/verbs/convert.ts';
import type { PsDesc } from '@editmamei/verbs/adapters/ps-descriptor.ts';
import type { BindContext, Binding, EditorId } from '@editmamei/verbs/types.ts';

type Args = Record<string, unknown>;

const RAW = JSON.parse(
  readFileSync(new URL('../fixtures/ps-filter-trees.json', import.meta.url), 'utf8')
) as Record<string, { settings?: PsDesc }> & { _size: { width: number; height: number } };

function harness(editor: EditorId) {
  const calls: { tool: string; args: Args }[] = [];
  const ctx: BindContext = {
    doc: { editor, id: '1' },
    has: () => true,
    invoke: async (tool, args): Promise<ToolResult> => {
      calls.push({ tool, args });
      return { content: [], structuredContent: {} };
    },
    executeScript: async (body) => {
      calls.push({ tool: 'script', args: { body } });
      return { smart: true };
    },
  };
  return { calls, ctx };
}

const run = (b: Binding | undefined, args: Args, ctx: BindContext) => b!.run(args, ctx);
const fx = photoshopAdjust.add_effect!;
const stops = [
  { color: '#102030', at: 0 },
  { color: '#ffffff', at: 100 },
];

describe('wave settings', () => {
  const wave = {
    type: 'distort',
    style: 'wave',
    wave_generators: 8,
    wavelength_min: 20,
    wavelength_max: 200,
    amplitude_min: 3,
    amplitude_max: 40,
  };

  it('go to ps_filter as its own fields', async () => {
    expect(() => checkVerbArgs(addEffect, 'distort', wave)).not.toThrow();
    const { calls, ctx } = harness('photoshop');
    await run(fx.distort, wave, ctx);
    expect(calls.find((c) => c.tool === 'ps_filter')!.args).toMatchObject({
      mode: 'wave',
      generators: 8,
      wavelength_min: 20,
      wavelength_max: 200,
      amplitude_min: 3,
      amplitude_max: 40,
    });
  });

  it('refuse a minimum above its maximum, counting the default, and other styles', async () => {
    const { ctx } = harness('photoshop');
    await expect(
      run(fx.distort, { type: 'distort', style: 'wave', wavelength_min: 300 }, ctx)
    ).rejects.toMatchObject({
      code: 'bad_input',
      extra: { fields: ['wavelength_min', 'wavelength_max'] },
    });
    await expect(
      run(fx.distort, { type: 'distort', style: 'wave', amplitude_max: 2 }, ctx)
    ).rejects.toMatchObject({ code: 'bad_input' });
    await expect(
      run(fx.distort, { type: 'distort', style: 'ripple', wave_generators: 3 }, ctx)
    ).rejects.toMatchObject({ code: 'bad_input', extra: { fields: ['wave_generators'] } });
  });

  it('convert from the old call', () => {
    const c = convertCall('ps_filter', {
      type: 'distort',
      mode: 'wave',
      generators: 8,
      wavelength_min: 20,
      amplitude_max: 40,
      apply_to_active_layer: true,
    });
    expect(c).toMatchObject({
      exact: true,
      args: { style: 'wave', wave_generators: 8, wavelength_min: 20, amplitude_max: 40 },
    });
  });

  it('read back, and re-tune, from the captured tree', () => {
    const codec = PS_FILTER_CODECS.wave;
    const size = RAW._size;
    expect(codec.read(RAW.distort_wave.settings!, size)).toMatchObject({
      wave_generators: 5,
      wavelength_min: 10,
      wavelength_max: 120,
      amplitude_min: 5,
      amplitude_max: 35,
    });
    const next = codec.apply(RAW.distort_wave.settings!, { wavelength_max: 90 }, size);
    expect(codec.read(next, size)).toMatchObject({ wavelength_max: 90, wavelength_min: 10 });
  });
});

describe('gradient fill settings', () => {
  const grad = {
    op: 'gradient_layer',
    stops,
    scale_percent: 80,
    reverse: true,
    dither: false,
    offset_percent: [10, -20],
  };

  it('go to ps_add_fill_layer under its old names', async () => {
    expect(() => checkVerbArgs(fill, 'gradient_layer', grad)).not.toThrow();
    const { calls, ctx } = harness('photoshop');
    await run(photoshopAdjust.fill!.gradient_layer, grad, ctx);
    expect(calls.find((c) => c.tool === 'ps_add_fill_layer')!.args).toMatchObject({
      fill_type: 'gradient',
      scale: 80,
      reverse: true,
      dither: false,
      offset_x: 10,
      offset_y: -20,
    });
  });

  it('send opacity_stops on their own positions, and refuse them beside stop opacity', async () => {
    const { calls, ctx } = harness('photoshop');
    const own = [
      { at: 0, opacity: 100 },
      { at: 60, opacity: 0 },
    ];
    await run(
      photoshopAdjust.fill!.gradient_layer,
      { op: 'gradient_layer', stops, opacity_stops: own },
      ctx
    );
    expect(calls.find((c) => c.tool === 'ps_add_fill_layer')!.args).toMatchObject({
      opacity_stops: [
        { opacity: 100, location: 0 },
        { opacity: 0, location: 60 },
      ],
    });
    await expect(
      run(
        photoshopAdjust.fill!.gradient_layer,
        {
          op: 'gradient_layer',
          stops: [{ ...stops[0], opacity: 50 }, stops[1]],
          opacity_stops: own,
        },
        ctx
      )
    ).rejects.toMatchObject({ code: 'bad_input', extra: { fields: ['opacity_stops'] } });
  });

  it('in GIMP: reverse turns the ramp round; the rest is refused by name', async () => {
    const { calls, ctx } = harness('gimp');
    await run(
      gimpAdjust.fill!.gradient_layer,
      {
        op: 'gradient_layer',
        stops: [
          { color: '#000000', at: 0 },
          { color: '#ffffff', at: 25 },
        ],
        reverse: true,
        angle_degrees: -90,
      },
      ctx
    );
    expect(calls.find((c) => c.tool === 'gimp_fill')!.args.stops).toEqual([
      { offset: 0.75, color: '#ffffff' },
      { offset: 1, color: '#000000' },
    ]);
    await expect(
      run(
        gimpAdjust.fill!.gradient_layer,
        { op: 'gradient_layer', stops, dither: false, scale_percent: 50 },
        ctx
      )
    ).rejects.toMatchObject({
      code: 'unsupported_field',
      extra: { fields: ['dither'] },
    });
  });

  it('convert from the old call, opacity stops on or off the color stops', () => {
    const base = {
      fill_type: 'gradient',
      stops: [
        { red: 0, green: 0, blue: 0, location: 0 },
        { red: 255, green: 255, blue: 255, location: 100 },
      ],
      scale: 80,
      reverse: true,
      dither: false,
      offset_x: 5,
    };
    expect(convertCall('ps_add_fill_layer', base)).toMatchObject({
      exact: true,
      args: { scale_percent: 80, reverse: true, dither: false, offset_percent: [5, 0] },
    });
    const on = convertCall('ps_add_fill_layer', {
      ...base,
      opacity_stops: [
        { opacity: 100, location: 0 },
        { opacity: 0, location: 100 },
      ],
    });
    expect(on).toMatchObject({ args: { stops: [{ opacity: 100 }, { opacity: 0 }] } });
    const off = convertCall('ps_add_fill_layer', {
      ...base,
      opacity_stops: [
        { opacity: 100, location: 0 },
        { opacity: 0, location: 50 },
      ],
    });
    expect(off).toMatchObject({
      exact: true,
      args: {
        opacity_stops: [
          { at: 0, opacity: 100 },
          { at: 50, opacity: 0 },
        ],
      },
    });
  });
});

describe('old fields that map onto an existing verb field', () => {
  const conv = (a: Args) => {
    const c = convertCall('ps_filter', {
      apply_to_active_layer: true,
      as_smart_filter: true,
      ...a,
    });
    return c.exact ? c : undefined;
  };

  it('method is style, mode is style or the type, remove_mode is remove_blur', () => {
    expect(conv({ type: 'radial_blur', method: 'zoom' })).toMatchObject({
      verb: 'add_effect',
      args: { type: 'radial_blur', style: 'zoom' },
    });
    expect(conv({ type: 'pixelate', mode: 'mosaic' })).toMatchObject({
      args: { type: 'pixelate', style: 'mosaic' },
    });
    expect(conv({ type: 'other', mode: 'maximum', radius: 2 })).toMatchObject({
      args: { type: 'maximum', radius_px: 2 },
    });
    expect(conv({ type: 'blur', mode: 'surface_blur', radius: 3 })).toMatchObject({
      args: { type: 'surface_blur', radius_px: 3 },
    });
    expect(conv({ type: 'smart_sharpen', remove_mode: 'gaussianBlur' })).toMatchObject({
      args: { type: 'smart_sharpen', remove_blur: 'gaussian' },
    });
  });

  it('blend_mode and op are manage_filters set_blend and its ops', () => {
    expect(
      convertCall('ps_filter', { op: 'set_blend', index: 2, blend_mode: 'MULTIPLY', opacity: 50 })
    ).toMatchObject({
      verb: 'manage_filters',
      args: { op: 'set_blend', filter_id: 2, opacity: 50, blend_mode: 'multiply' },
    });
    expect(convertCall('ps_filter', { op: 'list' })).toMatchObject({
      verb: 'manage_filters',
      args: { op: 'list' },
    });
    expect(
      convertCall('ps_filter', { op: 'set_visibility', index: 3, enabled: true })
    ).toMatchObject({
      args: { op: 'show', filter_id: 3 },
    });
  });
});
