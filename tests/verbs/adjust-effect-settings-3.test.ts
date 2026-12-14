/**
 * add_effect halftone angles, emboss height, contour level and tile count; fill group; and the old
 * ps_filter fields that only rename (as_smart_filter, enabled, index).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { photoshopAdjust } from '@editmamei/verbs/families/adjust/photoshop.ts';
import { gimpAdjust } from '@editmamei/verbs/families/adjust/gimp.ts';
import { PS_FILTER_CODECS } from '@editmamei/verbs/families/adjust/ps-filters.ts';
import { addEffect, fill } from '@editmamei/verbs/families/adjust/spec.ts';
import { checkVerbArgs } from '@editmamei/verbs/check-args.ts';
import { convertCall } from '@editmamei/verbs/convert.ts';
import type { PsDesc } from '@editmamei/verbs/adapters/ps-descriptor.ts';
import type { BindContext, Binding, EditorId } from '@editmamei/verbs/types.ts';

type Args = Record<string, unknown>;

const RAW = JSON.parse(
  readFileSync(new URL('../fixtures/ps-filter-trees.json', import.meta.url), 'utf8')
) as Record<string, { settings?: PsDesc }> & { _size: { width: number; height: number } };

function harness(editor: EditorId, replies: Record<string, Args> = {}, scripts: unknown[] = []) {
  const calls: { tool: string; args: Args }[] = [];
  const ctx: BindContext = {
    doc: { editor, id: '1' },
    has: () => true,
    invoke: async (tool, args): Promise<ToolResult> => {
      calls.push({ tool, args });
      return { content: [], structuredContent: replies[tool] ?? {} };
    },
    executeScript: async (body) => {
      calls.push({ tool: 'script', args: { body } });
      return scripts.length ? scripts.shift() : {};
    },
  };
  return { calls, ctx };
}

const run = (b: Binding | undefined, args: Args, ctx: BindContext) => b!.run(args, ctx);
const fx = photoshopAdjust.add_effect!;
const filterArgs = (calls: { tool: string; args: Args }[]) =>
  calls.find((c) => c.tool === 'ps_filter')!.args;
const size = RAW._size;

describe('halftone angles, relief height, contour level, tile count', () => {
  const cases: [string, Args, Args][] = [
    [
      'pixelate',
      { type: 'pixelate', style: 'color_halftone', screen_angles_degrees: [10, 20, 30, 40] },
      { mode: 'color_halftone', angle_1: 10, angle_2: 20, angle_3: 30, angle_4: 40 },
    ],
    [
      'stylize',
      { type: 'stylize', style: 'emboss', relief_height_px: 9 },
      { mode: 'emboss', height: 9 },
    ],
    [
      'stylize',
      { type: 'stylize', style: 'trace_contour', contour_level: 200 },
      { mode: 'trace_contour', level: 200 },
    ],
    ['stylize', { type: 'stylize', style: 'tiles', tile_count: 25 }, { mode: 'tiles', number: 25 }],
  ];

  it.each(cases)('%s settings go to ps_filter by their old names', async (t, a, want) => {
    expect(() => checkVerbArgs(addEffect, t, a)).not.toThrow();
    const { calls, ctx } = harness('photoshop');
    await run(fx[t], a, ctx);
    expect(filterArgs(calls)).toMatchObject(want);
  });

  it('refuse each on a style that does not use it, and four angles only', async () => {
    const { ctx } = harness('photoshop');
    for (const [a, field] of [
      [
        { type: 'pixelate', style: 'mosaic', screen_angles_degrees: [1, 2, 3, 4] },
        'screen_angles_degrees',
      ],
      [{ type: 'stylize', style: 'wind', relief_height_px: 4 }, 'relief_height_px'],
      [{ type: 'stylize', style: 'emboss', contour_level: 4 }, 'contour_level'],
      [{ type: 'stylize', style: 'emboss', tile_count: 4 }, 'tile_count'],
    ] as [Args, string][]) {
      await expect(run(fx[String(a.type)], a, ctx)).rejects.toMatchObject({
        code: 'bad_input',
        extra: { fields: [field] },
      });
    }
    expect(() =>
      checkVerbArgs(addEffect, 'pixelate', {
        type: 'pixelate',
        style: 'color_halftone',
        screen_angles_degrees: [1, 2, 3],
      })
    ).toThrow();
  });

  it('convert from the old call, the angles left out keeping their defaults', () => {
    const conv = (a: Args) => {
      const c = convertCall('ps_filter', { apply_to_active_layer: true, ...a });
      return c.exact ? c.args : undefined;
    };
    expect(conv({ type: 'pixelate', mode: 'color_halftone', angle_2: 100 })).toMatchObject({
      screen_angles_degrees: [108, 100, 90, 45],
    });
    expect(conv({ type: 'stylize', mode: 'emboss', height: 7 })).toMatchObject({
      relief_height_px: 7,
    });
    expect(conv({ type: 'stylize', mode: 'trace_contour', level: 90 })).toMatchObject({
      contour_level: 90,
    });
    expect(conv({ type: 'stylize', mode: 'tiles', number: 12 })).toMatchObject({ tile_count: 12 });
  });

  it('read back and re-tune from the captured trees', () => {
    const h = PS_FILTER_CODECS.colorHalftone;
    expect(h.read(RAW.pixelate_color_halftone.settings!, size)).toMatchObject({
      cell_size_px: 8,
      screen_angles_degrees: [108, 162, 90, 45],
    });
    const next = h.apply(
      RAW.pixelate_color_halftone.settings!,
      { screen_angles_degrees: [1, 2, 3, 4] },
      size
    );
    expect(h.read(next, size).screen_angles_degrees).toEqual([1, 2, 3, 4]);
    expect(PS_FILTER_CODECS.emboss.read(RAW.stylize_emboss.settings!, size)).toMatchObject({
      relief_height_px: 3,
    });
    expect(
      PS_FILTER_CODECS.traceContour.read(RAW.stylize_trace_contour.settings!, size)
    ).toMatchObject({
      contour_level: 128,
    });
    const tiles = PS_FILTER_CODECS.tiles;
    expect(
      tiles.read(tiles.apply(RAW.stylize_tiles.settings!, { tile_count: 30 }, size), size)
    ).toMatchObject({
      tile_count: 30,
    });
  });
});

describe('fill group', () => {
  const grad = {
    op: 'gradient_layer',
    stops: [
      { color: '#000000', at: 0 },
      { color: '#ffffff', at: 100 },
    ],
    group: 'Sky',
  };

  it('moves the new Photoshop layer into the group, at its top', async () => {
    expect(() => checkVerbArgs(fill, 'gradient_layer', grad)).not.toThrow();
    const { calls, ctx } = harness('photoshop', {}, [{ found: true }, { name: 'Gradient Fill 1' }]);
    await run(photoshopAdjust.fill!.gradient_layer, grad, ctx);
    expect(calls.at(-1)).toEqual({
      tool: 'ps_group',
      args: { op: 'add_layer', layer_name: 'Gradient Fill 1', group_name: 'Sky' },
    });
    const solid = harness('photoshop', {}, [{ found: true }, { name: 'Color Fill 1' }]);
    await run(
      photoshopAdjust.fill!.color_layer,
      { op: 'color_layer', color: '#336699', group: 'Sky' },
      solid.ctx
    );
    expect(solid.calls.at(-1)!.tool).toBe('ps_group');
  });

  it('in GIMP finds the group first, then moves the new layer into it', async () => {
    const { calls, ctx } = harness('gimp', {
      gimp_inspect: { layers: [{ layer_id: 7, name: 'Sky', is_group: true, children: [] }] },
      gimp_fill: { layer_id: 12, layer_name: 'Fill' },
    });
    await run(
      gimpAdjust.fill!.color_layer,
      { op: 'color_layer', color: '#336699', group: 'Sky' },
      ctx
    );
    expect(calls.map((c) => c.tool)).toEqual(['gimp_inspect', 'gimp_fill', 'gimp_layer']);
    expect(calls[2].args).toMatchObject({
      op: 'reorder',
      layer_id: 12,
      parent_group: 7,
      position: 0,
    });
  });

  it('in GIMP refuses a group that is not there, before making anything', async () => {
    const { calls, ctx } = harness('gimp', { gimp_inspect: { layers: [] } });
    await expect(
      run(gimpAdjust.fill!.color_layer, { op: 'color_layer', color: '#336699', group: 'Nope' }, ctx)
    ).rejects.toMatchObject({ code: 'bad_input', extra: { fields: ['group'] } });
    expect(calls.some((c) => c.tool === 'gimp_fill')).toBe(false);
  });
});

describe('old ps_filter fields that only rename', () => {
  it('as_smart_filter is smart, enabled is show or hide, index is filter_id', () => {
    expect(
      convertCall('ps_filter', {
        type: 'gaussian_blur',
        radius: 2,
        apply_to_active_layer: true,
        as_smart_filter: true,
      })
    ).toMatchObject({ args: { smart: true } });
    expect(
      convertCall('ps_filter', { op: 'set_visibility', index: 2, enabled: false })
    ).toMatchObject({
      args: { op: 'hide', filter_id: 2 },
    });
    expect(
      convertCall('ps_filter', { op: 'set_visibility', index: 2, enabled: true })
    ).toMatchObject({
      args: { op: 'show', filter_id: 2 },
    });
  });
});
