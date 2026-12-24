/**
 * Restored settings of the layers, document, selection and look families: the verb field, what
 * each editor does with it, the refusals, and the old calls that carry it.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { photoshopLayers } from '@editmamei/verbs/families/layers/photoshop.ts';
import { gimpLayers } from '@editmamei/verbs/families/layers/gimp.ts';
import { photoshopSelection } from '@editmamei/verbs/families/selection/photoshop.ts';
import { gimpSelectionFamily } from '@editmamei/verbs/families/selection/gimp.ts';
import { photoshopDocument } from '@editmamei/verbs/families/document/photoshop.ts';
import { gimpDocument } from '@editmamei/verbs/families/document/gimp.ts';
import { gimpLook } from '@editmamei/verbs/families/look/gimp.ts';
import { transformLayer } from '@editmamei/verbs/families/layers/spec.ts';
import { checkVerbArgs } from '@editmamei/verbs/check-args.ts';
import { convertCall } from '@editmamei/verbs/convert.ts';
import { OLD_FIELDS, oldValueHome } from '@editmamei/verbs/old-values.ts';
import { resetGimpSelections, setGimpSelection } from '@editmamei/verbs/adapters/gimp-state.ts';
import type { AdapterBindings, BindContext, Binding, EditorId } from '@editmamei/verbs/types.ts';

type Args = Record<string, unknown>;

const ops = (b: AdapterBindings, verb: string) => b[verb] as Record<string, Binding>;
const conv = (tool: string, a: Args) =>
  convertCall(tool, a) as unknown as { exact: boolean; verb?: string; args: Args };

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

const BOX = { bounds: { x: 0, y: 0, width: 200, height: 100 } };

afterEach(() => resetGimpSelections());

describe('transform_layer interpolation', () => {
  it('is a field of the ops that resample, and of no other', () => {
    for (const op of ['scale', 'fit', 'rotate', 'skew', 'distort']) {
      expect(() => checkVerbArgs(transformLayer, op, { op, interpolation: 'none' })).not.toThrow(
        /interpolation/
      );
    }
    for (const op of ['move', 'flip']) {
      expect(() => checkVerbArgs(transformLayer, op, { op, interpolation: 'none' })).toThrow(
        /interpolation/
      );
    }
  });

  it('GIMP sends the filter with every resampling step', async () => {
    const g = ops(gimpLayers, 'transform_layer');
    const run = async (op: string, a: Args) => {
      const h = harness('gimp', '3', { tool: () => BOX });
      await g[op].run({ op, interpolation: 'none', ...a }, h.ctx);
      return h.calls.filter((c) => c.args.op !== 'move' || c.args.delta === undefined);
    };
    expect((await run('scale', { percent: 50 }))[0].args).toMatchObject({
      op: 'scale',
      interpolation: 'none',
    });
    // Off-center scale: the scale step carries it, the moves do not.
    const anchored = await run('scale', { percent: 50, anchor: 'top_left' });
    expect(anchored.filter((c) => c.args.op === 'scale')[0].args.interpolation).toBe('none');
    expect(anchored.filter((c) => c.args.op === 'move').every((c) => !c.args.interpolation)).toBe(
      true
    );
    expect((await run('fit', {}))[0].args).toMatchObject({ op: 'fit', interpolation: 'none' });
    const fitted = await run('fit', { region: { x: 0, y: 0, width: 100, height: 100 } });
    expect(fitted.find((c) => c.args.op === 'scale')!.args.interpolation).toBe('none');
    expect((await run('rotate', { angle_degrees: 10 }))[0].args).toMatchObject({
      op: 'rotate',
      interpolation: 'none',
    });
    expect((await run('skew', { horizontal_degrees: 5 }))[0].args).toMatchObject({
      op: 'skew',
      interpolation: 'none',
    });
  });

  it('GIMP leaves the filter out of a call that names none', async () => {
    const h = harness('gimp', '3');
    await ops(gimpLayers, 'transform_layer').rotate.run({ op: 'rotate', angle_degrees: 5 }, h.ctx);
    expect(h.calls[0].args).not.toHaveProperty('interpolation');
  });

  it('Photoshop resamples cubic: it takes cubic and refuses the rest before any call', async () => {
    const p = ops(photoshopLayers, 'transform_layer');
    for (const op of ['scale', 'fit', 'rotate', 'skew', 'distort']) {
      const h = harness('photoshop');
      await expect(
        p[op].run({ op, interpolation: 'nohalo', percent: 50, corners: [] }, h.ctx)
      ).rejects.toMatchObject({
        code: 'unsupported_field',
        extra: { fields: ['interpolation'] },
      });
      expect(h.calls).toEqual([]);
      expect(h.scripts).toEqual([]);
      expect(p[op].unsupportedValues).toEqual({ interpolation: ['nohalo', 'lohalo'] });
    }
    const h = harness('photoshop', '1', { script: () => ({ kept: false }) });
    await p.scale.run({ op: 'scale', percent: 50, interpolation: 'cubic' }, h.ctx);
    const sent = h.calls.find((c) => c.tool === 'ps_transform_layer')!;
    expect(sent.args).toEqual({ op: 'scale', scale_percent: 50 });
  });

  it('old GIMP calls carry the filter to the ops that resample', () => {
    expect(
      conv('gimp_transform_layer', {
        image: 2,
        op: 'scale',
        scale_percent: 50,
        interpolation: 'none',
      })
    ).toMatchObject({
      exact: true,
      verb: 'transform_layer',
      args: { op: 'scale', percent: 50, interpolation: 'none' },
    });
    expect(
      conv('gimp_transform_layer', {
        image: 2,
        op: 'rotate',
        degrees: 3,
        interpolation: 'lohalo',
      })
    ).toMatchObject({
      exact: true,
      args: { op: 'rotate', angle_degrees: 3, interpolation: 'lohalo' },
    });
    // Cubic is the verb's own default; a move or a flip never resampled.
    const cubic = conv('gimp_transform_layer', {
      image: 2,
      op: 'rotate',
      degrees: 3,
      interpolation: 'cubic',
    });
    expect(cubic.exact).toBe(true);
    expect(cubic.args).not.toHaveProperty('interpolation');
    for (const a of [
      { op: 'flip', axis: 'horizontal' },
      { op: 'move', delta: { x: 1, y: 2 } },
    ]) {
      const c = conv('gimp_transform_layer', { image: 2, interpolation: 'none', ...a });
      expect(c.exact).toBe(true);
      expect(c.args).not.toHaveProperty('interpolation');
    }
  });
});

describe('transform_layer mode and center_anchor of the old Photoshop tool', () => {
  it('convert to cover and anchor', () => {
    expect(conv('ps_transform_layer', { op: 'fit', mode: 'fill' })).toMatchObject({
      exact: true,
      args: { op: 'fit', cover: true },
    });
    expect(conv('ps_transform_layer', { op: 'fit', mode: 'fit' }).args).toEqual({
      op: 'fit',
    });
    expect(
      conv('ps_transform_layer', { op: 'scale', scale_percent: 50, center_anchor: false })
    ).toMatchObject({ exact: true, args: { op: 'scale', percent: 50, anchor: 'top_left' } });
    expect(
      conv('ps_transform_layer', { op: 'scale', scale_percent: 50, center_anchor: true }).args
    ).not.toHaveProperty('anchor');
  });

  it('the bindings send them back to the old tool', async () => {
    const h = harness('photoshop', '1', { script: () => ({ kept: false }) });
    const p = ops(photoshopLayers, 'transform_layer');
    await p.fit.run({ op: 'fit', cover: true }, h.ctx);
    await p.scale.run({ op: 'scale', percent: 50, anchor: 'top_left' }, h.ctx);
    const sent = h.calls.filter((c) => c.tool === 'ps_transform_layer').map((c) => c.args);
    expect(sent[0]).toEqual({ op: 'fit', mode: 'fill' });
    expect(sent[1]).toMatchObject({ op: 'scale', center_anchor: false });
  });

  it('are in the ledger', () => {
    expect(OLD_FIELDS['ps_transform_layer.mode']).toMatchObject({ field: 'cover' });
    expect(OLD_FIELDS['ps_transform_layer.center_anchor']).toMatchObject({ field: 'anchor' });
  });
});

describe('modify_selection at_canvas_bounds', () => {
  it('Photoshop passes it to the old tool for expand, contract and smooth', async () => {
    for (const op of ['expand', 'contract', 'smooth']) {
      const h = harness('photoshop');
      await ops(photoshopSelection, 'modify_selection')[op].run(
        { op, px: 4, at_canvas_bounds: true },
        h.ctx
      );
      expect(h.calls[0]).toEqual({
        tool: 'ps_modify_selection',
        args: { op, amount: 4, at_canvas_bounds: true },
      });
    }
    const h = harness('photoshop');
    await ops(photoshopSelection, 'modify_selection').expand.run({ op: 'expand', px: 4 }, h.ctx);
    expect(h.calls[0].args).not.toHaveProperty('at_canvas_bounds');
  });

  it('GIMP refuses true, and takes false as its only behavior', async () => {
    setGimpSelection('5', 'editmamei-selection-a');
    const h = harness('gimp', '5');
    await expect(
      ops(gimpSelectionFamily, 'modify_selection').expand.run(
        { op: 'expand', px: 4, at_canvas_bounds: true },
        h.ctx
      )
    ).rejects.toMatchObject({
      code: 'unsupported_field',
      extra: { fields: ['at_canvas_bounds'] },
    });
    expect(h.calls).toEqual([]);
    await ops(gimpSelectionFamily, 'modify_selection').expand.run(
      { op: 'expand', px: 4, at_canvas_bounds: false },
      h.ctx
    );
    expect(h.calls[0].tool).toBe('gimp_modify_selection');
    expect(h.calls[0].args).not.toHaveProperty('at_canvas_bounds');
    expect(ops(gimpSelectionFamily, 'modify_selection').expand.unsupportedFields).toEqual([
      'at_canvas_bounds',
    ]);
  });

  it('old calls convert, border ignoring it as it did', () => {
    expect(
      conv('ps_modify_selection', { op: 'expand', amount: 4, at_canvas_bounds: true })
    ).toMatchObject({
      exact: true,
      args: { op: 'expand', px: 4, at_canvas_bounds: true },
    });
    expect(
      conv('ps_modify_selection', { op: 'smooth', amount: 4, at_canvas_bounds: false }).args
    ).toMatchObject({ at_canvas_bounds: false });
    expect(
      conv('ps_modify_selection', { op: 'border', amount: 4, at_canvas_bounds: true }).args
    ).toEqual({ op: 'border', px: 4 });
  });
});

describe('saved_selection duplicate', () => {
  it('Photoshop duplicates the channel, naming the copy when asked', async () => {
    const h = harness('photoshop');
    await ops(photoshopSelection, 'saved_selection').duplicate.run(
      { op: 'duplicate', name: 'Sky', new_name: 'Sky 2' },
      h.ctx
    );
    await ops(photoshopSelection, 'saved_selection').duplicate.run(
      { op: 'duplicate', name: 'Sky' },
      h.ctx
    );
    expect(h.calls[0]).toEqual({
      tool: 'ps_selection_channel',
      args: { op: 'duplicate', channel_name: 'Sky', new_channel_name: 'Sky 2' },
    });
    expect(h.calls[1].args).toEqual({ op: 'duplicate', channel_name: 'Sky' });
  });

  it('GIMP copies the saved channel, leaving the current selection alone', async () => {
    setGimpSelection('5', 'editmamei-selection-a');
    const h = harness('gimp', '5');
    const d = ops(gimpSelectionFamily, 'saved_selection').duplicate;
    await d.run({ op: 'duplicate', name: 'Sky', new_name: 'Sky 2' }, h.ctx);
    await d.run({ op: 'duplicate', name: 'Sky' }, h.ctx);
    expect(h.calls[0]).toEqual({
      tool: 'gimp_select',
      args: { image: 5, mode: 'channel', source: 'Sky', name: 'Sky 2' },
    });
    expect(h.calls[1].args).toMatchObject({ source: 'Sky', name: 'Sky copy' });
    await expect(
      d.run({ op: 'duplicate', name: 'editmamei-selection-a' }, h.ctx)
    ).rejects.toMatchObject({ code: 'bad_input' });
  });

  it('old calls convert, and the op has its home', () => {
    expect(
      conv('ps_selection_channel', {
        op: 'duplicate',
        channel_name: 'Sky',
        new_channel_name: 'Sky 2',
      })
    ).toMatchObject({
      exact: true,
      verb: 'saved_selection',
      args: { op: 'duplicate', name: 'Sky', new_name: 'Sky 2' },
    });
    expect(conv('ps_selection_channel', { op: 'duplicate', channel_name: 'Sky' }).args).toEqual({
      op: 'duplicate',
      name: 'Sky',
    });
    expect(oldValueHome('ps_selection_channel', { op: 'duplicate' }, 'op')).toEqual({
      verb: 'saved_selection',
      op: 'duplicate',
    });
  });
});

describe('new_canvas ppi', () => {
  it('Photoshop makes the document at that resolution, 72 by default', async () => {
    const h = harness('photoshop', '1', {
      script: () => ({ id: 3, name: 'x', width: 9, height: 9 }),
    });
    await ops(photoshopDocument, 'new_canvas').default.run(
      { width: 9, height: 9, ppi: 300 },
      h.ctx
    );
    await ops(photoshopDocument, 'new_canvas').default.run({ width: 9, height: 9 }, h.ctx);
    expect(h.scripts[0]).toContain("UnitValue(9,'px'),300,");
    expect(h.scripts[1]).toContain("UnitValue(9,'px'),72,");
  });

  it('GIMP sets the new image’s ppi, and leaves GIMP’s own when none is given', async () => {
    const h = harness('gimp', '4', { tool: () => ({ image: 7 }) });
    await ops(gimpDocument, 'new_canvas').default.run({ width: 9, height: 9, ppi: 300 }, h.ctx);
    expect(h.calls[0]).toMatchObject({ tool: 'gimp_create_document', args: { ppi: 300 } });
    await ops(gimpDocument, 'new_canvas').default.run({ width: 9, height: 9 }, h.ctx);
    expect(h.calls[1].args).not.toHaveProperty('ppi');
  });

  it('old calls convert, a resolution past the range staying old', () => {
    expect(conv('ps_create_document', { width: 100, height: 50, resolution: 300 })).toMatchObject({
      exact: true,
      verb: 'new_canvas',
      args: { width: 100, height: 50, ppi: 300 },
    });
    expect(
      conv('ps_create_document', { width: 100, height: 50, resolution: 72 }).args
    ).not.toHaveProperty('ppi');
    expect(conv('ps_create_document', { width: 100, height: 50, resolution: 3000 }).exact).toBe(
      false
    );
  });
});

describe('compare and bounds-diff edges, selection_preview style', () => {
  it('ps_compare_regions edges become the rectangles a and b', () => {
    expect(
      conv('ps_compare_regions', {
        region_a_left: 0,
        region_a_top: 0,
        region_a_right: 400,
        region_a_bottom: 300,
        region_b_left: 800,
        region_b_top: 10,
        region_b_right: 1200,
        region_b_bottom: 310,
      })
    ).toMatchObject({
      exact: true,
      verb: 'compare',
      args: {
        op: 'regions',
        a: { x: 0, y: 0, width: 400, height: 300 },
        b: { x: 800, y: 10, width: 400, height: 300 },
      },
    });
  });

  it('ps_get_layer_bounds_diff targets become region', () => {
    expect(
      conv('ps_get_layer_bounds_diff', {
        layer: 'Logo',
        target_left: 80,
        target_top: 80,
        target_right: 480,
        target_bottom: 280,
        tolerance_px: 4,
      })
    ).toMatchObject({
      exact: true,
      args: {
        op: 'layer_to_region',
        layer: 'Logo',
        region: { x: 80, y: 80, width: 400, height: 200 },
        tolerance_px: 4,
      },
    });
  });

  it('every edge has a ledger line to its rectangle field', () => {
    for (const e of ['left', 'top', 'right', 'bottom']) {
      expect(OLD_FIELDS[`ps_compare_regions.region_a_${e}`]).toMatchObject({ field: 'a' });
      expect(OLD_FIELDS[`ps_compare_regions.region_b_${e}`]).toMatchObject({ field: 'b' });
      expect(OLD_FIELDS[`ps_get_layer_bounds_diff.target_${e}`]).toMatchObject({ field: 'region' });
    }
  });

  it('GIMP sends its own style from the verb view, over the selection as the editor reads it', async () => {
    setGimpSelection('5', 'editmamei-selection-a');
    const h = harness('gimp', '5');
    for (const view of ['overlay', 'mask']) {
      await ops(gimpLook, 'selection_preview').default.run({ view }, h.ctx);
      const sent = h.calls.filter((c) => c.tool === 'gimp_get_selection_preview').pop()!;
      expect(sent.args.style).toBe(view);
    }
    expect(OLD_FIELDS['gimp_get_selection_preview.style']).toMatchObject({
      verb: 'selection_preview',
      field: 'view',
    });
  });
});
