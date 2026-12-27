/**
 * The GIMP vignette's fitted tables, baked color_lookup, and the old grain, group and reorder fields.
 */
import { describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { photoshopAdjust } from '@editmamei/verbs/families/adjust/photoshop.ts';
import { gimpAdjust } from '@editmamei/verbs/families/adjust/gimp.ts';
import {
  VIGNETTE_RADIUS,
  VIGNETTE_SOFTNESS,
  VIGNETTE_STRENGTH,
  featherFor,
  strengthFor,
  vignetteSettings,
  vignetteShape,
} from '@editmamei/verbs/families/adjust/gimp-scales.ts';
import { photoshopCore } from '@editmamei/verbs/families/core/photoshop.ts';
import { photoshopText } from '@editmamei/verbs/families/text/photoshop.ts';
import { addEffect } from '@editmamei/verbs/families/adjust/spec.ts';
import { checkVerbArgs } from '@editmamei/verbs/check-args.ts';
import { convertCall } from '@editmamei/verbs/convert.ts';
import type { BindContext, Binding, EditorId } from '@editmamei/verbs/types.ts';

type Args = Record<string, unknown>;

function harness(editor: EditorId, scripts: unknown[] = [], replies: Record<string, Args> = {}) {
  const calls: { tool: string; args: Args }[] = [];
  const ctx: BindContext = {
    doc: { editor, id: '1' },
    has: () => true,
    invoke: async (tool, args): Promise<ToolResult> => {
      calls.push({ tool, args });
      return { content: [], structuredContent: replies[tool] ?? {} };
    },
    executeScript: async () => (scripts.length ? scripts.shift() : {}),
  };
  return { calls, ctx };
}
const run = (b: Binding | undefined, args: Args, ctx: BindContext) => b!.run(args, ctx);

describe('GIMP vignette tables', () => {
  it('rise in both columns where they are read back, from 0 to 100', () => {
    for (const t of [VIGNETTE_STRENGTH, VIGNETTE_SOFTNESS, VIGNETTE_RADIUS]) {
      for (let i = 1; i < t.length; i++) {
        expect(t[i][0]).toBeGreaterThan(t[i - 1][0]);
        expect(t[i][1]).toBeGreaterThan(t[i - 1][1]);
      }
      expect(t[0][0]).toBe(0);
      expect(t.at(-1)![0]).toBe(100);
    }
  });

  it('puts the amount on the strength and leaves the shape to feather and midpoint', () => {
    expect(strengthFor(0)).toBe(0);
    expect(strengthFor(50)).toBe(0.812);
    expect(vignetteShape()).toEqual({ softness: 0.575, gamma: 1.873, radius: 1.0588 });
    expect(vignetteShape(100, 0).softness).toBe(0.849);
  });

  it('read back amount, feather and midpoint across the range', () => {
    for (const amount of [0, 10, 33, 50, 90, 100]) {
      for (const feather of [0, 20, 50, 85, 100]) {
        for (const midpoint of [0, 40, 50, 75, 100]) {
          const shape = vignetteShape(feather, midpoint);
          const back = vignetteSettings({ strength: strengthFor(amount), ...shape });
          expect(back.amount).toBeCloseTo(amount, 0);
          expect(back.feather).toBeCloseTo(feather, 0);
          expect(back.midpoint).toBeCloseTo(midpoint, 0);
        }
      }
    }
    expect(featherFor(0.575)).toBe(50);
  });
});

describe('baked color_lookup', () => {
  const fx = photoshopAdjust.add_effect!.color_lookup;
  const a = { type: 'color_lookup', lut: 'Moonlight.3DL' };

  it('loads the LUT as an adjustment layer, then merges it down', async () => {
    expect(() => checkVerbArgs(addEffect, 'color_lookup', a)).not.toThrow();
    const { calls, ctx } = harness('photoshop');
    await run(fx, a, ctx);
    expect(calls).toEqual([
      {
        tool: 'ps_add_adjustment_layer',
        args: { type: 'color_lookup', cl_lut_name: 'Moonlight.3DL' },
      },
      { tool: 'ps_merge', args: { mode: 'down' } },
    ]);
  });

  it('on a duplicate when on_copy is set', async () => {
    const { calls, ctx } = harness('photoshop');
    await run(fx, { ...a, on_copy: true }, ctx);
    expect(calls.map((c) => c.tool)).toEqual([
      'ps_duplicate_layer',
      'ps_add_adjustment_layer',
      'ps_merge',
    ]);
  });

  it('refuses a Smart Object before adding an adjustment layer it could not merge into', async () => {
    const { calls, ctx } = harness('photoshop', [{}, { smart: true }]);
    await expect(run(fx, a, ctx)).rejects.toMatchObject({
      message: expect.stringContaining('rasterize the layer first'),
      extra: { fields: ['layer'] },
    });
    expect(calls).toEqual([]);
  });

  it('says plainly that Photoshop names an effect itself', async () => {
    const { ctx } = harness('photoshop');
    await expect(run(fx, { ...a, name: 'mine' }, ctx)).rejects.toMatchObject({
      message: 'Photoshop names an effect itself: leave out name.',
      extra: { fields: ['name'] },
    });
  });

  it('refuses what a baked LUT cannot take, and GIMP has no color_lookup', async () => {
    const { ctx } = harness('photoshop');
    await expect(run(fx, { ...a, smart: true }, ctx)).rejects.toMatchObject({
      extra: { fields: ['smart'] },
    });
    await expect(run(fx, { ...a, opacity: 50 }, ctx)).rejects.toMatchObject({
      extra: { fields: ['opacity'] },
    });
    expect(gimpAdjust.add_effect!.color_lookup).toBeUndefined();
  });

  it('converts from the old call; a copy is the old default', () => {
    expect(
      convertCall('ps_apply_adjustment', { type: 'color_lookup', cl_lut_name: 'Moonlight.3DL' })
    ).toMatchObject({
      verb: 'add_effect',
      args: { type: 'color_lookup', lut: 'Moonlight.3DL', on_copy: true },
    });
    const inPlace = convertCall('ps_apply_adjustment', {
      type: 'color_lookup',
      cl_lut_name: 'a.cube',
      apply_to_active_layer: true,
    });
    expect(inPlace).toMatchObject({ exact: true, args: { lut: 'a.cube' } });
    expect(
      convertCall('ps_apply_adjustment', {
        type: 'color_lookup',
        cl_lut_name: 'a',
        cl_lut_type: 'abstract',
      }).exact
    ).toBe(false);
  });
});

describe('old grain, group and reorder fields', () => {
  it('grain becomes add_effect grain', () => {
    expect(
      convertCall('ps_add_adjustment_layer', {
        type: 'grain',
        grain_amount: 30,
        grain_size: 40,
        grain_roughness: 60,
      })
    ).toMatchObject({
      verb: 'add_effect',
      args: { type: 'grain', amount: 30, grain_size: 40, roughness: 60 },
    });
    expect(convertCall('ps_add_adjustment_layer', { type: 'grain' })).toMatchObject({
      exact: true,
      args: { type: 'grain' },
    });
  });

  it('layer_to_move is the layer reorder moves', () => {
    expect(
      convertCall('ps_move_layer_to_position', { position: 'top', layer_to_move: 'Sky' })
    ).toMatchObject({
      verb: 'layer',
      args: { op: 'reorder', position: 'top', layer: 'Sky' },
    });
  });

  it('shape and copy_selection put the new layer into the named group', async () => {
    const shape = harness('photoshop', [{ found: true }], {
      ps_shape: { layer_name: 'Rectangle 1' },
    });
    await run(
      photoshopText.shape!.rectangle,
      { op: 'rectangle', region: { x: 0, y: 0, width: 10, height: 10 }, group: 'Art' },
      shape.ctx
    );
    expect(shape.calls.at(-1)).toEqual({
      tool: 'ps_group',
      args: { op: 'add_layer', layer_name: 'Rectangle 1', group_name: 'Art' },
    });
    const copy = harness('photoshop', [{ found: true }, { name: 'Layer 2' }]);
    await run(
      photoshopCore.layer!.copy_selection,
      { op: 'copy_selection', group: 'Art' },
      copy.ctx
    );
    expect(copy.calls.at(-1)).toEqual({
      tool: 'ps_group',
      args: { op: 'add_layer', layer_name: 'Layer 2', group_name: 'Art' },
    });
    const named = harness('photoshop', []);
    await run(
      photoshopCore.layer!.copy_selection,
      { op: 'copy_selection', name: 'Bottle' },
      named.ctx
    );
    expect(named.calls.map((c) => c.tool)).toEqual(['ps_copy_to_new_layer', 'ps_set_layer']);
    expect(named.calls.at(-1)?.args).toEqual({ property: 'name', name: 'Bottle' });
  });
});
