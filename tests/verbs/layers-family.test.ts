/**
 * The layers and selection families: what each binding sends its editor, the editor limits it
 * refuses, and old calls converted to the verbs.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { photoshopLayers } from '@editmamei/verbs/families/layers/photoshop.ts';
import { gimpLayers } from '@editmamei/verbs/families/layers/gimp.ts';
import { photoshopSelection } from '@editmamei/verbs/families/selection/photoshop.ts';
import { gimpSelectionFamily } from '@editmamei/verbs/families/selection/gimp.ts';
import { gimpSelection, setGimpSelection } from '@editmamei/verbs/adapters/gimp-state.ts';
import { resetGimpSelections } from '@editmamei/verbs/adapters/gimp.ts';
import { convertCall } from '@editmamei/verbs/convert.ts';
import type { BindContext, EditorId } from '@editmamei/verbs/types.ts';

type Args = Record<string, unknown>;

/** A fake editor: records tool calls and scripts, and answers from `replies`. */
function harness(
  editor: EditorId,
  id = '1',
  replies: {
    tool?: (tool: string, args: Args) => Args | undefined;
    script?: (body: string) => unknown;
  } = {}
) {
  const calls: { tool: string; args: Args }[] = [];
  const scripts: string[] = [];
  const ctx: BindContext = {
    doc: { editor, id },
    invoke: async (tool, args): Promise<ToolResult> => {
      calls.push({ tool, args });
      const structuredContent = replies.tool?.(tool, args);
      return { content: [], ...(structuredContent ? { structuredContent } : {}) };
    },
    has: () => true,
    executeScript: async (body) => {
      scripts.push(body);
      return replies.script?.(body) ?? {};
    },
  };
  return { calls, scripts, ctx };
}

const ps = photoshopLayers;
const gimp = gimpLayers;

afterEach(() => resetGimpSelections());

describe('layer_style in Photoshop', () => {
  it('add reads the layer effects and writes one style back, never clearing the rest', async () => {
    const { scripts, ctx } = harness('photoshop');
    await ps.layer_style!.add!.run({ op: 'add', style: 'drop_shadow', distance_px: 20 }, ctx);
    const s = scripts[0];
    expect(s).toContain("L.getObjectValue(c('Lefx'))");
    expect(s).toContain("fx.putObject(c('DrSh'),c('DrSh'),e)");
    expect(s).toContain("e.putUnitDouble(c('Dstn'),c('#Pxl'),20)");
    // Only this style's own list is replaced; nothing removes the other effects.
    expect(s).toContain("fx.erase(t('dropShadowMulti'))");
    expect(s).not.toContain('disableLayerStyle');
    expect(s).not.toMatch(/fx\.erase\(c\('(?!DrSh)/);
  });

  it('refuses a setting the style lacks, and a set with nothing to change', async () => {
    const { scripts, ctx } = harness('photoshop');
    await expect(
      ps.layer_style!.add!.run({ op: 'add', style: 'color_overlay', size_px: 4 }, ctx)
    ).rejects.toMatchObject({ code: 'bad_input' });
    await expect(
      ps.layer_style!.set!.run({ op: 'set', style: 'stroke' }, ctx)
    ).rejects.toMatchObject({ code: 'bad_input' });
    expect(scripts).toEqual([]);
  });

  it('remove drops one style, and clears the layer style only when nothing is left', async () => {
    const { scripts, ctx } = harness('photoshop');
    await ps.layer_style!.remove!.run({ op: 'remove', style: 'stroke' }, ctx);
    expect(scripts[0]).toContain("fx.erase(c('FrFX'))");
    expect(scripts[0]).toMatch(/if\(left\)\{.*\}else\{.*disableLayerStyle/s);
  });

  it('list reads by name without selecting the layer', async () => {
    const { calls, scripts, ctx } = harness('photoshop', '1', {
      script: () => ({ layer: 'Logo', styles: [{ style: 'stroke' }] }),
    });
    const r = await ps.layer_style!.list!.run({ op: 'list', layer: 'Logo' }, ctx);
    expect(calls).toEqual([]);
    expect(scripts[0]).toContain('lr.putName(c(\'Lyr \'),"Logo")');
    expect(r.structuredContent).toMatchObject({ layer: 'Logo', styles: [{ style: 'stroke' }] });
  });
});

describe('transform_layer in Photoshop', () => {
  it('moves by an offset, or puts the anchor point on a document point', async () => {
    const { calls, ctx } = harness('photoshop', '1', {
      script: (b) =>
        b.includes('boundsNoEffects') ? { x: 100, y: 50, width: 200, height: 80 } : {},
    });
    await ps.transform_layer!.move!.run({ op: 'move', by: [5, -3] }, ctx);
    await ps.transform_layer!.move!.run({ op: 'move', to: [10, 20] }, ctx);
    await ps.transform_layer!.move!.run({ op: 'move', to: [500, 400], anchor: 'center' }, ctx);
    await ps.transform_layer!.move!.run(
      { op: 'move', to: [1000, 800], anchor: 'bottom_right' },
      ctx
    );
    expect(calls.map((c) => c.args)).toEqual([
      { op: 'move', delta_x: 5, delta_y: -3 },
      { op: 'move', absolute_x: 10, absolute_y: 20 },
      { op: 'move', center_on_x: 500, center_on_y: 400 },
      { op: 'move', delta_x: 700, delta_y: 670 },
    ]);
  });

  it('answers a move with the box in the form every other verb gives', async () => {
    const new_bounds = { left: 300, top: 50, right: 1389, bottom: 262 };
    const { ctx } = harness('photoshop', '1', { tool: () => ({ new_bounds }) });
    const r = await ps.transform_layer!.move!.run({ op: 'move', to: [300, 50] }, ctx);
    expect(r.structuredContent).toMatchObject({
      new_bounds,
      bounds: { x: 300, y: 50, width: 1089, height: 212 },
    });
  });

  it('sets a selection aside around the transform and puts it back', async () => {
    const { calls, scripts, ctx } = harness('photoshop', '1', {
      script: (b) => (b.includes('selection.store') ? { kept: true } : {}),
    });
    await ps.transform_layer!.rotate!.run({ op: 'rotate', angle_degrees: 15 }, ctx);
    expect(scripts[0]).toContain('selection.store');
    expect(calls).toEqual([{ tool: 'ps_transform_layer', args: { op: 'rotate', degrees: 15 } }]);
    expect(scripts[1]).toContain('selection.load');
  });

  it('scales from the top-left with the tool, and from other anchors with a script', async () => {
    const { calls, scripts, ctx } = harness('photoshop');
    await ps.transform_layer!.scale!.run({ op: 'scale', percent: 50, anchor: 'top_left' }, ctx);
    await ps.transform_layer!.scale!.run(
      { op: 'scale', width_percent: 120, height_percent: 80 },
      ctx
    );
    expect(calls.map((c) => c.args)).toEqual([
      { op: 'scale', scale_percent: 50, center_anchor: false },
      { op: 'scale', scale_x_percent: 120, scale_y_percent: 80 },
    ]);
    await ps.transform_layer!.scale!.run({ op: 'scale', percent: 50, anchor: 'bottom' }, ctx);
    const t = scripts.find((s) => s.includes("c('Trnf')"))!;
    expect(t).toContain("c('Qcs6')");
    expect(t).toContain("d.putUnitDouble(c('Wdth'),c('#Prc'),50)");
    await expect(ps.transform_layer!.scale!.run({ op: 'scale' }, ctx)).rejects.toMatchObject({
      code: 'bad_input',
    });
  });

  it('distorts by four corners as a projective custom warp', async () => {
    const { scripts, ctx } = harness('photoshop');
    const corners = [
      [0, 0],
      [100, 10],
      [100, 90],
      [0, 100],
    ];
    await ps.transform_layer!.distort!.run({ op: 'distort', corners }, ctx);
    const t = scripts.find((s) => s.includes("c('Trnf')"))!;
    expect(t).toContain("wd('warpCustom')");
    expect(t).toContain('LayerKind.TEXT');
    // The mesh runs row-major from the top-left corner to the bottom-right one.
    const grid = JSON.parse(/var G=(\[\[.*?\]\]);/.exec(t)![1]) as number[][];
    expect(grid).toHaveLength(13 * 13);
    expect(grid[0]).toEqual([0, 0]);
    expect(grid[12]).toEqual([100, 10]);
    expect(grid[13 * 13 - 1]).toEqual([100, 90]);
    expect(grid[13 * 12]).toEqual([0, 100]);
  });

  it('free-transforms scale, angle and move in one Trnf', async () => {
    const { scripts, ctx } = harness('photoshop');
    await ps.transform_layer!.free!.run(
      { op: 'free', width_percent: 80, height_percent: 60, angle_degrees: -12, by: [40, -5] },
      ctx
    );
    const t = scripts.filter((s) => s.includes("c('Trnf')"));
    expect(t).toHaveLength(1);
    expect(t[0]).toContain("c('Wdth'),c('#Prc'),80");
    expect(t[0]).toContain("c('Hght'),c('#Prc'),60");
    expect(t[0]).toContain("c('Angl'),c('#Ang'),-12");
    expect(t[0]).toContain(
      "o.putUnitDouble(c('Hrzn'),c('#Pxl'),40);o.putUnitDouble(c('Vrtc'),c('#Pxl'),-5);"
    );
  });

  it('refuses a free transform with nothing to do', async () => {
    const { ctx } = harness('photoshop');
    await expect(ps.transform_layer!.free!.run({ op: 'free' }, ctx)).rejects.toMatchObject({
      code: 'bad_input',
    });
  });
});

describe('place_image', () => {
  it('Photoshop: places and scales, names it, then moves the top-left onto at', async () => {
    const { calls, ctx } = harness('photoshop', '1', {
      tool: (t) => (t === 'ps_place_image' ? { layerName: 'logo' } : undefined),
    });
    const r = await ps.place_image!.file!.run(
      { file_path: 'C:/a.png', at: [40, 40], scale_percent: 50, name: 'Logo' },
      ctx
    );
    expect(calls).toEqual([
      {
        tool: 'ps_place_image',
        args: { file_path: 'C:/a.png', x: 0, y: 0, width_percent: 50, height_percent: 50 },
      },
      { tool: 'ps_set_layer', args: { property: 'name', name: 'Logo' } },
      { tool: 'ps_transform_layer', args: { op: 'move', absolute_x: 40, absolute_y: 40 } },
    ]);
    expect(r.structuredContent).toEqual({ layer: 'Logo', at: [40, 40] });
  });

  it('Photoshop: width_px scales by the placed width', async () => {
    const { calls, ctx } = harness('photoshop', '1', {
      tool: (t) => (t === 'ps_place_image' ? { layerBounds: { width: 400 } } : undefined),
    });
    await ps.place_image!.file!.run({ file_path: 'C:/a.png', width_px: 100 }, ctx);
    expect(calls[1]).toEqual({
      tool: 'ps_transform_layer',
      args: { op: 'scale', scale_percent: 25 },
    });
  });

  it('GIMP: at is the top-left too; a scale puts the corner back on it', async () => {
    const { calls, ctx } = harness('gimp', '3', {
      tool: (t) => (t === 'gimp_place_image' ? { layer_id: 9, name: 'Logo' } : undefined),
    });
    const r = await gimp.place_image!.file!.run(
      { file_path: 'C:/a.png', at: [40.4, 40], scale_percent: 50 },
      ctx
    );
    expect(calls.map((c) => c.args)).toEqual([
      { image: 3, file_path: 'C:/a.png', x: 40, y: 40 },
      { image: 3, layer_id: 9, op: 'scale', scale_percent: 50 },
      { image: 3, layer_id: 9, op: 'move', absolute: { x: 40, y: 40 } },
    ]);
    expect(r.structuredContent).toMatchObject({ layer: 'Logo' });
  });
});

describe('transform_layer in GIMP', () => {
  const bounds = { bounds: { x: 100, y: 50, width: 200, height: 80 } };

  it('reads the layer box with a zero move to place an anchor', async () => {
    const { calls, ctx } = harness('gimp', '2', { tool: () => bounds });
    await gimp.transform_layer!.move!.run(
      { op: 'move', to: [1000, 800], anchor: 'bottom_right', layer: 'L' },
      ctx
    );
    expect(calls.map((c) => c.args)).toEqual([
      { image: 2, layer: 'L', op: 'move', delta: { x: 0, y: 0 } },
      { image: 2, layer: 'L', op: 'move', absolute: { x: 800, y: 720 } },
    ]);
  });

  it('fits into a region by scaling and centering', async () => {
    const { calls, ctx } = harness('gimp', '2', { tool: () => bounds });
    await gimp.transform_layer!.fit!.run(
      { op: 'fit', region: { x: 0, y: 0, width: 100, height: 100 } },
      ctx
    );
    expect(calls.slice(1).map((c) => c.args)).toEqual([
      { image: 2, op: 'scale', scale_percent: 50 },
      { image: 2, op: 'move', center_on: { x: 50, y: 50 } },
    ]);
  });

  it('refuses an anchor for rotate, flip and skew, and has no distort', async () => {
    const { calls, ctx } = harness('gimp', '2');
    for (const [op, a] of [
      ['rotate', { angle_degrees: 10 }],
      ['flip', { direction: 'horizontal' }],
      ['skew', { horizontal_degrees: 5 }],
    ] as const) {
      await expect(
        gimp.transform_layer![op]!.run({ op, ...a, anchor: 'top_left' }, ctx)
      ).rejects.toMatchObject({ code: 'unsupported_field' });
    }
    expect(calls).toEqual([]);
    expect(gimp.transform_layer!.distort).toBeUndefined();
  });

  it('free-transforms around the center in one call, and refuses another anchor', async () => {
    const { calls, ctx } = harness('gimp', '2');
    await gimp.transform_layer!.free!.run(
      { op: 'free', percent: 50, angle_degrees: 30, by: [10, 20] },
      ctx
    );
    expect(calls.map((c) => c.args)).toEqual([
      {
        image: 2,
        op: 'free',
        scale_x_percent: 50,
        scale_y_percent: 50,
        degrees: 30,
        offset_x: 10,
        offset_y: 20,
      },
    ]);
    await expect(
      gimp.transform_layer!.free!.run({ op: 'free', percent: 50, anchor: 'top_left' }, ctx)
    ).rejects.toMatchObject({ code: 'unsupported_field' });
  });
});

describe('apply_image and smart_object in Photoshop', () => {
  it('maps the blend and a saved selection source', async () => {
    const { calls, ctx } = harness('photoshop', '1', {
      tool: () => ({ target_layer_name: 'Base' }),
    });
    const r = await ps.apply_image!.apply!.run(
      {
        op: 'apply',
        channel: 'saved',
        selection_name: 'Mask',
        blend_mode: 'linear_dodge',
        opacity: 49.6,
      },
      ctx
    );
    expect(calls[0]).toEqual({
      tool: 'ps_apply_image',
      args: { source_channel: 'alpha', source_alpha_name: 'Mask', blend: 'add', opacity: 50 },
    });
    expect(r.structuredContent).toMatchObject({ layer: 'Base' });
  });

  it('calculations renames the new channel when given a name', async () => {
    const { scripts, ctx } = harness('photoshop', '1', {
      tool: () => ({ new_channel_name: 'Alpha 1' }),
    });
    const r = await ps.apply_image!.calculations!.run(
      {
        op: 'calculations',
        channel: 'red',
        channel2: 'blue',
        blend_mode: 'difference',
        name: 'Edges',
      },
      ctx
    );
    expect(scripts[0]).toContain('getByName("Alpha 1").name="Edges"');
    expect(r.structuredContent).toMatchObject({ saved_selection: 'Edges' });
    await expect(
      ps.apply_image!.calculations!.run(
        { op: 'calculations', channel: 'rgb', blend_mode: 'add' },
        ctx
      )
    ).rejects.toMatchObject({ code: 'bad_input' });
  });

  it('smart_object copy is a new smart object via copy', async () => {
    const { calls, ctx } = harness('photoshop');
    await ps.smart_object!.copy!.run({ op: 'copy' }, ctx);
    expect(calls).toEqual([{ tool: 'ps_convert_to_smart_object', args: { mode: 'new_via_copy' } }]);
  });
});

describe('modify_selection and saved_selection', () => {
  it('Photoshop maps px per op and refuses less than 1 px where it rounds', async () => {
    const { calls, ctx } = harness('photoshop');
    const m = photoshopSelection.modify_selection!;
    await m.feather!.run({ op: 'feather', px: 6.5 }, ctx);
    await m.expand!.run({ op: 'expand', px: 2.4 }, ctx);
    await m.transform!.run({ op: 'transform', width_percent: 110, by: [5, 0] }, ctx);
    expect(calls.map((c) => c.args)).toEqual([
      { op: 'feather', radius_px: 6.5 },
      { op: 'expand', amount: 2 },
      { op: 'transform', scale_x_percent: 110, offset_x: 5, offset_y: 0 },
    ]);
    await expect(m.contract!.run({ op: 'contract', px: 0.5 }, ctx)).rejects.toMatchObject({
      code: 'bad_input',
    });
  });

  it('GIMP writes a fresh channel each time and makes it current', async () => {
    const { calls, ctx } = harness('gimp', '7');
    const m = gimpSelectionFamily.modify_selection!;
    await expect(m.expand!.run({ op: 'expand', px: 4 }, ctx)).rejects.toMatchObject({
      code: 'bad_input',
    });
    setGimpSelection('7', 'editmamei-selection-seed');
    await m.expand!.run({ op: 'expand', px: 4 }, ctx);
    const first = gimpSelection('7')!;
    expect(first).not.toBe('editmamei-selection-seed');
    expect(calls[0]).toEqual({
      tool: 'gimp_modify_selection',
      args: { image: 7, channel: 'editmamei-selection-seed', op: 'expand', px: 4, output: first },
    });
    expect(calls[1]).toEqual({
      tool: 'gimp_modify_selection',
      args: { image: 7, channel: 'editmamei-selection-seed', op: 'delete' },
    });
    await m.harden!.run({ op: 'harden' }, ctx);
    expect(calls[2].args).toEqual({
      image: 7,
      channel: first,
      op: 'harden',
      output: gimpSelection('7'),
    });
  });

  it('GIMP redraws the edge along hair from edge_radius_px, and refuses the settings it lacks', async () => {
    const { calls, ctx } = harness('gimp', '7');
    const edge = gimpSelectionFamily.modify_selection!.refine_edge!;
    setGimpSelection('7', 'editmamei-selection-seed');
    for (const [more, fields] of [
      [{ edge_radius_px: 12, contrast: 20, decontaminate: true }, ['contrast', 'decontaminate']],
      [{}, ['edge_radius_px']],
      [{ edge_radius_px: 0 }, ['edge_radius_px']],
    ] as const) {
      await expect(
        (async () => edge.run({ op: 'refine_edge', ...more }, ctx))()
      ).rejects.toMatchObject({ extra: { fields } });
    }
    expect(calls).toEqual([]);

    await edge.run({ op: 'refine_edge', edge_radius_px: 12, smoothness: 0 }, ctx);
    expect(calls[0]).toEqual({
      tool: 'gimp_modify_selection',
      args: {
        image: 7,
        channel: 'editmamei-selection-seed',
        op: 'refine_edge',
        px: 12,
        output: gimpSelection('7'),
      },
    });
    const now = gimpSelection('7');
    await edge.run({ op: 'refine_edge', edge_radius_px: 5, save_as: 'Hair' }, ctx);
    expect(calls.at(-1)!.args).toMatchObject({ channel: now, output: 'Hair' });
    expect(gimpSelection('7')).toBe(now);
  });

  it('GIMP keeps the selection when there is no edge to redraw', async () => {
    const { ctx } = harness('gimp', '7');
    const invoke = ctx.invoke;
    ctx.invoke = async (tool, args) =>
      args.op === 'refine_edge' ? { content: [], isError: true } : invoke(tool, args);
    setGimpSelection('7', 'editmamei-selection-seed');
    const edge = gimpSelectionFamily.modify_selection!.refine_edge!;
    expect((await edge.run({ op: 'refine_edge', edge_radius_px: 12 }, ctx)).isError).toBe(true);
    expect(gimpSelection('7')).toBe('editmamei-selection-seed');
  });

  it('GIMP saves, loads with combine, and lists only the person’s saved selections', async () => {
    const { calls, ctx } = harness('gimp', '7', {
      tool: (t) =>
        t === 'gimp_inspect'
          ? { channels: [{ name: 'Subject' }, { name: 'editmamei-selection-t-9' }] }
          : undefined,
    });
    const s = gimpSelectionFamily.saved_selection!;
    setGimpSelection('7', 'editmamei-selection-seed');
    await s.save!.run({ op: 'save', name: 'Subject' }, ctx);
    expect(calls[0].args).toEqual({
      image: 7,
      mode: 'channel',
      source: 'editmamei-selection-seed',
      name: 'Subject',
    });
    await s.load!.run({ op: 'load', name: 'Subject', combine: 'add' }, ctx);
    const fresh = gimpSelection('7');
    expect(calls.slice(1, 3).map((c) => c.args)).toEqual([
      { image: 7, mode: 'channel', source: 'editmamei-selection-seed', name: fresh },
      { image: 7, mode: 'channel', source: 'Subject', name: fresh, combine: 'add' },
    ]);
    const r = await s.list!.run({ op: 'list' }, ctx);
    expect(r.structuredContent).toEqual({ saved_selections: [{ name: 'Subject' }] });
    await expect(
      s.delete!.run({ op: 'delete', name: 'editmamei-selection-seed' }, ctx)
    ).rejects.toMatchObject({ code: 'bad_input' });
  });

  it('Photoshop loads with combine as the old operation', async () => {
    const { calls, ctx } = harness('photoshop');
    await photoshopSelection.saved_selection!.load!.run(
      { op: 'load', name: 'Subject', combine: 'subtract' },
      ctx
    );
    expect(calls[0].args).toEqual({ op: 'load', channel_name: 'Subject', operation: 'subtract' });
  });
});

describe('old calls', () => {
  it('convert to the verbs', () => {
    expect(
      convertCall('ps_transform_layer', { op: 'move', center_on_x: 5, center_on_y: 6 })
    ).toEqual({
      verb: 'transform_layer',
      args: { op: 'move', to: [5, 6], anchor: 'center' },
      exact: true,
    });
    expect(convertCall('gimp_place_image', { image: 2, file_path: 'C:/a.png', x: 4 })).toEqual({
      verb: 'place_image',
      args: { document: 'gimp:2', op: 'file', file_path: 'C:/a.png', at: [4, 0] },
      exact: true,
    });
    expect(convertCall('ps_selection_channel', { op: 'save', channel_name: 'S' })).toEqual({
      verb: 'saved_selection',
      args: { op: 'save', name: 'S' },
      exact: true,
    });
    expect(convertCall('ps_calculations', { blend: 'add' })).toMatchObject({
      verb: 'apply_image',
      args: { op: 'calculations', blend_mode: 'linear_dodge', channel: 'red', channel2: 'red' },
    });
  });

  it('are kept where the verb would act differently', () => {
    // ps_place_image's x and y were an offset of the image center from the canvas center.
    expect(convertCall('ps_place_image', { file_path: 'C:/a.png', x: 10 }).exact).toBe(false);
    expect(convertCall('ps_transform_layer', { op: 'free', scale_percent: 50 }).exact).toBe(false);
    // GIMP named the channel it changed; the verb changes the current selection.
    expect(
      convertCall('gimp_modify_selection', { image: 2, channel: 'c', op: 'expand', px: 4 }).exact
    ).toBe(false);
    expect(convertCall('ps_selection_channel', { op: 'save', channel_name: 'S', x: 1 }).exact).toBe(
      false
    );
    expect(convertCall('ps_add_layer_style', { style: 'stroke', distance: 4 }).exact).toBe(false);
  });
});
