/**
 * The remaining add_effect settings: GIMP's vignette, noise, lens blur and surface blur controls,
 * and Photoshop's lens blur, smart sharpen, noise reduction, wave, zigzag, fibers and oil paint
 * ones: bindings, refusals, old-call conversion, read-back and re-tune.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { photoshopAdjust } from '@editmamei/verbs/families/adjust/photoshop.ts';
import { gimpAdjust, gimpEffectArgs } from '@editmamei/verbs/families/adjust/gimp.ts';
import { PS_FILTER_CODECS } from '@editmamei/verbs/families/adjust/ps-filters.ts';
import { addEffect } from '@editmamei/verbs/families/adjust/spec.ts';
import { describeGimpFilter } from '@editmamei/verbs/families/core/gimp-read.ts';
import { checkVerbArgs } from '@editmamei/verbs/check-args.ts';
import { convertCall } from '@editmamei/verbs/convert.ts';
import type { PsDesc } from '@editmamei/verbs/adapters/ps-descriptor.ts';
import type { BindContext, Binding, EditorId } from '@editmamei/verbs/types.ts';

type Args = Record<string, unknown>;

const RAW = JSON.parse(
  readFileSync(new URL('../fixtures/ps-filter-trees.json', import.meta.url), 'utf8')
) as Record<string, { settings?: PsDesc }> & { _size: { width: number; height: number } };
const size = RAW._size;

function harness(editor: EditorId) {
  const calls: { tool: string; args: Args }[] = [];
  const ctx: BindContext = {
    doc: { editor, id: '1' },
    has: () => true,
    invoke: async (tool, args): Promise<ToolResult> => {
      calls.push({ tool, args });
      return { content: [], structuredContent: {} };
    },
    executeScript: async () => ({ smart: true }),
  };
  return { calls, ctx };
}
const run = (b: Binding | undefined, args: Args, ctx: BindContext) => b!.run(args, ctx);
const fx = photoshopAdjust.add_effect!;

describe('Photoshop settings go to ps_filter under its names', () => {
  const cases: [string, Args, Args][] = [
    [
      'lens_blur',
      {
        type: 'lens_blur',
        radius_px: 9,
        iris_curvature: 30,
        iris_rotation_degrees: 45,
        specular_brightness: 80,
        specular_threshold: 240,
        amount: 10,
        distribution: 'gaussian',
        monochrome: false,
        focal_distance: 100,
        invert_depth: true,
      },
      {
        iris_blade_curvature: 30,
        iris_rotation: 45,
        specular_brightness: 80,
        specular_threshold: 240,
        noise_amount: 10,
        noise_distribution: 'gaussian',
        noise_monochromatic: false,
        focal_distance: 100,
        invert_depth: true,
      },
    ],
    [
      'smart_sharpen',
      {
        type: 'smart_sharpen',
        remove_blur: 'motion',
        angle_degrees: 30,
        shadow_fade: 10,
        shadow_width: 40,
        shadow_radius_px: 20,
        highlight_fade: 5,
        highlight_width: 60,
        highlight_radius_px: 25,
      },
      {
        motion_angle: 30,
        shadow_fade: 10,
        shadow_tonal_width: 40,
        shadow_radius: 20,
        highlight_fade: 5,
        highlight_tonal_width: 60,
        highlight_radius: 25,
      },
    ],
    [
      'noise_reduction',
      {
        type: 'noise_reduction',
        sharpen_details: 40,
        remove_jpeg_artifact: true,
        per_channel: true,
      },
      { sharpen_details: 40, remove_jpeg_artifact: true, per_channel: true },
    ],
    ['distort', { type: 'distort', style: 'zigzag', ridges: 8 }, { mode: 'zigzag', ridges: 8 }],
    [
      'distort',
      { type: 'distort', style: 'wave', horizontal_scale: 50, vertical_scale: 60, seed: 7 },
      { mode: 'wave', scale_horizontal: 50, scale_vertical: 60, random_seed: 7 },
    ],
    [
      'render',
      { type: 'render', style: 'fibers', variance: 20, fiber_strength: 8, seed: 3 },
      { mode: 'fibers', variance: 20, fiber_strength: 8, seed: 3 },
    ],
    [
      'oil_paint',
      {
        type: 'oil_paint',
        brush_scale: 1.2,
        bristle_detail: 5,
        light_direction_degrees: 30,
        shine: 2,
        lighting: false,
      },
      { brush_scale: 1.2, bristle_detail: 5, light_direction: 30, shine: 2, lighting_on: false },
    ],
  ];

  it.each(cases)('%s', async (t, a, want) => {
    expect(() => checkVerbArgs(addEffect, t, a)).not.toThrow();
    const { calls, ctx } = harness('photoshop');
    await run(fx[t], a, ctx);
    expect(calls.find((c) => c.tool === 'ps_filter')!.args).toMatchObject(want);
  });

  it('sends the vignette feather and midpoint, and refuses what it has no control for', async () => {
    const { calls, ctx } = harness('photoshop');
    await run(fx.vignette, { type: 'vignette', amount: 30, feather: 70, midpoint: 40 }, ctx);
    expect(calls.find((c) => c.tool === 'ps_apply_camera_raw')!.args).toMatchObject({
      post_crop_vignette: { amount: -30, feather: 70, midpoint: 40 },
    });
    for (const [t, a, field] of [
      ['vignette', { type: 'vignette', center_percent: [10, 10] }, 'center_percent'],
      ['add_noise', { type: 'add_noise', amount: 3, seed: 1 }, 'seed'],
      ['add_noise', { type: 'add_noise', amount: 3, alpha_noise: 5 }, 'alpha_noise'],
      ['gaussian_blur', { type: 'gaussian_blur', radius_px: 3, name: 'x' }, 'name'],
    ] as [string, Args, string][]) {
      await expect(run(fx[t], a, harness('photoshop').ctx)).rejects.toMatchObject({
        code: 'unsupported_field',
        extra: { fields: [field] },
      });
    }
  });

  it('refuses a setting on a style or blur it does not belong to', async () => {
    const { ctx } = harness('photoshop');
    for (const [t, a, field] of [
      ['smart_sharpen', { type: 'smart_sharpen', angle_degrees: 10 }, 'angle_degrees'],
      ['distort', { type: 'distort', style: 'ripple', ridges: 3 }, 'ridges'],
      ['distort', { type: 'distort', style: 'twirl', seed: 3 }, 'seed'],
      ['render', { type: 'render', style: 'clouds', variance: 3 }, 'variance'],
    ] as [string, Args, string][]) {
      await expect(run(fx[t], a, ctx)).rejects.toMatchObject({
        code: 'bad_input',
        extra: { fields: [field] },
      });
    }
  });
});

describe('GIMP settings', () => {
  it('maps the vignette feather, midpoint and center onto softness, gamma, center', () => {
    expect(
      gimpEffectArgs({
        type: 'vignette',
        amount: 25,
        feather: 100,
        midpoint: 50,
        center_percent: [30, 70],
      }).args
    ).toMatchObject({
      strength: 0.484,
      softness: 0.849,
      gamma: 1.873,
      radius: 1.1149,
      center_x: 0.3,
      center_y: 0.7,
    });
  });

  it('maps lens blur, noise and surface blur', () => {
    expect(
      gimpEffectArgs({ type: 'lens_blur', radius_px: 10, specular_brightness: 51 }).args
    ).toMatchObject({
      highlight_factor: 0.2,
    });
    expect(
      gimpEffectArgs({ type: 'add_noise', amount: 2, alpha_noise: 10, seed: 5 }).args
    ).toMatchObject({
      alpha: 0.1,
      seed: 5,
    });
    expect(gimpEffectArgs({ type: 'surface_blur', threshold: 20 }).args).toMatchObject({
      edge_preservation: 0.08,
    });
    expect(
      gimpEffectArgs({ type: 'gaussian_blur', radius_px: 2, name: 'Soft' }).args
    ).toMatchObject({
      name: 'Soft',
    });
  });

  it('refuses what its lens blur and noise reduction lack, naming the fields', async () => {
    const { ctx } = harness('gimp');
    for (const [t, a, fields] of [
      [
        'lens_blur',
        { type: 'lens_blur', radius_px: 4, iris_curvature: 10, focal_distance: 3 },
        ['iris_curvature', 'focal_distance'],
      ],
      [
        'lens_blur',
        { type: 'lens_blur', radius_px: 4, specular_threshold: 1, amount: 2 },
        ['specular_threshold', 'amount'],
      ],
      [
        'noise_reduction',
        { type: 'noise_reduction', sharpen_details: 3, per_channel: true },
        ['sharpen_details', 'per_channel'],
      ],
    ] as [string, Args, string[]][]) {
      await expect(run(gimpAdjust.add_effect![t], a, ctx)).rejects.toMatchObject({
        code: 'unsupported_field',
        extra: { fields },
      });
    }
  });

  it('reads the settings back from a filter list entry', () => {
    const d = (type: string, params: Args) =>
      describeGimpFilter({ filter_id: 1, name: 'f', source: 'editmamei', type, params }).settings;
    expect(
      d('vignette', { radius: 2, softness: 1, gamma: 2, center_x: 0.5, center_y: 0.25 })
    ).toMatchObject({
      amount: 25,
      feather: 100,
      midpoint: 50,
      center_percent: [50, 25],
    });
    expect(d('lens_blur', { radius: 5, highlight_factor: 0.2 })).toMatchObject({
      specular_brightness: 51,
    });
    expect(d('add_noise', { noise_amount: 0.02, alpha: 0.1, seed: 4 })).toMatchObject({
      alpha_noise: 10,
      seed: 4,
    });
    expect(d('surface_blur', { radius: 3, edge_preservation: 0.08 })).toMatchObject({
      threshold: 20,
    });
  });
});

describe('old calls', () => {
  const conv = (tool: string, a: Args) => {
    const c = convertCall(tool, a);
    return c.exact ? c.args : undefined;
  };
  const ps = { apply_to_active_layer: true, as_smart_filter: true };

  it('gimp_add_effect settings convert, name included', () => {
    expect(
      conv('gimp_add_effect', {
        image: 1,
        type: 'vignette',
        name: 'Corners',
        radius: 2,
        softness: 0.5,
        gamma: 2,
        center_x: 0.25,
      })
    ).toMatchObject({
      type: 'vignette',
      name: 'Corners',
      feather: 43.32,
      midpoint: 50,
      center_percent: [25, 50],
    });
    expect(
      conv('gimp_add_effect', { image: 1, type: 'lens_blur', radius: 8, highlight_factor: 0.4 })
    ).toMatchObject({
      specular_brightness: 102,
    });
    expect(
      conv('gimp_add_effect', {
        image: 1,
        type: 'add_noise',
        noise_amount: 0.02,
        alpha: 0.5,
        seed: 9,
      })
    ).toMatchObject({ amount: 2, alpha_noise: 50, seed: 9 });
    expect(
      conv('gimp_add_effect', { image: 1, type: 'surface_blur', edge_preservation: 0.08 })
    ).toMatchObject({
      threshold: 20,
    });
  });

  it('keeps what the verb has no home for as the old call', () => {
    expect(conv('gimp_add_effect', { image: 1, type: 'vignette', gamma: 20 })).toBeUndefined();
    expect(conv('gimp_add_effect', { image: 1, type: 'drop_shadow', offset_x: 5 })).toBeUndefined();
  });

  it('ps_filter settings convert under the new names', () => {
    expect(
      conv('ps_filter', {
        ...ps,
        type: 'lens_blur',
        radius: 5,
        iris_blade_curvature: 20,
        iris_rotation: 10,
        noise_amount: 4,
        noise_distribution: 'uniform',
        noise_monochromatic: true,
        specular_threshold: 200,
      })
    ).toMatchObject({
      iris_curvature: 20,
      iris_rotation_degrees: 10,
      amount: 4,
      distribution: 'uniform',
      monochrome: true,
      specular_threshold: 200,
    });
    expect(
      conv('ps_filter', {
        ...ps,
        type: 'smart_sharpen',
        remove_mode: 'motionBlur',
        motion_angle: 20,
        shadow_tonal_width: 10,
        highlight_radius: 5,
      })
    ).toMatchObject({ angle_degrees: 20, shadow_width: 10, highlight_radius_px: 5 });
    expect(
      conv('ps_filter', { ...ps, type: 'reduce_noise', per_channel: true, sharpen_details: 3 })
    ).toMatchObject({
      per_channel: true,
      sharpen_details: 3,
    });
    expect(conv('ps_filter', { ...ps, type: 'distort', mode: 'zigzag', ridges: 4 })).toMatchObject({
      ridges: 4,
    });
    expect(
      conv('ps_filter', {
        ...ps,
        type: 'distort',
        mode: 'wave',
        scale_horizontal: 30,
        random_seed: 2,
      })
    ).toMatchObject({ horizontal_scale: 30, seed: 2 });
    expect(
      conv('ps_filter', {
        ...ps,
        type: 'render',
        mode: 'fibers',
        variance: 9,
        fiber_strength: 3,
        seed: 1,
      })
    ).toMatchObject({ variance: 9, fiber_strength: 3, seed: 1 });
    expect(
      conv('ps_filter', {
        ...ps,
        type: 'oil_paint',
        light_direction: -30,
        lighting_on: false,
        shine: 2,
        brush_scale: 1,
      })
    ).toMatchObject({ light_direction_degrees: -30, lighting: false, shine: 2, brush_scale: 1 });
  });
});

describe('Smart Filter read-back and re-tune', () => {
  const rt = (cls: string, label: string, change: Args) => {
    const c = PS_FILTER_CODECS[cls];
    const s = RAW[label].settings!;
    return { c, before: c.read(s, size), after: c.read(c.apply(s, change, size), size) };
  };

  it('smart sharpen shadow and highlight tabs', () => {
    const { before, after, c } = rt('smartSharpen', 'smart_sharpen', {
      shadow_fade: 30,
      highlight_radius_px: 60,
    });
    expect(before).toMatchObject({ shadow_fade: 0, shadow_width: 50, highlight_radius_px: 30 });
    expect(after).toMatchObject({ shadow_fade: 30, highlight_radius_px: 60, highlight_width: 50 });
    expect(c.fields).toContain('shadow_fade');
  });

  it('noise reduction, zigzag, wave, fibers and oil paint', () => {
    expect(
      rt('denoise', 'noise_reduction', { sharpen_details: 50, remove_jpeg_artifact: true }).after
    ).toMatchObject({
      sharpen_details: 50,
      remove_jpeg_artifact: true,
      strength: 6,
    });
    expect(rt('zigZag', 'distort_zigzag', { ridges: 9 }).after).toMatchObject({
      ridges: 9,
      amount: 20,
    });
    expect(rt('wave', 'distort_wave', { horizontal_scale: 40, seed: 99 }).after).toMatchObject({
      horizontal_scale: 40,
      vertical_scale: 100,
      seed: 99,
    });
    expect(
      rt('#Fbrs', 'render_fibers', { variance: 30, fiber_strength: 9, seed: 5 }).after
    ).toMatchObject({
      variance: 30,
      fiber_strength: 9,
      seed: 5,
    });
    expect(
      rt('oilPaint', 'oil_paint', {
        brush_scale: 1.5,
        light_direction_degrees: 20,
        lighting: false,
      }).after
    ).toMatchObject({
      brush_scale: 1.5,
      light_direction_degrees: 20,
      lighting: false,
      stylization: 4,
    });
  });
});
