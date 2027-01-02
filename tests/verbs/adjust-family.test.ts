/**
 * The adjust family's bindings: what each verb call sends to the old tools in each editor, and
 * what it refuses rather than drops.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { EFFECTS_MASKED, photoshopAdjust } from '@editmamei/verbs/families/adjust/photoshop.ts';
import {
  clockwise,
  gimpAdjust,
  linearEnds,
  vignetteRadius,
} from '@editmamei/verbs/families/adjust/gimp.ts';
import { vignetteAmount } from '@editmamei/verbs/families/adjust/conversions.ts';
import { resetGimpSelections, setGimpSelection } from '@editmamei/verbs/adapters/gimp-state.ts';
import { convertCall } from '@editmamei/verbs/convert.ts';
import { TARGET_PIXELS_BODY, effectTargetScript } from '@editmamei/verbs/adapters/photoshop-lib.ts';
import type { BindContext, Binding, EditorId } from '@editmamei/verbs/types.ts';

type Args = Record<string, unknown>;

function harness(editor: EditorId, replies: Record<string, Args> = {}, scripts: unknown[] = []) {
  const calls: { tool: string; args: Args }[] = [];
  const ctx: BindContext = {
    doc: { editor, id: '1' },
    has: () => true,
    invoke: async (tool, args): Promise<ToolResult> => {
      calls.push({ tool, args });
      const key = `${tool} ${String(args.op ?? args.mode ?? '')}`.trim();
      return { content: [], structuredContent: replies[key] ?? replies[tool] ?? {} };
    },
    executeScript: async (body) => {
      calls.push({ tool: 'script', args: { body } });
      return scripts.length ? scripts.shift() : {};
    },
  };
  return { calls, ctx };
}

const run = (b: Binding | undefined, args: Args, ctx: BindContext) => b!.run(args, ctx);
const tools = (calls: { tool: string }[]) => calls.map((c) => c.tool);

afterEach(() => resetGimpSelections());

describe('add_effect in Photoshop', () => {
  const fx = photoshopAdjust.add_effect!;

  it('targets the layer’s pixels first, so a selected layer mask never takes the filter', async () => {
    const { calls, ctx } = harness('photoshop', {}, [{}, { smart: true }]);
    await run(fx.gaussian_blur, { type: 'gaussian_blur', radius_px: 4, layer: 'Blur' }, ctx);
    expect(tools(calls)).toEqual(['ps_select_layer', 'script', 'script', 'script', 'ps_filter']);
    expect(calls[1].args).toEqual({ body: effectTargetScript(true) });
    expect(effectTargetScript(true)).toContain(TARGET_PIXELS_BODY);
    expect(TARGET_PIXELS_BODY).toContain("'DocumentMode.RGB':'RGB '");
  });

  it('applies a Smart Filter by default, making the layer a Smart Object first', async () => {
    const { calls, ctx } = harness('photoshop', {}, [{}, { smart: false }]);
    const r = await run(fx.gaussian_blur, { type: 'gaussian_blur', radius_px: 4 }, ctx);
    expect(tools(calls)).toEqual(['script', 'script', 'ps_convert_to_smart_object', 'ps_filter']);
    expect(calls[3].args).toEqual({
      op: 'apply',
      type: 'gaussian_blur',
      radius: 4,
      apply_to_active_layer: true,
      as_smart_filter: true,
    });
    expect(r.structuredContent).toMatchObject({ smart: true, converted_to_smart_object: true });
  });

  it('bakes into the layer itself with smart false, and refuses opacity there', async () => {
    const { calls, ctx } = harness('photoshop');
    await run(fx.median, { type: 'median', radius_px: 2, smart: false, layer: 'Photo' }, ctx);
    expect(calls).toEqual([
      { tool: 'ps_select_layer', args: { name: 'Photo' } },
      { tool: 'script', args: { body: effectTargetScript(true) } },
      {
        tool: 'ps_filter',
        args: {
          op: 'apply',
          type: 'denoise',
          mode: 'median',
          radius: 2,
          apply_to_active_layer: true,
          as_smart_filter: false,
        },
      },
    ]);
    await expect(
      run(fx.median, { type: 'median', radius_px: 2, smart: false, opacity: 50 }, ctx)
    ).rejects.toMatchObject({ code: 'unsupported_field' });
  });

  it('sets a Smart Filter opacity on the newest filter', async () => {
    const { calls, ctx } = harness('photoshop', { 'ps_filter list': { count: 3 } }, [
      {},
      { smart: true },
    ]);
    await run(fx.high_pass, { type: 'high_pass', radius_px: 3, opacity: 40 }, ctx);
    expect(calls.at(-1)).toEqual({
      tool: 'ps_filter',
      args: { op: 'set_blend', index: 3, opacity: 40 },
    });
  });

  it('maps each style onto the old mode, and refuses a style or field the type lacks', async () => {
    const { calls, ctx } = harness('photoshop', {}, [{}, { smart: true }, {}, { smart: true }]);
    await run(fx.pixelate, { type: 'pixelate', style: 'color_halftone', cell_size_px: 8 }, ctx);
    await run(fx.offset, { type: 'offset', shift_px: [200, -10] }, ctx);
    const sent = calls.filter((c) => c.tool === 'ps_filter').map((c) => c.args);
    expect(sent[0]).toMatchObject({ type: 'pixelate', mode: 'color_halftone', max_radius: 8 });
    expect(sent[1]).toMatchObject({
      type: 'other',
      mode: 'offset',
      horizontal: 200,
      vertical: -10,
    });
    await expect(run(fx.distort, { type: 'distort', style: 'mosaic' }, ctx)).rejects.toMatchObject({
      code: 'bad_input',
    });
    await expect(
      run(fx.distort, { type: 'distort', style: 'polar', angle_degrees: 30 }, ctx)
    ).rejects.toMatchObject({ code: 'bad_input' });
  });

  it('puts the radial blur center in document fractions', async () => {
    const { calls, ctx } = harness('photoshop', {}, [
      {},
      { width: 2000, height: 1000 },
      { smart: true },
    ]);
    await run(fx.radial_blur, { type: 'radial_blur', style: 'zoom', center: [500, 500] }, ctx);
    expect(calls.at(-1)!.args).toMatchObject({ method: 'zoom', center_x: 0.25, center_y: 0.5 });
  });

  it('adds grain as an adjustment layer and vignette as a Camera Raw filter', async () => {
    const { calls, ctx } = harness('photoshop');
    await run(fx.grain, { type: 'grain', amount: 20, grain_size: 30 }, ctx);
    await run(fx.vignette, { type: 'vignette', amount: 30 }, ctx);
    expect(calls).toEqual([
      {
        tool: 'ps_add_adjustment_layer',
        args: { type: 'grain', grain_amount: 20, grain_size: 30 },
      },
      { tool: 'script', args: { body: effectTargetScript(false) } },
      { tool: 'script', args: { body: expect.stringContaining('filterFX') } },
      {
        tool: 'ps_apply_camera_raw',
        args: { mode: 'apply', post_crop_vignette: { amount: -30 } },
      },
    ]);
    await expect(run(fx.grain, { type: 'grain', smart: false }, ctx)).rejects.toMatchObject({
      code: 'unsupported_field',
    });
  });

  describe('on a layer whose live effects share one mask', () => {
    const smart = { smart: true };
    const there = { name: 'Photo', effects: 1, selected: false };
    const part = (p: boolean) => ({ result: { part: p }, before: null, after: null });
    const blur = { type: 'gaussian_blur', radius_px: 4 };

    it('refuses one meant for the selection, as it would land where the first did', async () => {
      const { calls, ctx } = harness('photoshop', {}, [{}, smart, { ...there, selected: true }]);
      await expect(run(fx.gaussian_blur, blur, ctx)).rejects.toMatchObject({
        code: 'bad_input',
        message: expect.stringMatching(/"Photo" has live effects, .*or pass on_copy=true/),
      });
      expect(tools(calls)).not.toContain('ps_filter');
    });

    it('refuses one for the whole layer when the first is kept to a part', async () => {
      const { calls, ctx } = harness('photoshop', {}, [{}, smart, there, part(true)]);
      await expect(run(fx.gaussian_blur, blur, ctx)).rejects.toThrow(/kept to an earlier/);
      expect(tools(calls)).not.toContain('ps_filter');
    });

    it('adds one for the whole layer when the first covers it all', async () => {
      const { calls, ctx } = harness('photoshop', {}, [{}, smart, there, part(false)]);
      await run(fx.gaussian_blur, blur, ctx);
      expect(tools(calls).at(-1)).toBe('ps_filter');
    });

    it('doesn’t look when the effects have no mask, and never guesses when it can’t', async () => {
      const none = harness('photoshop', {}, [{}, smart, { ...there, mask: false }]);
      await run(fx.gaussian_blur, blur, none.ctx);
      expect(tools(none.calls)).toEqual(['script', 'script', 'script', 'ps_filter']);
      const unread = { result: { part: false, unread: true }, before: null, after: null };
      const { calls, ctx } = harness('photoshop', {}, [{}, smart, there, unread]);
      await expect(run(fx.gaussian_blur, blur, ctx)).rejects.toThrow(/could not be read/);
      expect(tools(calls)).not.toContain('ps_filter');
    });

    it('adds the first one to the selection, and a baked one or a copy anywhere', async () => {
      const first = harness('photoshop', {}, [{}, smart, { effects: 0, selected: true }]);
      await run(fx.gaussian_blur, blur, first.ctx);
      expect(tools(first.calls).at(-1)).toBe('ps_filter');
      for (const more of [{ on_copy: true }, { smart: false }]) {
        const { calls, ctx } = harness('photoshop');
        await run(fx.gaussian_blur, { ...blur, ...more }, ctx);
        expect(tools(calls)).toEqual(['script', 'ps_filter']);
      }
    });

    it('refuses the vignette and develop there too', async () => {
      const v = harness('photoshop', {}, [{}, { ...there, selected: true }]);
      await expect(run(fx.vignette, { type: 'vignette' }, v.ctx)).rejects.toThrow(
        /the vignette.*clear the selection first/
      );
      const d = harness('photoshop', { 'ps_filter list': { filters: [] } }, [
        {},
        there,
        part(true),
      ]);
      const layer = photoshopAdjust.develop!.adjust_layer;
      await expect(run(layer, { op: 'adjust_layer', exposure: 1 }, d.ctx)).rejects.toThrow(
        /so develop would be kept/
      );
      expect(tools([...v.calls, ...d.calls])).not.toContain('ps_apply_camera_raw');
    });

    /** Look at a mask that covers `covers` of the layer, with the step back working or not. */
    const look = (covers: 'all' | 'part', canStepBack: boolean) => {
      let selected = false;
      const steps: string[] = [];
      const doc = {
        get activeHistoryState() {
          return 'before';
        },
        set activeHistoryState(to: string) {
          if (!canStepBack) throw new Error('The object is no longer there');
          steps.push(to);
          selected = false;
        },
        selection: {
          deselect: () => {
            steps.push('deselect');
            selected = false;
          },
        },
      };
      class Descriptor {
        putReference() {}
        putProperty() {}
        putEnumerated() {}
      }
      const given: Record<string, unknown> = {
        app: { activeDocument: doc },
        ActionDescriptor: Descriptor,
        ActionReference: Descriptor,
        DialogModes: {},
        charIDToTypeID: (s: string) => s,
        stringIDToTypeID: (s: string) => s,
        executeActionGet: () => ({ hasKey: () => selected }),
        executeAction: (event: string) => {
          selected = event === 'set' || covers === 'part';
        },
      };
      const read = new Function(...Object.keys(given), EFFECTS_MASKED)(...Object.values(given));
      return { read, selected, steps };
    };

    it('steps back over the states the look at the mask took', () => {
      for (const covers of ['all', 'part'] as const) {
        expect(look(covers, true)).toEqual({
          read: { part: covers === 'part', unread: false },
          selected: false,
          steps: ['before'],
        });
      }
    });

    it('clears the selection when Photoshop kept too few states to step back', () => {
      expect(look('part', false)).toEqual({
        read: { part: true, unread: false },
        selected: false,
        steps: ['deselect'],
      });
      expect(look('all', false)).toEqual({
        read: { part: false, unread: false },
        selected: false,
        steps: [],
      });
    });
  });

  it('names the grain layer it made', async () => {
    const { ctx } = harness('photoshop', { ps_add_adjustment_layer: { layerName: 'Grain 1' } });
    const r = await run(fx.grain, { type: 'grain', amount: 20 }, ctx);
    expect(r.structuredContent).toMatchObject({ layer: 'Grain 1', smart: true });
  });

  it('bakes lens_blur, which Photoshop won’t run as a Smart Filter, and refuses smart true', async () => {
    const { calls, ctx } = harness('photoshop');
    const r = await run(fx.lens_blur, { type: 'lens_blur', radius_px: 12 }, ctx);
    expect(calls).toEqual([
      { tool: 'script', args: { body: effectTargetScript(false) } },
      {
        tool: 'ps_filter',
        args: {
          op: 'apply',
          type: 'lens_blur',
          radius: 12,
          apply_to_active_layer: true,
          as_smart_filter: false,
        },
      },
    ]);
    expect(r.structuredContent).toMatchObject({ smart: false });
    await expect(
      run(fx.lens_blur, { type: 'lens_blur', radius_px: 12, smart: true }, ctx)
    ).rejects.toMatchObject({ code: 'unsupported_field' });
    await expect(
      run(fx.lens_blur, { type: 'lens_blur', radius_px: 12, opacity: 50 }, ctx)
    ).rejects.toMatchObject({ code: 'unsupported_field' });
    await expect(
      run(fx.lens_blur, { type: 'lens_blur', edit: '1', radius_px: 4 }, ctx)
    ).rejects.toMatchObject({ code: 'unsupported_op' });
  });

  it('bakes shadows_highlights into the layer and refuses smart true', async () => {
    const { calls, ctx } = harness('photoshop');
    await run(
      fx.shadows_highlights,
      { type: 'shadows_highlights', shadows: 35, radius_px: 30 },
      ctx
    );
    expect(tools(calls)).toEqual(['script', 'ps_apply_adjustment']);
    expect(calls[1]).toEqual({
      tool: 'ps_apply_adjustment',
      args: {
        type: 'shadows_highlights',
        apply_to_active_layer: true,
        shadow_amount: 35,
        shadow_radius: 30,
        highlight_radius: 30,
      },
    });
    await expect(run(fx.equalize, { type: 'equalize', smart: true }, ctx)).rejects.toMatchObject({
      code: 'unsupported_field',
    });
  });
});

describe('manage_filters in Photoshop', () => {
  it('lists filters by their place in the stack, in one read-only script', async () => {
    const { calls, ctx } = harness('photoshop', {}, [
      {
        kind: 'layer',
        name: 'Sky',
        id: 12,
        lk: 5,
        visible: true,
        opacity: { t: 'i', v: 255 },
        mode: 'normal',
        width: 800,
        height: 600,
        filters: [{ entry: { name: { t: 's', v: 'Gaussian Blur' } }, fid: 'GsnB' }],
      },
    ]);
    const r = await run(photoshopAdjust.manage_filters!.list, { op: 'list', layer: 'Sky' }, ctx);
    expect(tools(calls)).toEqual(['script']);
    expect(r.structuredContent).toMatchObject({
      filters: [{ filter_id: 1, name: 'Gaussian Blur' }],
    });
  });

  it('sets a filter blend in Photoshop names', async () => {
    const { calls, ctx } = harness('photoshop');
    await run(
      photoshopAdjust.manage_filters!.set_blend,
      { op: 'set_blend', filter_id: 2, blend_mode: 'soft_light' },
      ctx
    );
    expect(calls).toEqual([
      { tool: 'ps_filter', args: { op: 'set_blend', index: 2, blend_mode: 'SOFTLIGHT' } },
    ]);
  });
});

describe('fill in Photoshop', () => {
  const fill = photoshopAdjust.fill!;

  it('recolors a solid color fill or shape layer in place with op=color', async () => {
    const { calls, ctx } = harness('photoshop', {}, [{ recolored: true, layer: 'Accent bar' }]);
    const r = await run(fill.color, { op: 'color', color: '#FF6F61' }, ctx);
    expect(tools(calls)).toEqual(['script']);
    expect(String(calls[0].args.body)).toContain("d.putObject(c('T   '),t('solidColorLayer'),s)");
    expect(String(calls[0].args.body)).toContain("rgb.putDouble(c('Rd  '),255)");
    expect(r.structuredContent).toEqual({ layer: 'Accent bar', color: '#FF6F61', recolored: true });
  });

  it('refuses op=color on a gradient fill layer rather than painting it', async () => {
    const { calls, ctx } = harness('photoshop', {}, [{ fill: 'gradientLayer' }]);
    await expect(run(fill.color, { op: 'color', color: '#ffffff' }, ctx)).rejects.toThrow(
      /gradient fill: color recolors a solid color fill or shape layer/
    );
    expect(tools(calls)).toEqual(['script']);
  });

  it('paints pixels with op=color, and adds fill layers named and blended', async () => {
    const { calls, ctx } = harness('photoshop', {
      ps_add_fill_layer: { layer_name: 'Color Fill 1' },
    });
    await run(fill.color, { op: 'color', color: '#ff8000' }, ctx);
    const r = await run(
      fill.color_layer,
      { op: 'color_layer', color: '#1d2a44', blend_mode: 'soft_light', opacity: 40, name: 'Tint' },
      ctx
    );
    expect(calls.filter((c) => c.tool !== 'script')).toEqual([
      { tool: 'ps_fill_layer', args: { red: 255, green: 128, blue: 0 } },
      {
        tool: 'ps_add_fill_layer',
        args: { fill_type: 'solid_color', red: 29, green: 42, blue: 68 },
      },
      { tool: 'ps_set_layer', args: { property: 'opacity', opacity: 40 } },
      { tool: 'ps_set_layer', args: { property: 'blend_mode', blend_mode: 'SOFTLIGHT' } },
      { tool: 'ps_set_layer', args: { property: 'name', name: 'Tint' } },
    ]);
    expect(r.structuredContent).toMatchObject({ layer: 'Tint' });
  });

  it('sends gradient stops with their opacity, and refuses falling stops', async () => {
    const { calls, ctx } = harness('photoshop');
    await run(
      fill.gradient_layer,
      {
        op: 'gradient_layer',
        stops: [
          { color: '#000000', at: 0 },
          { color: '#ffffff', at: 100, opacity: 0 },
        ],
        angle_degrees: -90,
      },
      ctx
    );
    expect(calls[0].args).toEqual({
      fill_type: 'gradient',
      gradient_type: 'linear',
      angle: -90,
      stops: [
        { red: 0, green: 0, blue: 0, location: 0 },
        { red: 255, green: 255, blue: 255, location: 100 },
      ],
      opacity_stops: [
        { opacity: 100, location: 0 },
        { opacity: 0, location: 100 },
      ],
    });
    await expect(
      run(
        fill.gradient_layer,
        {
          op: 'gradient_layer',
          stops: [
            { color: '#000000', at: 60 },
            { color: '#ffffff', at: 10 },
          ],
        },
        ctx
      )
    ).rejects.toMatchObject({ code: 'bad_input' });
  });
});

describe('develop in Photoshop', () => {
  const dev = photoshopAdjust.develop!;

  it('groups a raw file adjust and finds the document it opened', async () => {
    const { calls, ctx } = harness('photoshop', {
      'ps_document list': { documents: [{ id: 7, path: 'C:/Raw/harbor.NEF' }] },
    });
    const r = await run(
      dev.adjust_file,
      {
        op: 'adjust_file',
        file_path: 'C:/Raw/harbor.NEF',
        exposure: 0.3,
        temperature_kelvin: 5200,
        upright: 'auto',
        lens_profile: true,
        hsl: { saturation: { blue: -20 } },
        sharpening: { amount: 40, radius_px: 1 },
        color_grade: { shadow_hue: 210 },
        vignette: { amount: -15 },
      },
      ctx
    );
    expect(calls[0].args).toEqual({
      mode: 'adjust',
      file_path: 'C:/Raw/harbor.NEF',
      basic: { exposure: 0.3, temperature: 5200, white_balance: 'Custom' },
      geometry: { upright: 1 },
      lens: { lens_profile_enable: 1 },
      detail: { sharpness: 40, sharpen_radius: 1 },
      hsl: { saturation_blue: -20 },
      split_tone: { split_shadow_hue: 210 },
      effects: { post_crop_vignette: -15 },
    });
    expect(r.structuredContent).toMatchObject({ document: 'ps:7' });
  });

  it('refuses white_balance with temperature_kelvin, and a file vignette midpoint', async () => {
    const { ctx } = harness('photoshop');
    await expect(
      run(
        dev.adjust_file,
        { op: 'adjust_file', file_path: 'a.NEF', white_balance: 'auto', temperature_kelvin: 5000 },
        ctx
      )
    ).rejects.toMatchObject({ code: 'bad_input' });
    await expect(
      run(
        dev.adjust_file,
        { op: 'adjust_file', file_path: 'a.NEF', vignette: { midpoint: 40 } },
        ctx
      )
    ).rejects.toMatchObject({ code: 'unsupported_field' });
  });

  it('re-tunes the first Camera Raw filter, adds one when there is none, refuses one higher up', async () => {
    const args = { op: 'adjust_layer', exposure: 0.2, sharpening: { radius_px: 1 } };
    const first = harness('photoshop', {
      'ps_filter list': { filters: [{ index: 1, name: 'Camera Raw Filter' }] },
    });
    await run(dev.adjust_layer, args, first.ctx);
    expect(first.calls.at(-1)).toEqual({
      tool: 'ps_apply_camera_raw',
      args: { mode: 'adjust_existing', exposure: 0.2, sharpening: { radius: 1 } },
    });
    const none = harness('photoshop');
    await run(dev.adjust_layer, args, none.ctx);
    expect(none.calls.at(-1)!.args.mode).toBe('apply');
    const higher = harness('photoshop', {
      'ps_filter list': {
        filters: [
          { index: 1, name: 'Gaussian Blur' },
          { index: 2, name: 'Camera Raw Filter' },
        ],
      },
    });
    await expect(run(dev.adjust_layer, args, higher.ctx)).rejects.toMatchObject({
      code: 'edit_failed',
    });
  });
});

describe('the adjust family in GIMP', () => {
  it('confines an effect to the current selection, in GIMP units', async () => {
    setGimpSelection('1', 'editmamei-selection-t-1');
    const { calls, ctx } = harness('gimp');
    await run(gimpAdjust.add_effect!.sharpen, { type: 'sharpen', amount: 80, radius_px: 1.5 }, ctx);
    await run(
      gimpAdjust.add_effect!.motion_blur,
      { type: 'motion_blur', length_px: 30, angle_degrees: 45 },
      ctx
    );
    expect(calls).toEqual([
      {
        tool: 'gimp_add_adjustment',
        args: {
          image: 1,
          mask: 'editmamei-selection-t-1',
          type: 'sharpen',
          amount: 0.8,
          radius: 1.5,
        },
      },
      {
        tool: 'gimp_add_effect',
        args: {
          image: 1,
          mask: 'editmamei-selection-t-1',
          type: 'motion_blur',
          length: 30,
          angle: -45,
        },
      },
    ]);
  });

  it('refuses what GIMP effects lack: a baked form, an opacity, extra noise fields', async () => {
    const { ctx } = harness('gimp');
    const fx = gimpAdjust.add_effect!;
    for (const a of [
      { type: 'gaussian_blur', radius_px: 2, smart: false },
      { type: 'gaussian_blur', radius_px: 2, opacity: 50 },
      { type: 'add_noise', amount: 3, monochrome: true },
    ]) {
      await expect(run(fx[a.type], a, ctx)).rejects.toMatchObject({ code: 'unsupported_field' });
    }
    expect(fx.pixelate).toBeUndefined();
  });

  it('lists one layer’s filters with their filter_id', async () => {
    const { ctx } = harness('gimp', {
      'gimp_filter list': {
        filters: [
          { id: 4, layer: 'Sky' },
          { id: 5, layer: 'Ground' },
        ],
      },
    });
    const r = await run(gimpAdjust.manage_filters!.list, { op: 'list', layer: 'Sky' }, ctx);
    expect(r.structuredContent).toMatchObject({
      filters: [{ filter_id: 4, layer: 'Sky' }],
      count: 1,
    });
  });

  it('turns gradients round to run the way angle_degrees says', async () => {
    const { calls, ctx } = harness('gimp', { gimp_inspect: { width: 400, height: 200 } });
    const stops = [
      { color: '#000000', at: 0 },
      { color: '#ffffff', at: 100, opacity: 0 },
    ];
    await run(gimpAdjust.fill!.gradient_layer, { op: 'gradient_layer', stops }, ctx);
    await run(
      gimpAdjust.fill!.gradient_layer,
      { op: 'gradient_layer', stops, angle_degrees: 0 },
      ctx
    );
    expect(calls[0].args).toEqual({
      image: 1,
      op: 'linear_gradient',
      stops: [
        { offset: 0, color: '#ffffff', opacity: 0 },
        { offset: 1, color: '#000000' },
      ],
    });
    expect(calls.at(-1)!.args).toMatchObject({ start: { x: 0, y: 100 }, end: { x: 400, y: 100 } });
    await expect(
      run(gimpAdjust.fill!.gradient_layer, { op: 'gradient_layer', stops, style: 'diamond' }, ctx)
    ).rejects.toMatchObject({ code: 'unsupported_field' });
  });

  it('refuses match_layer while a selection is current', async () => {
    const { ctx } = harness('gimp');
    await run(gimpAdjust.match_layer!.default, { layer: 'Pasted' }, ctx);
    setGimpSelection('1', 'editmamei-selection-t-1');
    await expect(
      run(gimpAdjust.match_layer!.default, { layer: 'Pasted' }, ctx)
    ).rejects.toMatchObject({ code: 'unsupported_field' });
  });

  it('keeps its scales in step with the conversions', () => {
    expect(clockwise(45)).toBe(-45);
    expect(clockwise(-170)).toBe(170);
    expect(vignetteRadius(25)).toBe(2);
    expect(vignetteAmount(vignetteRadius(40))).toBeCloseTo(40, 1);
    expect(linearEnds(90, 100, 100)).toEqual({ start: { x: 50, y: 100 }, end: { x: 50, y: 0 } });
  });
});

describe('old adjust calls', () => {
  it('convert where the verb acts the same, and stay themselves where it would not', () => {
    expect(convertCall('ps_filter', { type: 'gaussian_blur', radius: 3 })).toMatchObject({
      verb: 'add_effect',
      args: { type: 'gaussian_blur', radius_px: 3, smart: false, on_copy: true },
    });
    expect(
      convertCall('ps_filter', { type: 'gaussian_blur', radius: 3, as_smart_filter: true }).exact
    ).toBe(false);
    expect(convertCall('gimp_add_effect', { image: 2, type: 'black_white' })).toMatchObject({
      verb: 'add_adjustment',
      args: { type: 'channel_mixer', monochrome: true },
    });
    expect(convertCall('ps_apply_camera_raw', { mode: 'apply', exposure: 1 }).exact).toBe(false);
    expect(convertCall('gimp_filter', { image: 2, op: 'delete', filter_id: 3 })).toMatchObject({
      verb: 'manage_filters',
      args: { document: 'gimp:2', op: 'remove', filter_id: 3 },
    });
    expect(
      convertCall('ps_develop_raw', { mode: 'adjust', file_path: 'a.NEF', crop: { crop_bogus: 1 } })
        .exact
    ).toBe(false);
  });
});
