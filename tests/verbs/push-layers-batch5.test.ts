/**
 * Layer bounds on inspect, GIMP gradient geometry and fill masks, and the GIMP retouch fields:
 * bindings, refusals, old-call conversion.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { photoshopCore } from '@editmamei/verbs/families/core/photoshop.ts';
import { gimpCore } from '@editmamei/verbs/families/core/gimp.ts';
import { photoshopAdjust } from '@editmamei/verbs/families/adjust/photoshop.ts';
import { gimpAdjust, linearEnds } from '@editmamei/verbs/families/adjust/gimp.ts';
import { photoshopRetouch } from '@editmamei/verbs/families/retouch/photoshop.ts';
import { gimpRetouch } from '@editmamei/verbs/families/retouch/gimp.ts';
import { convertCall } from '@editmamei/verbs/convert.ts';
import { OLD_FIELDS } from '@editmamei/verbs/old-values.ts';
import { resetGimpSelections, setGimpSelection } from '@editmamei/verbs/adapters/gimp-state.ts';
import type { AdapterBindings, BindContext, Binding, EditorId } from '@editmamei/verbs/types.ts';

type Args = Record<string, unknown>;

const ops = (b: AdapterBindings, verb: string) => b[verb] as Record<string, Binding>;
const conv = (tool: string, a: Args) =>
  convertCall(tool, a) as unknown as { exact: boolean; verb?: string; args: Args };

function harness(
  editor: EditorId,
  id = '1',
  replies: { tool?: (tool: string, args: Args) => Args | undefined; script?: unknown } = {}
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
      return replies.script ?? {};
    },
  };
  return { calls, scripts, ctx };
}

afterEach(() => resetGimpSelections());

describe('inspect layer bounds', () => {
  it('Photoshop reports left, top, width, height from the layer’s box', async () => {
    const h = harness('photoshop', '1', {
      script: {
        kind: 'layer',
        name: 'Logo',
        id: 7,
        lk: 1,
        visible: true,
        opacity: { t: 'd', v: 100 },
        mode: 'normal',
        width: 1000,
        height: 800,
        bounds: { left: 40, top: 60, width: 200, height: 100 },
      },
    });
    const r = await ops(photoshopCore, 'inspect').layer.run(
      { what: 'layer', layer: 'Logo' },
      h.ctx
    );
    expect(r.structuredContent).toMatchObject({
      bounds: { left: 40, top: 60, width: 200, height: 100 },
    });
    // The read finds the layer by its id, without selecting it, and uses the box without styles.
    expect(h.scripts[0]).toContain('L.id===__id');
    expect(h.scripts[0]).toContain('boundsNoEffects');
  });

  it('GIMP reports the same keys from the layer’s offsets and size', async () => {
    const h = harness('gimp', '3', {
      tool: (t) =>
        t === 'gimp_inspect'
          ? {
              layers: [
                {
                  layer_id: 4,
                  name: 'Logo',
                  visible: true,
                  opacity: 100,
                  mode: 'normal',
                  offsets: { x: 40, y: 60 },
                  width: 200,
                  height: 100,
                },
              ],
            }
          : { filters: [] },
    });
    const r = await ops(gimpCore, 'inspect').layer.run({ what: 'layer', layer: 'Logo' }, h.ctx);
    expect(r.structuredContent).toMatchObject({
      bounds: { left: 40, top: 60, width: 200, height: 100 },
    });
  });

  it('GIMP leaves bounds out when the bridge gave no position', async () => {
    const h = harness('gimp', '3', {
      tool: (t) =>
        t === 'gimp_inspect'
          ? { layers: [{ layer_id: 4, name: 'Logo', offsets: { x: null, y: null } }] }
          : { filters: [] },
    });
    const r = await ops(gimpCore, 'inspect').layer.run({ what: 'layer', layer: 'Logo' }, h.ctx);
    expect(r.structuredContent).not.toHaveProperty('bounds');
  });
});

describe('gradient_layer geometry in GIMP', () => {
  const stops = [
    { color: '#000000', at: 0 },
    { color: '#ffffff', at: 100 },
  ];
  const doc = (t: string) => (t === 'gimp_inspect' ? { width: 1000, height: 500 } : undefined);
  const grad = async (a: Args) => {
    const h = harness('gimp', '2', { tool: doc });
    await ops(gimpAdjust, 'fill').gradient_layer.run({ op: 'gradient_layer', stops, ...a }, h.ctx);
    return h;
  };
  const sent = (h: ReturnType<typeof harness>) => h.calls.find((c) => c.tool === 'gimp_fill')!.args;

  it('start and end go through as image pixels', async () => {
    expect(sent(await grad({ start: [10, 20], end: [900, 400] }))).toMatchObject({
      op: 'linear_gradient',
      start: { x: 10, y: 20 },
      end: { x: 900, y: 400 },
    });
  });

  it('center and radius_px go through for a radial gradient', async () => {
    expect(sent(await grad({ style: 'radial', center: [500, 250], radius_px: 300 }))).toMatchObject(
      {
        op: 'radial_gradient',
        center: { x: 500, y: 250 },
        radius: 300,
      }
    );
  });

  it('refuses mixing absolute and percent placement, or the wrong kind', async () => {
    await expect(grad({ start: [0, 0], end: [1, 1], angle_degrees: 10 })).rejects.toMatchObject({
      code: 'bad_input',
    });
    await expect(grad({ start: [0, 0] })).rejects.toMatchObject({ code: 'bad_input' });
    await expect(grad({ style: 'radial', start: [0, 0], end: [1, 1] })).rejects.toMatchObject({
      code: 'bad_input',
    });
    await expect(grad({ center: [0, 0] })).rejects.toMatchObject({ code: 'bad_input' });
  });

  it('scale_percent and offset_percent line up with Photoshop’s span, centered on the image', async () => {
    // A left-to-right ramp over a 1000 wide image spans it; half scale spans half.
    expect(linearEnds(0, 1000, 500, 50)).toEqual({
      start: { x: 250, y: 250 },
      end: { x: 750, y: 250 },
    });
    expect(linearEnds(0, 1000, 500, 100, [10, -20])).toEqual({
      start: { x: 100, y: 150 },
      end: { x: 1100, y: 150 },
    });
    const h = await grad({ angle_degrees: 0, scale_percent: 50 });
    expect(sent(h)).toMatchObject({ start: { x: 250, y: 250 }, end: { x: 750, y: 250 } });
    const radial = sent(
      await grad({ style: 'radial', scale_percent: 50, offset_percent: [10, 0] })
    );
    expect(radial.center).toEqual({ x: 600, y: 250 });
    expect(Number(radial.radius)).toBeCloseTo(Math.hypot(1000, 500) / 4, 1);
  });

  it('a call without any of them keeps the old shortcuts', async () => {
    expect(sent(await grad({ angle_degrees: -90 }))).not.toHaveProperty('start');
  });

  it('Photoshop refuses the absolute fields, saying what to use', async () => {
    const h = harness('photoshop');
    await expect(
      ops(photoshopAdjust, 'fill').gradient_layer.run(
        { op: 'gradient_layer', stops, start: [0, 0], end: [5, 5] },
        h.ctx
      )
    ).rejects.toMatchObject({ code: 'unsupported_field', extra: { fields: ['start', 'end'] } });
    expect(h.calls).toEqual([]);
  });

  it('old gimp_fill calls with geometry convert', () => {
    expect(
      conv('gimp_fill', {
        image: 2,
        op: 'linear_gradient',
        stops: [
          { offset: 0, color: '#000000' },
          { offset: 1, color: '#ffffff' },
        ],
        start: { x: 10, y: 20 },
        end: { x: 900, y: 400 },
      })
    ).toMatchObject({
      exact: true,
      verb: 'fill',
      args: { op: 'gradient_layer', start: [10, 20], end: [900, 400] },
    });
    expect(
      conv('gimp_fill', {
        image: 2,
        op: 'radial_gradient',
        stops: [
          { offset: 0, color: '#000000' },
          { offset: 1, color: '#ffffff' },
        ],
        center: { x: 5, y: 6 },
        radius: 200,
      })
    ).toMatchObject({ exact: true, args: { style: 'radial', center: [5, 6], radius_px: 200 } });
  });
});

describe('fill layer masks', () => {
  it('GIMP masks with the selection by default, and not with mask_from_selection false', async () => {
    setGimpSelection('2', 'editmamei-selection-a');
    const h = harness('gimp', '2');
    await ops(gimpAdjust, 'fill').color_layer.run({ op: 'color_layer', color: '#336699' }, h.ctx);
    await ops(gimpAdjust, 'fill').color_layer.run(
      { op: 'color_layer', color: '#336699', mask_from_selection: false },
      h.ctx
    );
    const fills = h.calls.filter((c) => c.tool === 'gimp_fill');
    expect(fills[0].args.mask).toBe('editmamei-selection-a');
    expect(fills[1].args).not.toHaveProperty('mask');
  });

  it('GIMP invert_mask masks the rest through a temporary inverted copy, deleted after', async () => {
    setGimpSelection('2', 'editmamei-selection-a');
    const h = harness('gimp', '2');
    await ops(gimpAdjust, 'fill').color_layer.run(
      { op: 'color_layer', color: '#336699', invert_mask: true },
      h.ctx
    );
    const log = h.calls.map((c) => `${c.tool}:${String(c.args.op)}`);
    expect(log).toEqual([
      'gimp_modify_selection:invert',
      'gimp_fill:solid',
      'gimp_modify_selection:delete',
    ]);
    const fresh = h.calls[0].args.output;
    expect(h.calls[1].args.mask).toBe(fresh);
    expect(fresh).not.toBe('editmamei-selection-a');
  });

  it('refuses invert_mask without a selection, or with mask_from_selection false', async () => {
    const h = harness('gimp', '2');
    await expect(
      ops(gimpAdjust, 'fill').color_layer.run(
        { op: 'color_layer', color: '#336699', invert_mask: true },
        h.ctx
      )
    ).rejects.toMatchObject({ code: 'bad_input' });
    await expect(
      ops(gimpAdjust, 'fill').color_layer.run(
        { op: 'color_layer', color: '#336699', invert_mask: true, mask_from_selection: false },
        h.ctx
      )
    ).rejects.toMatchObject({ code: 'bad_input' });
  });

  it('Photoshop drops the selection first for false, and inverts the made mask for invert_mask', async () => {
    const fill = ops(photoshopAdjust, 'fill').color_layer;
    const off = harness('photoshop', '1', { script: { selected: true, name: 'Color Fill 1' } });
    await fill.run({ op: 'color_layer', color: '#336699', mask_from_selection: false }, off.ctx);
    const tools = off.calls.map((c) => c.tool);
    expect(tools.indexOf('ps_select')).toBeLessThan(tools.indexOf('ps_add_fill_layer'));
    expect(off.calls.find((c) => c.tool === 'ps_select')!.args).toEqual({ mode: 'none' });
    const inv = harness('photoshop', '1', { script: { selected: true, name: 'Color Fill 1' } });
    await fill.run({ op: 'color_layer', color: '#336699', invert_mask: true }, inv.ctx);
    expect(inv.calls.some((c) => c.tool === 'ps_select')).toBe(false);
    expect(inv.scripts.some((x) => x.includes('Msk'))).toBe(true);
    const none = harness('photoshop', '1', { script: { selected: false } });
    await expect(
      fill.run({ op: 'color_layer', color: '#336699', invert_mask: true }, none.ctx)
    ).rejects.toMatchObject({ code: 'bad_input' });
  });

  it('the old named-channel mask is ledgered', () => {
    expect(OLD_FIELDS['gimp_fill.mask']).toMatchObject({ field: 'mask_from_selection' });
    expect(conv('gimp_fill', { image: 2, op: 'solid', color: '#336699', mask: 'Sky' }).exact).toBe(
      false
    );
  });
});

describe('GIMP retouch fields', () => {
  const tree = {
    layers: [
      { name: 'Paint', layer_id: 3, is_group: false },
      { name: 'Texture', layer_id: 8, is_group: false },
      { name: 'Edits', layer_id: 9, is_group: true },
    ],
  };
  const clone = (a: Args) => {
    const h = harness('gimp', '2', {
      tool: (t) => (t === 'gimp_inspect' ? tree : { layer_name: 'Retouch' }),
    });
    return {
      h,
      p: ops(gimpRetouch, 'retouch').clone.run(
        { op: 'clone', points: [[5, 5]], offset_px: [10, 0], ...a },
        h.ctx
      ),
    };
  };

  it('clone samples the named layer through its id', async () => {
    const { h, p } = clone({ source_layer: 'Texture' });
    await p;
    expect(h.calls.find((c) => c.tool === 'gimp_retouch')!.args).toMatchObject({
      method: 'clone',
      source_layer_id: 8,
    });
  });

  it('refuses a missing layer or a group', async () => {
    await expect(clone({ source_layer: 'Nope' }).p).rejects.toMatchObject({ code: 'bad_input' });
    await expect(clone({ source_layer: 'Edits' }).p).rejects.toMatchObject({ code: 'bad_input' });
  });

  it('Photoshop says sampling another layer isn’t available through Editmamei yet', async () => {
    const h = harness('photoshop');
    await expect(
      ops(photoshopRetouch, 'retouch').clone.run(
        { op: 'clone', points: [[1, 1]], offset_px: [3, 0], source_layer: 'Texture' },
        h.ctx
      )
    ).rejects.toMatchObject({
      code: 'unsupported_field',
      message: expect.stringContaining('isn’t available through Editmamei yet'),
    });
    expect(h.calls).toEqual([]);
  });

  it('old calls: source, source_offset, hardness and target convert to offset_px, hardness_pct and in_place', () => {
    expect(
      conv('gimp_retouch', {
        image: 2,
        method: 'heal',
        points: [[100, 200]],
        source: { x: 140, y: 190 },
        hardness: 0.5,
        target: 'in_place',
      })
    ).toMatchObject({
      exact: true,
      verb: 'retouch',
      args: { op: 'heal', offset_px: [40, -10], hardness_pct: 50, in_place: true },
    });
    expect(
      conv('gimp_retouch', {
        image: 2,
        method: 'clone',
        points: [[1, 1]],
        source_offset: { dx: 5, dy: -5 },
        target: 'retouch_layer',
      }).args
    ).toMatchObject({ offset_px: [5, -5], in_place: false });
    expect(
      conv('gimp_retouch', {
        image: 2,
        method: 'clone',
        points: [[1, 1]],
        source_offset: { dx: 5, dy: -5 },
        source_layer_id: 8,
      }).exact
    ).toBe(false);
    for (const k of ['source', 'source_offset', 'hardness', 'target', 'source_layer_id']) {
      expect(OLD_FIELDS[`gimp_retouch.${k}`], k).toBeDefined();
    }
  });
});
