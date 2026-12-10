/** Brush strokes and paths: the settings the old tools took, as verb fields. */
import { describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { photoshopText } from '@editmamei/verbs/families/text/photoshop.ts';
import { photoshopRetouch } from '@editmamei/verbs/families/retouch/photoshop.ts';
import { gimpRetouch } from '@editmamei/verbs/families/retouch/gimp.ts';
import { convertCall } from '@editmamei/verbs/convert.ts';
import { OLD_FIELDS, oldValueHome } from '@editmamei/verbs/old-values.ts';
import type { AdapterBindings, BindContext, Binding, EditorId } from '@editmamei/verbs/types.ts';

type Args = Record<string, unknown>;

const ops = (b: AdapterBindings, verb: string) => b[verb] as Record<string, Binding>;
const conv = (tool: string, a: Args) =>
  convertCall(tool, a) as unknown as { exact: boolean; verb?: string; args: Args };

function harness(editor: EditorId, script: unknown = {}) {
  const calls: { tool: string; args: Args }[] = [];
  const scripts: string[] = [];
  const ctx: BindContext = {
    doc: { editor, id: '1' },
    invoke: async (tool, args): Promise<ToolResult> => {
      calls.push({ tool, args });
      return { content: [], structuredContent: {} };
    },
    has: () => true,
    executeScript: async (body) => {
      scripts.push(body);
      return script;
    },
  };
  return { calls, scripts, ctx };
}

const points = [
  [10, 10],
  [90, 40],
];

describe('paint brush preset', () => {
  it('Photoshop selects the preset before stroking', async () => {
    const h = harness('photoshop');
    await ops(photoshopText, 'paint').brush.run(
      {
        tool: 'brush',
        points,
        size_px: 20,
        brush: 'Soft Round',
        hardness: 30,
        opacity: 50,
        flow: 40,
      },
      h.ctx
    );
    expect(h.calls.find((c) => c.tool === 'ps_apply_brush_stroke')!.args).toMatchObject({
      brush_preset: 'Soft Round',
      hardness_pct: 30,
      opacity_pct: 50,
      flow_pct: 40,
    });
  });

  it('old calls carry every setting', () => {
    expect(
      conv('ps_apply_brush_stroke', {
        tool: 'brush',
        path: [
          { x: 10, y: 10 },
          { x: 90, y: 40 },
        ],
        brush_size: 20,
        brush_preset: 'Soft Round',
        hardness_pct: 30,
        opacity_pct: 50,
        flow_pct: 40,
        foreground_color: { red: 255, green: 0, blue: 0 },
        apply_to_active_layer: true,
      })
    ).toMatchObject({
      exact: true,
      verb: 'paint',
      args: {
        tool: 'brush',
        points,
        size_px: 20,
        brush: 'Soft Round',
        hardness: 30,
        opacity: 50,
        flow: 40,
        color: '#ff0000',
        in_place: true,
      },
    });
  });

  it('are in the ledger', () => {
    for (const [old, field] of [
      ['path', 'points'],
      ['hardness_pct', 'hardness'],
      ['opacity_pct', 'opacity'],
      ['flow_pct', 'flow'],
      ['foreground_color', 'color'],
      ['brush_preset', 'brush'],
      ['apply_to_active_layer', 'in_place'],
    ]) {
      expect(OLD_FIELDS[`ps_apply_brush_stroke.${old}`], old).toMatchObject({ field });
    }
  });
});

describe('heal and clone strokes', () => {
  const stroke = {
    points,
    offset_px: [5, -5],
    size_px: 20,
    opacity: 70,
    flow: 60,
    brush: 'Hard Round',
  };

  it('Photoshop passes opacity, flow and the preset to the stroke', async () => {
    const h = harness('photoshop');
    await ops(photoshopRetouch, 'retouch').clone.run({ op: 'clone', ...stroke }, h.ctx);
    expect(h.calls.find((c) => c.tool === 'ps_apply_brush_stroke')!.args).toMatchObject({
      tool: 'clone_stamp',
      opacity_pct: 70,
      flow_pct: 60,
      brush_preset: 'Hard Round',
    });
  });

  it('GIMP says they are not available through Editmamei yet', async () => {
    const h = harness('gimp');
    await expect(
      ops(gimpRetouch, 'retouch').heal.run({ op: 'heal', ...stroke }, h.ctx)
    ).rejects.toMatchObject({
      code: 'unsupported_field',
      extra: { fields: ['opacity', 'flow', 'brush'] },
      message: expect.stringContaining('isn’t available through Editmamei yet'),
    });
    expect(h.calls).toEqual([]);
  });

  it('old healing and clone strokes become retouch heal and clone, the source as an offset', () => {
    const old = {
      path: [
        { x: 100, y: 100 },
        { x: 140, y: 120 },
      ],
      brush_size: 24,
      source_point: { x: 160, y: 90 },
      hardness_pct: 50,
      opacity_pct: 80,
      flow_pct: 90,
      brush_preset: 'Soft Round',
      apply_to_active_layer: false,
    };
    expect(conv('ps_apply_brush_stroke', { tool: 'healing_brush', ...old })).toMatchObject({
      exact: true,
      verb: 'retouch',
      args: {
        op: 'heal',
        points: [
          [100, 100],
          [140, 120],
        ],
        offset_px: [60, -10],
        size_px: 24,
        hardness_pct: 50,
        opacity: 80,
        flow: 90,
        brush: 'Soft Round',
        in_place: false,
      },
    });
    expect(conv('ps_apply_brush_stroke', { tool: 'clone_stamp', ...old }).args).toMatchObject({
      op: 'clone',
    });
    expect(
      conv('ps_apply_brush_stroke', {
        tool: 'clone_stamp',
        ...old,
        source_point: { x: 1, y: 1, layer_name: 'Other' },
      }).exact
    ).toBe(false);
    expect(oldValueHome('ps_apply_brush_stroke', { tool: 'healing_brush' }, 'tool')).toEqual({
      verb: 'retouch',
      op: 'heal',
    });
    expect(OLD_FIELDS['ps_apply_brush_stroke.source_point']).toMatchObject({
      field: 'offset_px',
    });
  });
});

describe('path settings', () => {
  const p = ops(photoshopText, 'path');

  it('to_selection and fill pass anti_alias, fill passes its blend mode', async () => {
    const h = harness('photoshop');
    await p.to_selection.run({ op: 'to_selection', path: 'A', anti_alias: false }, h.ctx);
    await p.fill.run(
      { op: 'fill', path: 'A', blend_mode: 'multiply', anti_alias: false, opacity: 60 },
      h.ctx
    );
    const sent = h.calls.filter((c) => c.tool === 'ps_path').map((c) => c.args);
    expect(sent[0]).toMatchObject({ op: 'load_as_selection', name: 'A', anti_alias: false });
    expect(sent[1]).toMatchObject({ op: 'fill', mode: 'multiply', anti_alias: false, opacity: 60 });
  });

  it('fill in_place paints the layer itself, with no layer made', async () => {
    const h = harness('photoshop');
    await p.fill.run({ op: 'fill', path: 'A', in_place: true }, h.ctx);
    expect(h.calls.map((c) => c.tool)).not.toContain('ps_create_layer');
    expect(h.calls.find((c) => c.tool === 'ps_path')!.args).toMatchObject({
      apply_to_active_layer: true,
    });
    const copy = harness('photoshop');
    await p.fill.run({ op: 'fill', path: 'A' }, copy.ctx);
    expect(copy.calls.map((c) => c.tool)).toContain('ps_create_layer');
  });

  it('stroke in_place paints the active layer; the default makes a layer', async () => {
    const inPlace = harness('photoshop', { layer: 'Base' });
    await p.stroke.run({ op: 'stroke', path: 'A', in_place: true }, inPlace.ctx);
    expect(inPlace.scripts.at(-1)).toContain('if(true){L=doc.activeLayer;}');
    const made = harness('photoshop', { layer: 'A stroke' });
    await p.stroke.run({ op: 'stroke', path: 'A' }, made.ctx);
    expect(made.scripts.at(-1)).toContain('if(false){L=doc.activeLayer;}');
  });

  it('stroke with another tool runs that tool and refuses a size or color', async () => {
    const h = harness('photoshop');
    await p.stroke.run({ op: 'stroke', path: 'A', tool: 'eraser', in_place: true }, h.ctx);
    expect(h.calls.find((c) => c.tool === 'ps_path')!.args).toEqual({
      op: 'stroke',
      name: 'A',
      tool: 'eraser',
      apply_to_active_layer: true,
    });
    await expect(
      p.stroke.run(
        { op: 'stroke', path: 'A', tool: 'eraser', size_px: 9 },
        harness('photoshop').ctx
      )
    ).rejects.toMatchObject({ code: 'bad_input' });
  });

  it('clip makes the saved path the clipping path, with flatness', async () => {
    const h = harness('photoshop');
    await p.clip.run({ op: 'clip', path: 'Outline', flatness: 2 }, h.ctx);
    expect(h.calls[0]).toEqual({
      tool: 'ps_path',
      args: { op: 'set_clipping', name: 'Outline', flatness: 2 },
    });
  });

  it('old calls convert', () => {
    expect(
      conv('ps_path', { op: 'load_as_selection', name: 'A', anti_alias: false, feather: 3 })
    ).toMatchObject({
      exact: true,
      args: { op: 'to_selection', path: 'A', anti_alias: false, feather_px: 3 },
    });
    expect(
      conv('ps_path', {
        op: 'fill',
        name: 'A',
        color: { red: 0, green: 128, blue: 0 },
        opacity: 70,
        mode: 'screen',
        anti_alias: false,
        apply_to_active_layer: true,
      })
    ).toMatchObject({
      exact: true,
      args: {
        op: 'fill',
        path: 'A',
        color: '#008000',
        opacity: 70,
        blend_mode: 'screen',
        anti_alias: false,
        in_place: true,
      },
    });
    expect(
      conv('ps_path', { op: 'stroke', name: 'A', tool: 'dodge', apply_to_active_layer: false })
    ).toMatchObject({
      exact: true,
      args: { op: 'stroke', path: 'A', tool: 'dodge', in_place: false },
    });
    // A plain brush stroke used the brush as it was set: current_brush.
    expect(conv('ps_path', { op: 'stroke', name: 'A' })).toMatchObject({
      exact: true,
      args: { op: 'stroke', path: 'A', current_brush: true },
    });
    expect(conv('ps_path', { op: 'set_clipping', name: 'A', flatness: 4 })).toMatchObject({
      exact: true,
      args: { op: 'clip', path: 'A', flatness: 4 },
    });
    expect(oldValueHome('ps_path', { op: 'set_clipping' }, 'op')).toEqual({
      verb: 'path',
      op: 'clip',
    });
    expect(OLD_FIELDS['ps_path.apply_to_active_layer']).toMatchObject({ field: 'in_place' });
    expect(OLD_FIELDS['ps_path.mode']).toMatchObject({ field: 'blend_mode' });
  });
});
