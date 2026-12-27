/**
 * Restored settings, second batch: place_image height_px, canvas_size offset, transform_image
 * expand, histogram selected_only, compare channels, max_px and include_previews.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { photoshopLayers } from '@editmamei/verbs/families/layers/photoshop.ts';
import { gimpLayers } from '@editmamei/verbs/families/layers/gimp.ts';
import { photoshopDocument } from '@editmamei/verbs/families/document/photoshop.ts';
import { gimpDocument } from '@editmamei/verbs/families/document/gimp.ts';
import { photoshopLook, measureScript } from '@editmamei/verbs/families/look/photoshop.ts';
import { gimpLook } from '@editmamei/verbs/families/look/gimp.ts';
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
  replies: { tool?: (tool: string, args: Args) => ToolResult | undefined; script?: unknown } = {}
) {
  const calls: { tool: string; args: Args }[] = [];
  const scripts: string[] = [];
  const ctx: BindContext = {
    doc: { editor, id },
    invoke: async (tool, args): Promise<ToolResult> => {
      calls.push({ tool, args });
      return replies.tool?.(tool, args) ?? { content: [] };
    },
    has: () => true,
    executeScript: async (body) => {
      scripts.push(body);
      return replies.script ?? {};
    },
  };
  return { calls, scripts, ctx };
}

const flat = (n: number) => Array.from({ length: 256 }, (_, i) => (i === 100 ? n : 0));
const READ = { luminance: flat(10), red: flat(10), green: flat(10), blue: flat(10) };

afterEach(() => resetGimpSelections());

describe('place_image height_px', () => {
  const placed = { layerBounds: { width: 200, height: 100 }, layerName: 'L' };

  it('Photoshop scales evenly by one side and stretches by both', async () => {
    const run = async (a: Args) => {
      const h = harness('photoshop', '1', {
        tool: (t) =>
          t === 'ps_place_image' ? { content: [], structuredContent: placed } : undefined,
      });
      await ops(photoshopLayers, 'place_image').default.run({ file_path: 'C:/a.png', ...a }, h.ctx);
      return h.calls.filter((c) => c.tool === 'ps_transform_layer' && c.args.op === 'scale')[0]
        .args;
    };
    expect(await run({ height_px: 50 })).toEqual({ op: 'scale', scale_percent: 50 });
    expect(await run({ width_px: 400, height_px: 50 })).toEqual({
      op: 'scale',
      scale_x_percent: 200,
      scale_y_percent: 50,
    });
  });

  it('GIMP passes the height to the old tool, and both refuse a scale with sizes', async () => {
    const h = harness('gimp', '3', {
      tool: () => ({ content: [], structuredContent: { name: 'L', layer_id: 5 } }),
    });
    await ops(gimpLayers, 'place_image').default.run(
      { file_path: 'C:/a.png', width_px: 300, height_px: 120 },
      h.ctx
    );
    expect(h.calls[0].args).toMatchObject({ width: 300, height: 120 });
    for (const [b, e] of [
      [gimpLayers, 'gimp'],
      [photoshopLayers, 'photoshop'],
    ] as const) {
      await expect(
        ops(b, 'place_image').default.run(
          { file_path: 'C:/a.png', height_px: 5, scale_percent: 50 },
          harness(e).ctx
        )
      ).rejects.toMatchObject({ code: 'bad_input' });
    }
  });

  it('old GIMP calls convert', () => {
    expect(
      conv('gimp_place_image', { image: 2, file_path: 'C:/a.png', width: 300, height: 120 })
    ).toMatchObject({ exact: true, args: { width_px: 300, height_px: 120 } });
  });
});

describe('canvas_size offset', () => {
  it('GIMP sends the offset, and refuses it together with anchor', async () => {
    const h = harness('gimp', '3');
    await ops(gimpDocument, 'canvas_size').default.run(
      { width: 500, height: 400, offset: [20, 30] },
      h.ctx
    );
    expect(h.calls[0].args).toMatchObject({ offset_x: 20, offset_y: 30 });
    expect(h.calls[0].args).not.toHaveProperty('anchor');
    await expect(
      ops(gimpDocument, 'canvas_size').default.run(
        { width: 500, height: 400, offset: [1, 1], anchor: 'center' },
        h.ctx
      )
    ).rejects.toMatchObject({ code: 'bad_input' });
  });

  it('Photoshop refuses it before running anything', async () => {
    const h = harness('photoshop');
    await expect(
      ops(photoshopDocument, 'canvas_size').default.run(
        { width: 500, height: 400, offset: [20, 30] },
        h.ctx
      )
    ).rejects.toMatchObject({ code: 'unsupported_field', extra: { fields: ['offset'] } });
    expect(h.scripts).toEqual([]);
  });

  it('old calls convert, offsets only as a pair without anchor', () => {
    expect(
      conv('gimp_canvas', { image: 2, width: 500, height: 400, offset_x: 20, offset_y: 30 })
    ).toMatchObject({ exact: true, args: { offset: [20, 30] } });
    expect(conv('gimp_canvas', { image: 2, width: 500, height: 400, offset_x: 20 }).exact).toBe(
      false
    );
    expect(OLD_FIELDS['gimp_canvas.offset_x']).toMatchObject({ field: 'offset' });
  });
});

describe('transform_image expand', () => {
  it('GIMP grows the canvas unless told not to', async () => {
    const h = harness('gimp', '3');
    const rotate = ops(gimpDocument, 'transform_image').rotate;
    await rotate.run({ op: 'rotate', angle_degrees: 5 }, h.ctx);
    await rotate.run({ op: 'rotate', angle_degrees: 5, expand: false }, h.ctx);
    expect(h.calls[0].args.expand).toBe(true);
    expect(h.calls[1].args.expand).toBe(false);
  });

  it('Photoshop refuses false and takes true', async () => {
    const h = harness('photoshop', '1', { script: { width: 1, height: 1 } });
    const rotate = ops(photoshopDocument, 'transform_image').rotate;
    await expect(
      rotate.run({ op: 'rotate', angle_degrees: 5, expand: false }, h.ctx)
    ).rejects.toMatchObject({ code: 'unsupported_field' });
    expect(h.calls).toEqual([]);
    await rotate.run({ op: 'rotate', angle_degrees: 5, expand: true }, h.ctx);
    expect(h.calls[0].tool).toBe('ps_transform_canvas');
  });

  it('old GIMP calls keep their canvas size unless they expanded', () => {
    expect(
      conv('gimp_transform_canvas', { image: 2, op: 'rotate', degrees: 3, expand: true }).args
    ).toEqual({ document: 'gimp:2', op: 'rotate', angle_degrees: 3 });
    expect(conv('gimp_transform_canvas', { image: 2, op: 'rotate', degrees: 3 })).toMatchObject({
      exact: true,
      args: { op: 'rotate', angle_degrees: 3, expand: false },
    });
  });
});

describe('get_histogram selected_only', () => {
  it('GIMP measures through the current selection channel, and needs one', async () => {
    const h = harness('gimp', '5', {
      tool: () => ({ content: [], structuredContent: { channels: READ } }),
    });
    await expect(
      ops(gimpLook, 'get_histogram').default.run({ selected_only: true }, h.ctx)
    ).rejects.toMatchObject({ code: 'bad_input' });
    setGimpSelection('5', 'editmamei-selection-a');
    await ops(gimpLook, 'get_histogram').default.run({ selected_only: true }, h.ctx);
    expect(h.calls[0].args).toMatchObject({ mask: 'editmamei-selection-a', exact: true });
    await ops(gimpLook, 'get_histogram').default.run({}, h.ctx);
    expect(h.calls[1].args).not.toHaveProperty('mask');
  });

  it('Photoshop keeps the copy’s selection, and a region narrows it', async () => {
    expect(measureScript([undefined])).toContain('var SEL=false');
    const s = measureScript([{ x: 1, y: 2, width: 3, height: 4 }], true);
    expect(s).toContain('var SEL=true');
    expect(s).toContain('SEL?SelectionType.INTERSECT');
    expect(s).toContain('Nothing is selected');
    const h = harness('photoshop', '1', { script: { result: { reads: [READ] } } });
    await ops(photoshopLook, 'get_histogram').default.run({ selected_only: true }, h.ctx);
    expect(h.scripts[0]).toContain('var SEL=true');
  });

  it('is in the ledger for the old mask', () => {
    expect(OLD_FIELDS['gimp_get_histogram.mask']).toMatchObject({ field: 'selected_only' });
  });
});

describe('compare channels, max_px and include_previews', () => {
  const side = { luminance: { bins: flat(10) }, red: { bins: flat(10) } };

  it('GIMP asks for and reports only the chosen channels', async () => {
    const h = harness('gimp', '3', {
      tool: () => ({
        content: [],
        structuredContent: { region_a: side, region_b: side, before: side, after: side },
      }),
    });
    const r = await ops(gimpLook, 'compare').regions.run(
      {
        op: 'regions',
        a: { x: 0, y: 0, width: 5, height: 5 },
        b: { x: 5, y: 0, width: 5, height: 5 },
        channels: ['luminance', 'red'],
      },
      h.ctx
    );
    expect(h.calls[0].args.channels).toEqual(['luminance', 'red']);
    expect(Object.keys((r.structuredContent as { a: { channels: object } }).a.channels)).toEqual([
      'luminance',
      'red',
    ]);
  });

  it('GIMP before_after sizes the render and hands back the previews', async () => {
    const image = { type: 'image' as const, data: 'AA==', mimeType: 'image/jpeg' };
    const h = harness('gimp', '3', {
      tool: () => ({
        content: [image, image],
        structuredContent: { before: side, after: side },
      }),
    });
    const r = await ops(gimpLook, 'compare').before_after.run(
      { op: 'before_after', channels: ['luminance', 'red'], max_px: 600, include_previews: true },
      h.ctx
    );
    expect(h.calls[0].args).toMatchObject({ max_px: 1024, include_previews: true });
    expect(r.content?.filter((c) => c.type === 'image')).toHaveLength(2);
  });

  it('Photoshop reports only the chosen channels of two regions', async () => {
    const h = harness('photoshop', '1', { script: { reads: [READ, READ] } });
    const r = await ops(photoshopLook, 'compare').regions.run(
      {
        op: 'regions',
        a: { x: 0, y: 0, width: 5, height: 5 },
        b: { x: 5, y: 0, width: 5, height: 5 },
        channels: ['red'],
      },
      h.ctx
    );
    expect(Object.keys((r.structuredContent as { a: { channels: object } }).a.channels)).toEqual([
      'red',
    ]);
  });

  it('old GIMP calls carry them', () => {
    expect(
      conv('gimp_compare', {
        image: 2,
        mode: 'before_after',
        channels: ['red'],
        max_px: 512,
        include_previews: true,
      })
    ).toMatchObject({
      exact: true,
      args: { op: 'before_after', channels: ['red'], max_px: 512, include_previews: true },
    });
    expect(
      conv('gimp_compare', {
        image: 2,
        mode: 'regions',
        channels: ['red'],
        region_a: { x: 0, y: 0, width: 1, height: 1 },
        region_b: { x: 1, y: 0, width: 1, height: 1 },
      }).args
    ).toMatchObject({ op: 'regions', channels: ['red'] });
    expect(OLD_FIELDS['gimp_compare.region_a']).toMatchObject({ field: 'a' });
  });
});

describe('transform_layer move fields of the old GIMP tool', () => {
  it('are in the ledger and convert', () => {
    expect(OLD_FIELDS['gimp_transform_layer.delta']).toMatchObject({ field: 'by' });
    expect(OLD_FIELDS['gimp_transform_layer.absolute']).toMatchObject({ field: 'to' });
    expect(OLD_FIELDS['gimp_transform_layer.center_on']).toMatchObject({ field: 'to' });
    expect(
      conv('gimp_transform_layer', { image: 2, op: 'move', center_on: { x: 5, y: 6 } }).args
    ).toMatchObject({ op: 'move', to: [5, 6], anchor: 'center' });
  });
});
