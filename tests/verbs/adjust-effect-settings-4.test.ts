/**
 * shadows_highlights settings in both editors, and the old gimp_add_adjustment and
 * ps_apply_adjustment calls that carry them (plus sharpen, noise_reduction and gaussian_blur).
 */
import { describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { photoshopAdjust } from '@editmamei/verbs/families/adjust/photoshop.ts';
import { gimpAdjust, gimpEffectArgs } from '@editmamei/verbs/families/adjust/gimp.ts';
import { addEffect } from '@editmamei/verbs/families/adjust/spec.ts';
import { checkVerbArgs } from '@editmamei/verbs/check-args.ts';
import { convertCall } from '@editmamei/verbs/convert.ts';
import type { BindContext, Binding, EditorId } from '@editmamei/verbs/types.ts';

type Args = Record<string, unknown>;

function harness(editor: EditorId) {
  const calls: { tool: string; args: Args }[] = [];
  const ctx: BindContext = {
    doc: { editor, id: '1' },
    has: () => true,
    invoke: async (tool, args): Promise<ToolResult> => {
      calls.push({ tool, args });
      return { content: [], structuredContent: {} };
    },
    executeScript: async () => ({}),
  };
  return { calls, ctx };
}
const run = (b: Binding | undefined, args: Args, ctx: BindContext) => b!.run(args, ctx);

const all = {
  type: 'shadows_highlights',
  shadows: 40,
  highlights: 20,
  shadow_width: 60,
  highlight_width: 60,
  radius_px: 80,
  color_correction: 20,
};

describe('shadows_highlights in Photoshop', () => {
  it('sends every setting to ps_apply_adjustment under its old name', async () => {
    const a = {
      type: 'shadows_highlights',
      shadows: 40,
      highlights: 20,
      shadow_width: 60,
      highlight_width: 30,
      shadow_radius_px: 90,
      highlight_radius_px: 10,
      color_correction: -10,
      midtone_contrast: 15,
      black_clip_percent: 0.5,
      white_clip_percent: 1,
    };
    expect(() => checkVerbArgs(addEffect, 'shadows_highlights', a)).not.toThrow();
    const { calls, ctx } = harness('photoshop');
    await run(photoshopAdjust.add_effect!.shadows_highlights, a, ctx);
    expect(calls.find((c) => c.tool === 'ps_apply_adjustment')!.args).toMatchObject({
      shadow_amount: 40,
      highlight_amount: 20,
      shadow_width: 60,
      highlight_width: 30,
      shadow_radius: 90,
      highlight_radius: 10,
      color_correction: -10,
      midtone_contrast: 15,
      black_clip: 0.5,
      white_clip: 1,
    });
  });

  it('refuses the GIMP-only settings, naming them', async () => {
    const { ctx } = harness('photoshop');
    await expect(
      run(
        photoshopAdjust.add_effect!.shadows_highlights,
        { type: 'shadows_highlights', white_point_shift: 2 },
        ctx
      )
    ).rejects.toMatchObject({
      code: 'unsupported_field',
      extra: { fields: ['white_point_shift'] },
    });
  });
});

describe('shadows_highlights in GIMP', () => {
  it('maps the width, radius and color onto GIMP’s own controls', () => {
    const { args } = gimpEffectArgs({
      ...all,
      white_point_shift: 3,
      highlight_color_correction: 0,
    });
    expect(args).toEqual({
      type: 'shadows_highlights',
      shadows: 40,
      highlights: -20,
      radius: 80,
      compress: 40,
      shadows_ccorrect: 100,
      highlights_ccorrect: 50,
      whitepoint: 3,
    });
  });

  it('re-tunes with only the fields given', () => {
    expect(
      gimpEffectArgs({ type: 'shadows_highlights', edit: '2', shadow_width: 70 }).args
    ).toEqual({
      type: 'shadows_highlights',
      compress: 30,
    });
  });

  it('refuses what GIMP has no control for, and two widths or radii that differ', async () => {
    const { ctx } = harness('gimp');
    const fx = gimpAdjust.add_effect!.shadows_highlights;
    for (const [a, fields] of [
      [{ midtone_contrast: 5 }, ['midtone_contrast']],
      [
        { black_clip_percent: 1, white_clip_percent: 1 },
        ['black_clip_percent', 'white_clip_percent'],
      ],
      [{ shadow_width: 20, highlight_width: 70 }, ['shadow_width', 'highlight_width']],
      [
        { shadow_radius_px: 20, highlight_radius_px: 70 },
        ['shadow_radius_px', 'highlight_radius_px'],
      ],
    ] as [Args, string[]][]) {
      await expect(run(fx, { type: 'shadows_highlights', ...a }, ctx)).rejects.toMatchObject({
        code: 'unsupported_field',
        extra: { fields },
      });
    }
  });
});

describe('old calls', () => {
  const conv = (tool: string, a: Args) => {
    const c = convertCall(tool, a);
    return c.exact ? c : undefined;
  };

  it('gimp shadows_highlights becomes add_effect, a new filter starting from 0', () => {
    expect(
      conv('gimp_add_adjustment', {
        image: 1,
        type: 'shadows_highlights',
        highlights: -30,
        radius: 120,
        compress: 40,
        whitepoint: 2,
        shadows_ccorrect: 100,
        highlights_ccorrect: 50,
      })
    ).toMatchObject({
      verb: 'add_effect',
      args: {
        type: 'shadows_highlights',
        shadows: 0,
        highlights: 30,
        radius_px: 120,
        shadow_width: 60,
        highlight_width: 60,
        white_point_shift: 2,
        color_correction: 20,
        highlight_color_correction: 0,
      },
    });
    expect(
      conv('gimp_add_adjustment', {
        image: 1,
        type: 'shadows_highlights',
        filter_id: 3,
        shadows: 20,
      })
    ).toMatchObject({ args: { edit: '3', shadows: 20 } });
  });

  it('keeps the values the verb cannot carry as the old call', () => {
    expect(
      conv('gimp_add_adjustment', { image: 1, type: 'shadows_highlights', shadows: -20 })
    ).toBeUndefined();
    expect(
      conv('gimp_add_adjustment', { image: 1, type: 'shadows_highlights', highlights: 20 })
    ).toBeUndefined();
    expect(
      conv('gimp_add_adjustment', { image: 1, type: 'shadows_highlights', mask: 'sel' })
    ).toBeUndefined();
  });

  it('gimp sharpen, noise_reduction and gaussian_blur become add_effect', () => {
    expect(
      conv('gimp_add_adjustment', {
        image: 1,
        type: 'sharpen',
        amount: 0.5,
        radius: 3,
        threshold: 0.1,
      })
    ).toMatchObject({
      verb: 'add_effect',
      args: { type: 'sharpen', amount: 50, radius_px: 3, threshold: 26 },
    });
    expect(
      conv('gimp_add_adjustment', { image: 1, type: 'noise_reduction', strength: 4 })
    ).toMatchObject({
      args: { type: 'noise_reduction', strength: 5 },
    });
    expect(
      conv('gimp_add_adjustment', { image: 1, type: 'gaussian_blur', radius: 6 })
    ).toMatchObject({
      args: { type: 'gaussian_blur', radius_px: 6 },
    });
    // 20 is beyond what the verb's strength reaches in GIMP.
    expect(
      conv('gimp_add_adjustment', { image: 1, type: 'noise_reduction', strength: 20 })
    ).toBeUndefined();
  });

  it('other gimp_add_adjustment types still convert as before', () => {
    expect(conv('gimp_add_adjustment', { image: 1, type: 'saturation', scale: 1.2 })).toMatchObject(
      {
        verb: 'add_adjustment',
      }
    );
  });

  it("gimp_add_adjustment vibrance: GIMP's saturation multiplier becomes the verb's percent", () => {
    const vibrance = (saturation: number) =>
      conv('gimp_add_adjustment', { image: 1, type: 'vibrance', vibrance: 20, saturation });
    expect(vibrance(1)).toMatchObject({ args: { type: 'vibrance', vibrance: 20, saturation: 0 } });
    expect(vibrance(1.3)).toMatchObject({ args: { saturation: 30 } });
    expect(vibrance(0)).toMatchObject({ args: { saturation: -100 } });
    // Past what the slider holds.
    expect(vibrance(2)).toMatchObject({ args: { saturation: 100 } });
    expect(vibrance(2.1)).toBeUndefined();
    expect(vibrance(-0.1)).toBeUndefined();
  });

  it('ps_apply_adjustment shadows_highlights carries every setting', () => {
    expect(
      conv('ps_apply_adjustment', {
        type: 'shadows_highlights',
        apply_to_active_layer: true,
        shadow_amount: 50,
        shadow_width: 40,
        shadow_radius: 30,
        highlight_width: 70,
        highlight_radius: 80,
        color_correction: 10,
        midtone_contrast: -5,
        black_clip: 0.2,
        white_clip: 0.3,
      })
    ).toMatchObject({
      args: {
        shadows: 50,
        shadow_width: 40,
        highlight_width: 70,
        shadow_radius_px: 30,
        highlight_radius_px: 80,
        color_correction: 10,
        midtone_contrast: -5,
        black_clip_percent: 0.2,
        white_clip_percent: 0.3,
      },
    });
    expect(
      conv('ps_apply_adjustment', {
        type: 'shadows_highlights',
        apply_to_active_layer: true,
        shadow_radius: 40,
        highlight_radius: 40,
      })
    ).toMatchObject({ args: { radius_px: 40 } });
  });
});
