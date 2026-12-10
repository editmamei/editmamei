/** layer_style in GIMP: drop shadow, stroke and outer glow as editable filters. */
import { describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { gimpLayerStyle, gimpStyleArgs } from '@editmamei/verbs/families/layers/gimp-style.ts';
import { describeGimpFilter } from '@editmamei/verbs/families/core/gimp-read.ts';
import { convertCall } from '@editmamei/verbs/convert.ts';
import { OLD_FIELDS } from '@editmamei/verbs/old-values.ts';
import type { BindContext } from '@editmamei/verbs/types.ts';

type Args = Record<string, unknown>;

const conv = (tool: string, a: Args) =>
  convertCall(tool, a) as unknown as { exact: boolean; verb?: string; args: Args };

/** A GIMP with `filters` on the image; records every call. */
function gimp(filters: Args[] = []) {
  const calls: { tool: string; args: Args }[] = [];
  const ctx: BindContext = {
    doc: { editor: 'gimp', id: '2' },
    invoke: async (tool, args): Promise<ToolResult> => {
      calls.push({ tool, args });
      const structuredContent =
        tool === 'gimp_filter' && args.op === 'list' ? { filters } : { filter_id: 9 };
      return { content: [], structuredContent };
    },
    has: () => true,
    executeScript: async () => ({}),
  };
  return { calls, ctx };
}

const shadow = (params: Args): Args => ({
  filter_id: 4,
  layer: 'Title',
  source: 'editmamei',
  type: 'drop_shadow',
  params,
});

describe('GIMP layer_style mapping onto Photoshop’s scale', () => {
  it('a shadow’s distance and light angle become the offset, so 90 degrees falls below', () => {
    expect(
      gimpStyleArgs('drop_shadow', { distance_px: 10, angle_degrees: 90, size_px: 15, opacity: 40 })
    ).toEqual({
      type: 'drop_shadow',
      offset_x: 0,
      offset_y: 10,
      // GIMP's radius is a standard deviation: a third of Photoshop's size.
      radius: 5,
      opacity: 0.4,
    });
    // Photoshop's own default light, 120 degrees, casts to the lower right.
    const lower = gimpStyleArgs('drop_shadow', { distance_px: 10, angle_degrees: 120 });
    expect(Number(lower.offset_x)).toBeCloseTo(5, 1);
    expect(Number(lower.offset_y)).toBeCloseTo(8.66, 1);
    // Left out, a new shadow takes the verb's defaults: 8 px, from above, 12 px, 50 percent.
    expect(gimpStyleArgs('drop_shadow', {})).toEqual({
      type: 'drop_shadow',
      offset_x: 0,
      offset_y: 8,
      radius: 4,
      opacity: 0.5,
    });
  });

  it('a stroke takes size_px and color; an outer glow’s spread is a share of its size', () => {
    expect(gimpStyleArgs('stroke', { size_px: 5, color: '#ff0000' })).toEqual({
      type: 'outline',
      width: 5,
      color: '#ff0000',
    });
    expect(gimpStyleArgs('stroke', {})).toEqual({ type: 'outline', width: 3, color: '#000000' });
    expect(gimpStyleArgs('outer_glow', { size_px: 30, spread_percent: 50, opacity: 80 })).toEqual({
      type: 'outer_glow',
      radius: 10,
      spread: 15,
      color: '#ffffff',
      opacity: 0.8,
    });
  });

  it('refuses what the filter can’t do, saying so', () => {
    for (const [style, a] of [
      ['drop_shadow', { color: '#ff0000' }],
      ['drop_shadow', { spread_percent: 10 }],
      ['stroke', { position: 'inside' }],
      ['stroke', { opacity: 50 }],
      ['inner_shadow', {}],
      ['inner_glow', {}],
      ['color_overlay', {}],
    ] as [string, Args][]) {
      expect(() => gimpStyleArgs(style, a), style).toThrowError(
        /isn’t available through Editmamei yet/
      );
    }
    // Out of the filter's range: a plain bad_input.
    expect(() => gimpStyleArgs('stroke', { size_px: 80 })).toThrowError(/1 to 50/);
    expect(() => gimpStyleArgs('drop_shadow', { distance_px: 900 })).toThrowError(/0 to 500/);
    expect(() => gimpStyleArgs('stroke', { distance_px: 4 })).toThrowError(/no distance_px/);
  });
});

describe('GIMP layer_style ops', () => {
  it('add makes the filter, says it is an editable filter, and replaces one it already has', async () => {
    const h = gimp([shadow({ offset_x: 0, offset_y: 8, radius: 12, opacity: 0.5 })]);
    const r = await gimpLayerStyle.add.run(
      { op: 'add', layer: 'Title', style: 'drop_shadow', distance_px: 20 },
      h.ctx
    );
    expect(h.calls.map((c) => `${c.tool}:${String(c.args.op ?? c.args.type)}`)).toEqual([
      'gimp_filter:list',
      'gimp_filter:delete',
      'gimp_add_effect:drop_shadow',
    ]);
    expect(h.calls[2].args).toMatchObject({ layer: 'Title', offset_y: 20 });
    expect(JSON.stringify(r.content)).toContain('editable filter');
    expect(r.structuredContent).toMatchObject({ applied_as: 'filter', replaced: true });
  });

  it('GIMP does not say which layer is selected: layer is needed', async () => {
    const h = gimp();
    await expect(
      gimpLayerStyle.add.run({ op: 'add', style: 'stroke' }, h.ctx)
    ).rejects.toMatchObject({ code: 'unsupported_field' });
  });

  it('set re-tunes the filter in place, keeping what is left out', async () => {
    const h = gimp([shadow({ offset_x: 0, offset_y: 10, radius: 12, opacity: 0.5 })]);
    await gimpLayerStyle.set.run(
      { op: 'set', layer: 'Title', style: 'drop_shadow', opacity: 80 },
      h.ctx
    );
    const sent = h.calls.at(-1)!;
    expect(sent.tool).toBe('gimp_add_effect');
    expect(sent.args).toEqual({ image: 2, filter_id: 4, type: 'drop_shadow', opacity: 0.8 });
  });

  it('set of the distance keeps the angle it had', async () => {
    const h = gimp([shadow({ offset_x: -5, offset_y: 8.66, radius: 12, opacity: 0.5 })]);
    await gimpLayerStyle.set.run(
      { op: 'set', layer: 'Title', style: 'drop_shadow', distance_px: 20 },
      h.ctx
    );
    const a = h.calls.at(-1)!.args;
    expect(Number(a.offset_x)).toBeCloseTo(-10, 0);
    expect(Number(a.offset_y)).toBeCloseTo(17.3, 0);
  });

  it('set of an outer glow’s size keeps its share of spread', async () => {
    const h = gimp([
      { ...shadow({ radius: 20, spread: 10, opacity: 0.5, color: '#ffffff' }), type: 'outer_glow' },
    ]);
    await gimpLayerStyle.set.run(
      { op: 'set', layer: 'Title', style: 'outer_glow', size_px: 90 },
      h.ctx
    );
    expect(h.calls.at(-1)!.args).toMatchObject({ radius: 30, spread: 15 });
  });

  it('remove and clear delete the layer’s style filters only', async () => {
    const other = { ...shadow({}), filter_id: 7, layer: 'Other' };
    const foreign = { ...shadow({}), filter_id: 8, source: 'gimp' };
    const h = gimp([shadow({}), other, foreign]);
    await gimpLayerStyle.clear.run({ op: 'clear', layer: 'Title' }, h.ctx);
    expect(h.calls.filter((c) => c.args.op === 'delete').map((c) => c.args.filter_id)).toEqual([4]);
    const g = gimp([shadow({})]);
    await gimpLayerStyle.remove.run({ op: 'remove', layer: 'Title', style: 'drop_shadow' }, g.ctx);
    expect(g.calls.at(-1)!.args).toMatchObject({ op: 'delete', filter_id: 4 });
    await expect(
      gimpLayerStyle.remove.run({ op: 'remove', layer: 'Title', style: 'stroke' }, g.ctx)
    ).rejects.toMatchObject({ code: 'bad_input' });
  });

  it('list reads each filter back in the verb’s own fields', async () => {
    const h = gimp([
      shadow({ offset_x: 5, offset_y: 8.66, radius: 12, opacity: 0.5 }),
      { ...shadow({ width: 4, color: '#112233' }), filter_id: 5, type: 'outline' },
      {
        ...shadow({ radius: 20, spread: 10, opacity: 0.75, color: '#ffffff' }),
        filter_id: 6,
        type: 'outer_glow',
      },
    ]);
    const r = await gimpLayerStyle.list.run({ op: 'list', layer: 'Title' }, h.ctx);
    const styles = (r.structuredContent as { styles: Args[] }).styles;
    expect(styles[0]).toMatchObject({
      style: 'drop_shadow',
      size_px: 36,
      opacity: 50,
      angle_degrees: 120,
    });
    expect(Number(styles[0].distance_px)).toBeCloseTo(10, 1);
    expect(styles[1]).toMatchObject({
      style: 'stroke',
      size_px: 4,
      color: '#112233',
      position: 'outside',
    });
    expect(styles[2]).toMatchObject({
      style: 'outer_glow',
      size_px: 60,
      spread_percent: 16.7,
      opacity: 75,
    });
  });

  it('manage_filters-style read-back of a shadow now carries its settings', () => {
    const d = describeGimpFilter({
      ...shadow({ offset_x: 0, offset_y: 8, radius: 12, opacity: 0.5 }),
    });
    expect(d).toMatchObject({ verb: 'layer_style', type: 'drop_shadow' });
    expect(d.settings).toMatchObject({ distance_px: 8, angle_degrees: 90, size_px: 36 });
  });
});

describe('old gimp_add_effect shadow, outline and glow settings', () => {
  it('a drop shadow becomes a distance and light angle, with the old defaults filled in', () => {
    expect(
      conv('gimp_add_effect', {
        image: 2,
        type: 'drop_shadow',
        layer: 'Title',
        offset_x: 10,
        offset_y: 10,
        radius: 6,
        opacity: 0.4,
      })
    ).toMatchObject({
      exact: true,
      verb: 'layer_style',
      args: {
        op: 'add',
        style: 'drop_shadow',
        layer: 'Title',
        size_px: 18,
        opacity: 40,
        angle_degrees: 135,
      },
    });
    const d = conv('gimp_add_effect', { image: 2, type: 'drop_shadow', layer: 'Title' }).args;
    expect(d).toMatchObject({ size_px: 30, opacity: 50 });
    expect(Number(d.distance_px)).toBeCloseTo(28.284, 2);
  });

  it('an outline becomes a stroke, a glow keeps its spread as a share of its size', () => {
    expect(
      conv('gimp_add_effect', { image: 2, type: 'outline', layer: 'T', width: 6, color: '#ffffff' })
    ).toMatchObject({ exact: true, args: { style: 'stroke', size_px: 6, color: '#ffffff' } });
    expect(
      conv('gimp_add_effect', { image: 2, type: 'outer_glow', layer: 'T', radius: 40, spread: 30 })
    ).toMatchObject({
      exact: true,
      args: {
        style: 'outer_glow',
        size_px: 120,
        spread_percent: 25,
        opacity: 75,
        color: '#ffffff',
      },
    });
  });

  it('calls with no layer, a mask or a re-edit stay old', () => {
    expect(conv('gimp_add_effect', { image: 2, type: 'outline' }).exact).toBe(false);
    expect(
      conv('gimp_add_effect', { image: 2, type: 'outline', layer: 'T', mask: 'S' }).exact
    ).toBe(false);
    expect(
      conv('gimp_add_effect', { image: 2, type: 'drop_shadow', layer: 'T', filter_id: 3 }).exact
    ).toBe(false);
  });

  it('the five fields are in the ledger', () => {
    for (const [k, f] of [
      ['offset_x', 'distance_px'],
      ['offset_y', 'angle_degrees'],
      ['width', 'size_px'],
      ['spread', 'spread_percent'],
      ['color', 'color'],
    ]) {
      expect(OLD_FIELDS[`gimp_add_effect.${k}`], k).toMatchObject({
        verb: 'layer_style',
        field: f,
      });
    }
  });
});
