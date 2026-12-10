/**
 * add_effect's per-filter settings (lens_blur iris_shape, radial_blur render_quality, ripple_size,
 * undefined_areas, preserve_shape, map_fit): each editor's binding, the refusals, the old ps_filter
 * call that carries each, and the Smart Filter read-back.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { photoshopAdjust } from '@editmamei/verbs/families/adjust/photoshop.ts';
import { gimpAdjust } from '@editmamei/verbs/families/adjust/gimp.ts';
import { PS_FILTER_CODECS } from '@editmamei/verbs/families/adjust/ps-filters.ts';
import { addEffect } from '@editmamei/verbs/families/adjust/spec.ts';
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
const filterCall = (calls: { tool: string; args: Args }[]) =>
  calls.find((c) => c.tool === 'ps_filter')!.args;

describe('add_effect settings in Photoshop', () => {
  const cases: [string, Args, Args][] = [
    [
      'lens_blur',
      { type: 'lens_blur', radius_px: 12, iris_shape: 'octagon' },
      { type: 'lens_blur', radius: 12, iris_shape: 'octagon' },
    ],
    [
      'radial_blur',
      { type: 'radial_blur', style: 'zoom', render_quality: 'best' },
      { type: 'radial_blur', method: 'zoom', quality: 'best' },
    ],
    [
      'distort',
      { type: 'distort', style: 'ripple', amount: 50, ripple_size: 'large' },
      { type: 'distort', mode: 'ripple', amount: 50, size: 'large' },
    ],
    [
      'distort',
      { type: 'distort', style: 'wave', undefined_areas: 'wrap_around' },
      { type: 'distort', mode: 'wave', undefined_areas: 'wrap_around' },
    ],
    [
      'maximum',
      { type: 'maximum', radius_px: 3, preserve_shape: 'squareness' },
      { type: 'other', mode: 'maximum', radius: 3, preserve: 'squareness' },
    ],
    [
      'minimum',
      { type: 'minimum', radius_px: 3, preserve_shape: 'roundness' },
      { type: 'other', mode: 'minimum', radius: 3, preserve: 'roundness' },
    ],
    [
      'displace',
      {
        type: 'displace',
        file_path: 'C:/m.psd',
        map_fit: 'tile',
        undefined_areas: 'wrap_around',
      },
      {
        type: 'displace',
        map_path: 'C:/m.psd',
        displacement_map: 'tile',
        undefined_areas: 'wrap_around',
      },
    ],
    [
      'lens_blur',
      { type: 'lens_blur', radius_px: 5, depth_source: 'transparency' },
      { type: 'lens_blur', radius: 5, depth_source: 'transparency' },
    ],
    [
      'radial_blur',
      { type: 'radial_blur', center_percent: [25, 75] },
      { type: 'radial_blur', center_x: 0.25, center_y: 0.75 },
    ],
    [
      'distort',
      { type: 'distort', style: 'polar', polar_conversion: 'polar_to_rect' },
      { type: 'distort', mode: 'polar', conversion: 'polar_to_rect' },
    ],
    [
      'stylize',
      { type: 'stylize', style: 'wind', wind_method: 'blast', wind_direction: 'right' },
      { type: 'stylize', mode: 'wind', wind_method: 'blast', wind_direction: 'right' },
    ],
    [
      'stylize',
      { type: 'stylize', style: 'trace_contour', contour_edge: 'upper' },
      { type: 'stylize', mode: 'trace_contour', edge: 'upper' },
    ],
    [
      'stylize',
      { type: 'stylize', style: 'tiles', tile_offset_percent: 40 },
      { type: 'stylize', mode: 'tiles', offset: 40 },
    ],
  ];

  it.each(cases)('passes %s settings on to ps_filter by their old names', async (t, a, want) => {
    expect(() => checkVerbArgs(addEffect, t, a)).not.toThrow();
    const { calls, ctx } = harness('photoshop');
    await run(fx[t], a, ctx);
    expect(filterCall(calls)).toMatchObject({ op: 'apply', ...want });
  });

  it('leaves a setting out of the call when the verb call leaves it out', async () => {
    const { calls, ctx } = harness('photoshop');
    await run(fx.displace, { type: 'displace', file_path: 'C:/m.psd' }, ctx);
    const sent = filterCall(calls);
    expect(sent).not.toHaveProperty('displacement_map');
    expect(sent).not.toHaveProperty('undefined_areas');
  });

  it('refuses a setting the chosen style does not use', async () => {
    const { ctx } = harness('photoshop');
    const wrong: [Args, string][] = [
      [{ type: 'distort', style: 'twirl', ripple_size: 'small' }, 'ripple_size'],
      [{ type: 'distort', style: 'ripple', undefined_areas: 'wrap_around' }, 'undefined_areas'],
      [{ type: 'distort', style: 'wave', ripple_size: 'small' }, 'ripple_size'],
    ];
    for (const [a, field] of wrong) {
      await expect(run(fx.distort, a, ctx)).rejects.toMatchObject({
        code: 'bad_input',
        extra: { fields: [field] },
      });
    }
  });

  it('refuses values outside the enums', () => {
    for (const a of [
      { type: 'lens_blur', radius_px: 4, iris_shape: 'circle' },
      { type: 'radial_blur', render_quality: 'fast' },
      { type: 'maximum', radius_px: 2, preserve_shape: 'round' },
      { type: 'displace', file_path: 'C:/m.psd', map_fit: 'center' },
    ]) {
      expect(() => checkVerbArgs(addEffect, a.type, a)).toThrow();
    }
  });
});

describe('add_effect settings in GIMP', () => {
  it('refuses lens_blur iris_shape, naming the field', async () => {
    const { ctx } = harness('gimp');
    await expect(
      run(
        gimpAdjust.add_effect!.lens_blur,
        { type: 'lens_blur', radius_px: 8, iris_shape: 'hexagon' },
        ctx
      )
    ).rejects.toMatchObject({ code: 'unsupported_field', extra: { fields: ['iris_shape'] } });
  });

  it('has none of the filters the other settings belong to', () => {
    for (const t of ['radial_blur', 'distort', 'maximum', 'minimum', 'displace']) {
      expect(gimpAdjust.add_effect![t], t).toBeUndefined();
    }
  });
});

describe('old ps_filter calls carrying these settings', () => {
  const apply = { apply_to_active_layer: true, as_smart_filter: true };
  const conv = (a: Args) => {
    const c = convertCall('ps_filter', { ...apply, ...a });
    return c.exact ? c.args : undefined;
  };

  it('become add_effect calls with the setting under its new name', () => {
    expect(conv({ type: 'lens_blur', radius: 9, iris_shape: 'pentagon' })).toMatchObject({
      type: 'lens_blur',
      radius_px: 9,
      iris_shape: 'pentagon',
      smart: true,
    });
    expect(conv({ type: 'radial_blur', method: 'zoom', quality: 'draft' })).toMatchObject({
      type: 'radial_blur',
      style: 'zoom',
      render_quality: 'draft',
    });
    expect(conv({ type: 'distort', mode: 'ripple', amount: 20, size: 'small' })).toMatchObject({
      type: 'distort',
      style: 'ripple',
      amount: 20,
      ripple_size: 'small',
    });
    expect(conv({ type: 'distort', mode: 'wave', undefined_areas: 'wrap_around' })).toMatchObject({
      type: 'distort',
      style: 'wave',
      undefined_areas: 'wrap_around',
    });
    expect(
      conv({ type: 'other', mode: 'minimum', radius: 4, preserve: 'squareness' })
    ).toMatchObject({ type: 'minimum', radius_px: 4, preserve_shape: 'squareness' });
    expect(
      conv({
        type: 'displace',
        map_path: 'C:/m.psd',
        displacement_map: 'tile',
        undefined_areas: 'wrap_around',
      })
    ).toMatchObject({
      type: 'displace',
      file_path: 'C:/m.psd',
      map_fit: 'tile',
      undefined_areas: 'wrap_around',
    });
  });

  it('keep the settings a mode does not take unconverted', () => {
    expect(conv({ type: 'distort', mode: 'twirl', size: 'small' })).toBeUndefined();
    expect(
      conv({ type: 'distort', mode: 'ripple', undefined_areas: 'wrap_around' })
    ).toBeUndefined();
  });

  it('carry remove_mode as remove_blur and op as the manage_filters op', () => {
    expect(conv({ type: 'smart_sharpen', remove_mode: 'motionBlur' })).toMatchObject({
      remove_blur: 'motion',
    });
    expect(convertCall('ps_filter', { op: 'remove', index: 2 })).toMatchObject({
      verb: 'manage_filters',
      args: { op: 'remove', filter_id: 2 },
    });
    expect(
      convertCall('ps_filter', { op: 'set_visibility', index: 1, enabled: false })
    ).toMatchObject({ verb: 'manage_filters', args: { op: 'hide', filter_id: 1 } });
  });
});

describe('Smart Filter read-back of these settings', () => {
  const size = RAW._size;
  const read = (cls: string, label: string) =>
    PS_FILTER_CODECS[cls].read(RAW[label].settings!, size);

  it('reports the captured values in add_effect terms', () => {
    expect(read('radialBlur', 'radial_blur')).toMatchObject({
      style: 'zoom',
      render_quality: 'good',
    });
    expect(read('ripple', 'distort_ripple')).toMatchObject({ amount: 150, ripple_size: 'medium' });
    expect(read('wave', 'distort_wave')).toMatchObject({ undefined_areas: 'repeat_edge' });
    expect(read('maximum', 'maximum')).toMatchObject({ radius_px: 2, preserve_shape: 'roundness' });
    expect(read('minimum', 'minimum')).toMatchObject({ preserve_shape: 'roundness' });
  });

  it('re-tune each one, writing the id Photoshop stores', () => {
    const size = RAW._size;
    const cases: [string, string, string, unknown, string, string, string][] = [
      ['radialBlur', 'radial_blur', 'render_quality', 'best', 'blurQuality', 'blurQuality', 'best'],
      [
        'radialBlur',
        'radial_blur',
        'render_quality',
        'draft',
        'blurQuality',
        'blurQuality',
        'draft',
      ],
      ['ripple', 'distort_ripple', 'ripple_size', 'large', 'rippleSize', 'rippleSize', 'large'],
      ['ripple', 'distort_ripple', 'ripple_size', 'small', 'rippleSize', 'rippleSize', 'small'],
      [
        'wave',
        'distort_wave',
        'undefined_areas',
        'wrap_around',
        'undefinedArea',
        'undefinedArea',
        'wrapAround',
      ],
      [
        'maximum',
        'maximum',
        'preserve_shape',
        'squareness',
        'preserveShape',
        'preserveShape',
        'squareness',
      ],
      [
        'polar',
        'distort_polar',
        'polar_conversion',
        'polar_to_rect',
        'convert',
        'convert',
        'polarToRect',
      ],
      ['wind', 'stylize_wind', 'wind_method', 'stagger', 'windMethod', 'windMethod', 'stagger'],
      ['wind', 'stylize_wind', 'wind_direction', 'right', 'direction', 'direction', 'right'],
      [
        'traceContour',
        'stylize_trace_contour',
        'contour_edge',
        'upper',
        'edge',
        'contourEdge',
        'upper',
      ],
    ];
    for (const [cls, label, field, value, key, enumType, id] of cases) {
      const codec = PS_FILTER_CODECS[cls];
      expect(codec.fields, field).toContain(field);
      const next = codec.apply(RAW[label].settings!, { [field]: value }, size);
      expect(next[key], field).toEqual({ t: 'e', e: enumType, v: id });
      expect(codec.read(next, size)[field], field).toBe(value);
    }
  });

  it('write an unchanged value back as it was read', () => {
    const size = RAW._size;
    const s = RAW.distort_ripple.settings!;
    const next = PS_FILTER_CODECS.ripple.apply(s, { ripple_size: 'medium' }, size);
    expect(next.rippleSize).toEqual(s.rippleSize);
  });
});

describe('on_copy and center_percent', () => {
  it('filters a duplicate, baked, through ps_filter', async () => {
    const { calls, ctx } = harness('photoshop');
    await run(fx.gaussian_blur, { type: 'gaussian_blur', radius_px: 4, on_copy: true }, ctx);
    expect(calls.map((c) => c.tool)).toEqual(['script', 'ps_filter']);
    expect(calls[1].args).toMatchObject({ apply_to_active_layer: false, as_smart_filter: false });
  });

  it('runs a baked adjustment-style effect on the copy too', async () => {
    const { calls, ctx } = harness('photoshop');
    await run(fx.equalize, { type: 'equalize', on_copy: true }, ctx);
    expect(calls.at(-1)).toMatchObject({
      tool: 'ps_apply_adjustment',
      args: { apply_to_active_layer: false },
    });
  });

  it('refuses it with what a copy cannot have, and where there is no copy to make', async () => {
    const { ctx } = harness('photoshop');
    for (const [a, field] of [
      [{ type: 'gaussian_blur', radius_px: 4, on_copy: true, smart: true }, 'smart'],
      [{ type: 'gaussian_blur', radius_px: 4, on_copy: true, opacity: 50 }, 'opacity'],
      [{ type: 'gaussian_blur', radius_px: 4, on_copy: true, edit: '1' }, 'edit'],
    ] as [Args, string][]) {
      await expect(run(fx.gaussian_blur, a, ctx)).rejects.toMatchObject({
        extra: { fields: [field] },
      });
    }
    await expect(run(fx.grain, { type: 'grain', on_copy: true }, ctx)).rejects.toMatchObject({
      code: 'unsupported_field',
      extra: { fields: ['on_copy'] },
    });
    await expect(
      run(
        gimpAdjust.add_effect!.gaussian_blur,
        { type: 'gaussian_blur', radius_px: 2, on_copy: true },
        harness('gimp').ctx
      )
    ).rejects.toMatchObject({ code: 'unsupported_field', extra: { fields: ['on_copy'] } });
  });

  it('refuses center together with center_percent', async () => {
    const { ctx } = harness('photoshop');
    await expect(
      run(fx.radial_blur, { type: 'radial_blur', center: [1, 1], center_percent: [50, 50] }, ctx)
    ).rejects.toMatchObject({ code: 'bad_input', extra: { fields: ['center_percent'] } });
  });

  it('refuses GIMP lens_blur depth_source, naming it', async () => {
    await expect(
      run(
        gimpAdjust.add_effect!.lens_blur,
        { type: 'lens_blur', radius_px: 8, depth_source: 'transparency' },
        harness('gimp').ctx
      )
    ).rejects.toMatchObject({ extra: { fields: ['depth_source'] } });
  });
});

describe('more old ps_filter calls', () => {
  const conv = (a: Args) => {
    const c = convertCall('ps_filter', a);
    return c.exact ? c.args : undefined;
  };
  const apply = { apply_to_active_layer: true, as_smart_filter: true };

  it('convert each setting under its new name', () => {
    expect(
      conv({ ...apply, type: 'lens_blur', radius: 5, depth_source: 'transparency' })
    ).toMatchObject({
      depth_source: 'transparency',
    });
    expect(conv({ ...apply, type: 'radial_blur', center_x: 0.25 })).toMatchObject({
      center_percent: [25, 50],
    });
    expect(
      conv({ ...apply, type: 'distort', mode: 'polar', conversion: 'rect_to_polar' })
    ).toMatchObject({
      polar_conversion: 'rect_to_polar',
    });
    expect(
      conv({
        ...apply,
        type: 'stylize',
        mode: 'wind',
        wind_method: 'stagger',
        wind_direction: 'right',
      })
    ).toMatchObject({ wind_method: 'stagger', wind_direction: 'right' });
    expect(conv({ ...apply, type: 'stylize', mode: 'trace_contour', edge: 'upper' })).toMatchObject(
      {
        contour_edge: 'upper',
      }
    );
    expect(conv({ ...apply, type: 'stylize', mode: 'tiles', offset: 25 })).toMatchObject({
      tile_offset_percent: 25,
    });
    expect(conv({ type: 'blur', mode: 'box_blur', radius: 3 })).toMatchObject({
      type: 'box_blur',
      on_copy: true,
      smart: false,
    });
  });

  it('turn the default copy into on_copy, for ps_apply_adjustment too', () => {
    expect(conv({ type: 'stylize', mode: 'find_edges' })).toMatchObject({ on_copy: true });
    expect(convertCall('ps_apply_adjustment', { type: 'equalize' })).toMatchObject({
      verb: 'add_effect',
      args: { type: 'equalize', on_copy: true },
    });
    expect(
      convertCall('ps_apply_adjustment', { type: 'equalize', apply_to_active_layer: true })
    ).toMatchObject({ args: { type: 'equalize' } });
  });
});

describe('read-back of the numeric and enum settings', () => {
  const size = RAW._size;
  it('reads tiles, wind, contour and polar', () => {
    expect(PS_FILTER_CODECS.tiles.read(RAW.stylize_tiles.settings!, size)).toMatchObject({
      tile_offset_percent: 10,
    });
    expect(PS_FILTER_CODECS.tiles.fields).toContain('tile_offset_percent');
    expect(PS_FILTER_CODECS.wind.read(RAW.stylize_wind.settings!, size)).toMatchObject({
      wind_method: 'wind',
      wind_direction: 'left',
    });
    expect(
      PS_FILTER_CODECS.traceContour.read(RAW.stylize_trace_contour.settings!, size)
    ).toMatchObject({
      contour_edge: 'lower',
    });
    expect(PS_FILTER_CODECS.polar.read(RAW.distort_polar.settings!, size)).toMatchObject({
      polar_conversion: 'rect_to_polar',
    });
  });
});
