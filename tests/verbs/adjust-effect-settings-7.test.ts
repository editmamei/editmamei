/**
 * The monochrome channel mixer in both editors, manage_filters' one-filter list and multi-remove,
 * and a GIMP vignette re-tuned by one of feather and midpoint.
 */
import { describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { photoshopAdjust } from '@editmamei/verbs/families/adjust/photoshop.ts';
import { gimpAdjust } from '@editmamei/verbs/families/adjust/gimp.ts';
import { gimpCore } from '@editmamei/verbs/families/core/gimp.ts';
import { photoshopCore } from '@editmamei/verbs/families/core/photoshop.ts';
import { describeGimpFilter } from '@editmamei/verbs/families/core/gimp-read.ts';
import { strengthFor, vignetteShape } from '@editmamei/verbs/families/adjust/gimp-scales.ts';
import { convertCall } from '@editmamei/verbs/convert.ts';
import type { BindContext, Binding, EditorId } from '@editmamei/verbs/types.ts';

type Args = Record<string, unknown>;

function harness(editor: EditorId, replies: Record<string, Args> = {}) {
  const calls: { tool: string; args: Args }[] = [];
  const ctx: BindContext = {
    doc: { editor, id: '1' },
    has: () => true,
    invoke: async (tool, args): Promise<ToolResult> => {
      calls.push({ tool, args });
      return { content: [], structuredContent: replies[tool] ?? {} };
    },
    executeScript: async () => ({}),
  };
  return { calls, ctx };
}
const run = (b: Binding | undefined, args: Args, ctx: BindContext) => b!.run(args, ctx);
const mixer = (e: 'photoshop' | 'gimp') =>
  (e === 'gimp' ? gimpCore : photoshopCore).add_adjustment!.channel_mixer;

describe('monochrome channel mixer', () => {
  const a = { type: 'channel_mixer', monochrome: true, gray: { red: 30, green: 60, blue: 10 } };

  it('goes to GIMP’s mono mixer as fractions', async () => {
    const { calls, ctx } = harness('gimp');
    await run(mixer('gimp'), a, ctx);
    expect(calls.at(-1)).toMatchObject({
      tool: 'gimp_add_effect',
      args: {
        type: 'black_white',
        red_weight: 0.3,
        green_weight: 0.6,
        blue_weight: 0.1,
        preserve_luminosity: false,
      },
    });
  });

  it('scales the weights to 100 percent before either editor gets them', async () => {
    const b = { ...a, gray: { red: 60, green: 60, blue: 30 }, preserve_luminosity: true };
    const g = harness('gimp');
    await run(mixer('gimp'), b, g.ctx);
    expect(g.calls.at(-1)!.args).toMatchObject({
      red_weight: 0.4,
      green_weight: 0.4,
      blue_weight: 0.2,
    });
    const p = harness('photoshop');
    await run(mixer('photoshop'), b, p.ctx);
    expect(p.calls.at(-1)!.args).toMatchObject({
      cm_gray_from_r: 40,
      cm_gray_from_g: 40,
      cm_gray_from_b: 20,
    });
    await expect(
      run(
        mixer('gimp'),
        { ...a, gray: { red: 0, green: 0, blue: 0 }, preserve_luminosity: true },
        harness('gimp').ctx
      )
    ).rejects.toMatchObject({ code: 'bad_input' });
  });

  it('refuses what GIMP has no control for', async () => {
    await expect(
      run(mixer('gimp'), { type: 'channel_mixer', red: { red: 100 } }, harness('gimp').ctx)
    ).rejects.toMatchObject({ code: 'unsupported_field' });
    await expect(
      run(mixer('gimp'), { ...a, gray: { red: 30, constant: 10 } }, harness('gimp').ctx)
    ).rejects.toMatchObject({ code: 'unsupported_field', extra: { fields: ['gray'] } });
  });

  it('re-tunes in place with only the weights given, and reads back', async () => {
    const { calls, ctx } = harness('gimp');
    await run(
      mixer('gimp'),
      { type: 'channel_mixer', monochrome: true, edit: '4', gray: { green: 50 } },
      ctx
    );
    expect(calls.at(-1)).toEqual({
      tool: 'gimp_add_effect',
      args: { image: 1, filter_id: 4, type: 'black_white', green_weight: 0.5 },
    });
    const read = (name: string) =>
      describeGimpFilter({
        filter_id: 4,
        name,
        type: 'black_white',
        source: 'editmamei',
        params: { red_weight: 0.3, green_weight: 0.5, blue_weight: 0.2 },
      });
    expect(read('Channel Mixer')).toMatchObject({
      type: 'channel_mixer',
      settings: { monochrome: true, gray: { red: 30, green: 50, blue: 20 } },
    });
    expect(read('Black & White')).toMatchObject({ type: 'black_and_white' });
  });

  it('converts from the old call; weights default to a third', () => {
    expect(
      convertCall('gimp_add_effect', {
        image: 1,
        type: 'black_white',
        red_weight: 0.5,
        green_weight: 0.25,
        preserve_luminosity: true,
        name: 'Mono',
      })
    ).toMatchObject({
      verb: 'add_adjustment',
      args: {
        type: 'channel_mixer',
        monochrome: true,
        gray: { red: 50, green: 25, blue: 33.3 },
        preserve_luminosity: true,
        name: 'Mono',
      },
    });
    expect(
      convertCall('gimp_add_effect', { image: 1, type: 'black_white', red_weight: 4 }).exact
    ).toBe(false);
  });
});

describe('manage_filters list one and remove several', () => {
  const filters = [
    {
      filter_id: 3,
      layer: 'A',
      name: 'x',
      type: 'gaussian_blur',
      source: 'editmamei',
      params: { radius: 2 },
    },
    {
      filter_id: 5,
      layer: 'A',
      name: 'y',
      type: 'gaussian_blur',
      source: 'editmamei',
      params: { radius: 4 },
    },
  ];

  it('lists the one filter in GIMP, and refuses an id that is not there', async () => {
    const { ctx } = harness('gimp', { gimp_filter: { filters } });
    const r = await run(gimpAdjust.manage_filters!.list, { op: 'list', filter_id: 5 }, ctx);
    expect((r.structuredContent as Args).count).toBe(1);
    await expect(
      run(gimpAdjust.manage_filters!.list, { op: 'list', filter_id: 9 }, ctx)
    ).rejects.toMatchObject({
      code: 'bad_input',
    });
  });

  it('removes several at once in GIMP, one call', async () => {
    const { calls, ctx } = harness('gimp');
    await run(gimpAdjust.manage_filters!.remove, { op: 'remove', filter_ids: [3, 5] }, ctx);
    expect(calls).toEqual([
      { tool: 'gimp_filter', args: { image: 1, op: 'delete', filter_ids: [3, 5] } },
    ]);
    await expect(
      run(gimpAdjust.manage_filters!.remove, { op: 'remove', filter_id: 1, filter_ids: [3] }, ctx)
    ).rejects.toMatchObject({ code: 'bad_input' });
  });

  it('removes several in Photoshop from the top down', async () => {
    const { calls, ctx } = harness('photoshop');
    await run(photoshopAdjust.manage_filters!.remove, { op: 'remove', filter_ids: [1, 3, 2] }, ctx);
    expect(calls.filter((c) => c.tool === 'ps_filter').map((c) => c.args.index)).toEqual([3, 2, 1]);
  });

  it('convert from the old gimp_filter and gimp_inspect calls', () => {
    expect(
      convertCall('gimp_filter', { image: 1, op: 'delete', filter_ids: [3, 5] })
    ).toMatchObject({
      verb: 'manage_filters',
      args: { op: 'remove', filter_ids: [3, 5] },
    });
    expect(
      convertCall('gimp_filter', { image: 1, op: 'set_visibility', filter_id: 3, visible: false })
    ).toMatchObject({
      args: { op: 'hide', filter_id: 3 },
    });
    expect(convertCall('gimp_inspect', { image: 1, what: 'filter', filter_id: 5 })).toMatchObject({
      verb: 'manage_filters',
      args: { op: 'list', filter_id: 5 },
    });
    expect(convertCall('gimp_inspect', { image: 1, what: 'layers' }).exact).toBe(false);
  });
});

describe('GIMP vignette re-tuned by one of feather and midpoint', () => {
  const listed = (params: Args) => ({
    gimp_filter: { filters: [{ filter_id: 7, source: 'editmamei', type: 'vignette', params }] },
  });

  it('reads the other from the filter, since both set the shape', async () => {
    const made = { strength: strengthFor(40), ...vignetteShape(50, 80) };
    const { calls, ctx } = harness('gimp', listed(made));
    await run(gimpAdjust.add_effect!.vignette, { type: 'vignette', edit: 7, feather: 100 }, ctx);
    const sent = calls.find((c) => c.tool === 'gimp_add_effect')!.args;
    const want = vignetteShape(100, 80);
    expect(sent.softness).toBe(want.softness);
    expect(sent.gamma).toBeCloseTo(want.gamma, 2);
    expect(sent.radius).toBeCloseTo(want.radius, 2);
    expect(sent.strength).toBeUndefined();
  });

  it('leaves the shape alone for an amount alone, and gives no note', async () => {
    const { calls, ctx } = harness('gimp');
    const r = await run(
      gimpAdjust.add_effect!.vignette,
      { type: 'vignette', edit: 7, amount: 60 },
      ctx
    );
    expect(calls.map((c) => c.tool)).toEqual(['gimp_add_effect']);
    expect(calls[0].args).toMatchObject({ filter_id: 7, strength: strengthFor(60) });
    expect(calls[0].args.radius).toBeUndefined();
    expect((r.structuredContent as Args).note).toBeUndefined();
  });
});
