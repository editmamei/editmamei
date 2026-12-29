/**
 * The document and look families: what each binding sends its editor, the shared histogram
 * arithmetic and result shape, and the refusals each editor states.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { photoshopDocument } from '@editmamei/verbs/families/document/photoshop.ts';
import { gimpDocument } from '@editmamei/verbs/families/document/gimp.ts';
import { aspectFrame, parseAspect } from '@editmamei/verbs/families/document/shared.ts';
import { photoshopLook } from '@editmamei/verbs/families/look/photoshop.ts';
import { gimpLook } from '@editmamei/verbs/families/look/gimp.ts';
import { histogramResult } from '@editmamei/verbs/families/look/results.ts';
import { convertCall } from '@editmamei/verbs/convert.ts';
import {
  GIMP_LUMINANCE,
  PHOTOSHOP_LUMINANCE,
  channelStats,
  difference,
  statsOf,
} from '@editmamei/verbs/families/look/stats.ts';
import { resetGimpSelections, setGimpSelection } from '@editmamei/verbs/adapters/gimp-state.ts';
import type { BindContext, EditorId } from '@editmamei/verbs/types.ts';
import { answerSee, maskJpeg } from '../fixtures/ps-see.ts';

type Call = { tool: string; args: Record<string, unknown> };

/** A context that records calls; `reply` answers tools, `scripts` answers Photoshop scripts. */
function harness(
  editor: EditorId,
  id: string,
  reply: (tool: string, args: Record<string, unknown>) => ToolResult = () => ({
    content: [{ type: 'text', text: 'ok' }],
    structuredContent: {},
  }),
  scripts: unknown[] = []
) {
  const calls: Call[] = [];
  const bodies: string[] = [];
  const ctx: BindContext = {
    doc: { editor, id },
    has: () => true,
    invoke: async (tool, args) => {
      calls.push({ tool, args });
      return reply(tool, args);
    },
    executeScript: async (body) => {
      bodies.push(body);
      return scripts.shift();
    },
  };
  return { calls, bodies, ctx };
}

/** 256 counts with `n` pixels at each listed value. */
function bins(at: Record<number, number>): number[] {
  const b = new Array(256).fill(0);
  for (const [v, n] of Object.entries(at)) b[Number(v)] = n;
  return b;
}

const sc = (r: ToolResult) => r.structuredContent as Record<string, any>;

afterEach(() => resetGimpSelections());

describe('histogram stats', () => {
  it('works out mean, spread, percentiles and clipping from the 256 counts', () => {
    // 100 pixels: 2 at 0, 48 at 100, 48 at 200, 2 at 255.
    const s = channelStats(bins({ 0: 2, 100: 48, 200: 48, 255: 2 }));
    expect(s).toMatchObject({
      pixels: 100,
      mean: 149.1,
      median: 100,
      p1: 0,
      p5: 100,
      p95: 200,
      p99: 255,
      clipped_low_pct: 2,
      clipped_high_pct: 2,
    });
    expect(s.stdev).toBeGreaterThan(0);
  });

  it('refuses a reply with no pixels or the wrong length', () => {
    expect(() => channelStats(bins({}))).toThrow(/No pixels/);
    expect(() => channelStats([1, 2, 3])).toThrow(/256/);
  });

  it('gives b minus a, stat by stat', () => {
    const a = { luminance: channelStats(bins({ 100: 10 })) };
    const b = { luminance: channelStats(bins({ 120: 10 })) };
    expect(difference(a, b).luminance).toMatchObject({ mean: 20, median: 20, stdev: 0 });
  });
});

const READ = {
  luminance: bins({ 10: 5, 240: 5 }),
  red: bins({ 20: 10 }),
  green: bins({ 30: 10 }),
  blue: bins({ 40: 10 }),
};

describe('get_histogram', () => {
  it('reads a merged copy in Photoshop, touching neither the selection nor the document', async () => {
    const { calls, bodies, ctx } = harness('photoshop', '1', undefined, [
      { width: 10, height: 1, reads: [READ] },
    ]);
    const r = await photoshopLook.get_histogram!.default!.run(
      { channels: ['luminance', 'red'] },
      ctx
    );
    expect(calls).toEqual([]);
    expect(bodies[0]).toContain("duplicate('editmamei-measure',true)");
    expect(bodies[0]).toContain('DONOTSAVECHANGES');
    expect(bodies[0]).toContain('dup.selection');
    expect(bodies[0]).toContain('var SEL=false');
    expect(sc(r).luminance_weights).toEqual(PHOTOSHOP_LUMINANCE);
    expect(Object.keys(sc(r).channels)).toEqual(['luminance', 'red']);
    expect(sc(r).channels.luminance).toMatchObject({ mean: 125, median: 10, p99: 240 });
    expect(sc(r).bin_levels).toBe(8);
    expect(sc(r).channels.luminance.bins).toHaveLength(32);
    expect(sc(r).channels.luminance.bins[1]).toBe(5);
    expect(sc(r).channels.luminance.bins[30]).toBe(5);
    expect(sc(r).average_color).toBeUndefined();
  });

  it('gives every level when asked, and the average color of all three channels', async () => {
    const { ctx } = harness('photoshop', '1', undefined, [{ width: 10, height: 1, reads: [READ] }]);
    const r = await photoshopLook.get_histogram!.default!.run({ bins: 256 }, ctx);
    expect(sc(r).channels.luminance.bins).toEqual(READ.luminance);
    expect(sc(r).bin_levels).toBe(1);
    expect(sc(r).average_color).toBe('#141e28');
  });

  it('gives the same keys in GIMP, read at full resolution, naming its own weights', async () => {
    const { calls, ctx } = harness('gimp', '4', () => ({
      content: [],
      structuredContent: { channels: { luminance: { bins: READ.luminance }, red: READ.red } },
    }));
    const r = await gimpLook.get_histogram!.default!.run(
      { channels: ['luminance', 'red'], region: { x: 0, y: 0, width: 5, height: 2 } },
      ctx
    );
    expect(calls).toEqual([
      {
        tool: 'gimp_get_histogram',
        args: {
          image: 4,
          channels: ['luminance', 'red'],
          exact: true,
          region: { x: 0, y: 0, width: 5, height: 2 },
        },
      },
    ]);
    expect(sc(r).luminance_weights).toEqual(GIMP_LUMINANCE);
    const { ctx: psCtx } = harness('photoshop', '1', undefined, [
      { width: 10, height: 1, reads: [READ] },
    ]);
    const ps = await photoshopLook.get_histogram!.default!.run(
      { channels: ['luminance', 'red'], region: { x: 0, y: 0, width: 5, height: 2 } },
      psCtx
    );
    expect(Object.keys(sc(r)).sort()).toEqual(Object.keys(sc(ps)).sort());
    expect(sc(r).channels).toEqual(sc(ps).channels);
  });

  it('gives an old call the count per level it always got', () => {
    for (const [tool, args] of [
      ['ps_get_histogram', { channel: 'luminosity' }],
      ['gimp_get_histogram', { image: 2, channels: ['red'] }],
    ] as const) {
      expect(convertCall(tool, args)).toMatchObject({ verb: 'get_histogram', args: { bins: 256 } });
    }
  });

  it('counts every level for a caller of the result that names no step', () => {
    const r = histogramResult(statsOf(READ, ['red']), { red: READ.red }, GIMP_LUMINANCE, undefined);
    expect(sc(r).channels.red.bins).toHaveLength(256);
  });
});

describe('compare', () => {
  const A = { x: 0, y: 0, width: 10, height: 10 };
  const B = { x: 10, y: 0, width: 10, height: 10 };
  const BRIGHTER = { ...READ, luminance: bins({ 30: 5, 250: 5 }) };

  it('reads both regions from one merged copy in Photoshop', async () => {
    const { calls, bodies, ctx } = harness('photoshop', '1', undefined, [
      { width: 20, height: 10, reads: [READ, BRIGHTER] },
    ]);
    const r = await photoshopLook.compare!.regions!.run({ op: 'regions', a: A, b: B }, ctx);
    expect(calls).toEqual([]);
    expect(bodies[0]).toContain(JSON.stringify([A, B]));
    expect(sc(r).a).toMatchObject({ region: A, pixels: 10 });
    expect(sc(r).difference.luminance.mean).toBe(15);
  });

  it('sends GIMP its regions and gives the same shape', async () => {
    const { calls, ctx } = harness('gimp', '4', () => ({
      content: [],
      structuredContent: { region_a: READ, region_b: BRIGHTER },
    }));
    const r = await gimpLook.compare!.regions!.run({ op: 'regions', a: A, b: B }, ctx);
    expect(calls[0]).toEqual({
      tool: 'gimp_compare',
      args: { image: 4, mode: 'regions', region_a: A, region_b: B },
    });
    expect(Object.keys(sc(r)).sort()).toEqual(['a', 'b', 'difference', 'luminance_weights']);
  });

  it('says in GIMP what a before and after does not show, and nothing when it shows all', async () => {
    const run = async (more: Record<string, unknown>) => {
      const { ctx } = harness('gimp', '4', () => ({
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { before: READ, after: BRIGHTER, ...more },
      }));
      const r = await gimpLook.compare!.before_after!.run(
        { op: 'before_after', include_previews: true },
        ctx
      );
      const text = (r.content ?? []).map((c) => ('text' in c ? c.text : '')).join('\n');
      return { text, data: sc(r) };
    };
    const warning = 'WARNING: blur could not be rendered.';
    const odd = await run({ warning });
    expect(odd.text).toContain(warning);
    expect(odd.data.warning).toBe(warning);
    const off = await run({ previews_withheld: true });
    expect(off.text).toContain('No pictures: previews to the AI are turned off');
    expect(off.data.previews_withheld).toBe(true);
    const fine = await run({});
    expect(fine.text).not.toMatch(/WARNING|No pictures/);
    expect(Object.keys(fine.data)).not.toEqual(expect.arrayContaining(['warning']));
    expect(Object.keys(fine.data)).not.toEqual(expect.arrayContaining(['previews_withheld']));
  });

  it('measures a layer against a region in Photoshop, as a region and offsets', async () => {
    const { calls, ctx } = harness('photoshop', '1', () => ({
      content: [{ type: 'text', text: 'Off by 4 px.' }],
      structuredContent: {
        verdict: 'offset',
        within_tolerance: false,
        actual_bounds: { left: 4, top: 0, right: 14, bottom: 10 },
        deltas: { left: 4, top: 0, right: 4, bottom: 0 },
        scale_ratio_x: 1,
        scale_ratio_y: 1,
        centroid_offset_x: 4,
        centroid_offset_y: 0,
      },
    }));
    const r = await photoshopLook.compare!.layer_to_region!.run(
      { op: 'layer_to_region', layer: 'Logo', region: A },
      ctx
    );
    expect(calls[0].args).toEqual({
      layer: 'Logo',
      target_left: 0,
      target_top: 0,
      target_right: 10,
      target_bottom: 10,
    });
    expect(sc(r)).toMatchObject({
      aligned: false,
      layer_bounds: { x: 4, y: 0, width: 10, height: 10 },
      center_offset_px: [4, 0],
    });
  });
});

describe('selection_preview', () => {
  const image = { type: 'image' as const, data: 'AAAA', mimeType: 'image/png' };

  it('says so when nothing is selected, in both editors', async () => {
    const { calls, ctx } = harness('gimp', '4');
    const g = await gimpLook.selection_preview!.default!.run({}, ctx);
    expect(calls).toEqual([]);
    expect(sc(g)).toEqual({ has_selection: false });
    const { ctx: psCtx } = harness('photoshop', '1', () => ({
      content: [{ type: 'text', text: 'No selection.' }],
      structuredContent: { rendered: false },
    }));
    expect(sc(await photoshopLook.selection_preview!.default!.run({}, psCtx))).toEqual({
      has_selection: false,
    });
  });

  it('previews an inverted copy in GIMP, so red covers the selected area, then deletes it', async () => {
    setGimpSelection('4', 'editmamei-selection-earlier-9');
    const { calls, ctx } = harness('gimp', '4', (tool) =>
      tool === 'gimp_get_selection_preview'
        ? { content: [{ type: 'text', text: 'GIMP text' }, image] }
        : { content: [], structuredContent: {} }
    );
    const r = await gimpLook.selection_preview!.default!.run({ view: 'mask' }, ctx);
    expect(calls.map((c) => [c.tool, c.args.op ?? c.args.style])).toEqual([
      ['gimp_modify_selection', 'invert'],
      ['gimp_get_selection_preview', 'mask'],
      ['gimp_modify_selection', 'delete'],
    ]);
    // The person's own selection channel is read, never changed.
    expect(calls[0].args.channel).toBe('editmamei-selection-earlier-9');
    expect(calls[0].args.output).not.toBe('editmamei-selection-earlier-9');
    expect(calls[1].args.channel).toBe(calls[0].args.output);
    expect(calls[2].args.channel).toBe(calls[0].args.output);
    expect(r.content?.[0]).toEqual({
      type: 'text',
      text: 'The selection as a mask: black is the selected area, white is not selected.',
    });
    expect(sc(r)).toEqual({ has_selection: true, view: 'mask' });
  });

  it('draws the Photoshop selection both ways, gives the view asked for, and reads the share from the mask', async () => {
    const drawn = { overlay: maskJpeg(0.5), mask: maskJpeg(0.25) };
    const bodies: string[] = [];
    const { calls, ctx } = harness('photoshop', '1');
    ctx.executeScript = async (body) => {
      bodies.push(body);
      return answerSee(body, drawn);
    };
    const run = photoshopLook.selection_preview!.default!.run;
    const seen = async (view: string) => {
      const r = await run({ view, max_px: 640 }, ctx);
      const pictures = r.content?.filter((c) => c.type === 'image') as { data: string }[];
      expect(pictures).toHaveLength(1);
      return { picture: pictures[0]!.data, share: sc(r).selected_percent };
    };
    const overlay = await seen('overlay');
    expect(overlay.picture).toBe(drawn.overlay.toString('base64'));
    expect(overlay.share).toBeCloseTo(25, 0);
    expect((await seen('mask')).picture).toBe(drawn.mask.toString('base64'));
    // Drawn in a merged copy: no tool that adds steps to the photo's history is called.
    expect(calls).toEqual([]);
    expect(bodies[0]).toContain("src.duplicate('editmamei-see',true)");
    expect(bodies[0]).toContain('k=640/Math.max(W,H)');
  });

  it('counts the share GIMP selected from its inverted copy', async () => {
    setGimpSelection('4', 'editmamei-selection-earlier-9');
    const { ctx } = harness('gimp', '4', (tool) =>
      tool === 'gimp_get_selection_preview'
        ? { content: [image] }
        : { content: [], structuredContent: { fraction: 0.9996 } }
    );
    const r = await gimpLook.selection_preview!.default!.run({}, ctx);
    expect(sc(r)).toEqual({ has_selection: true, view: 'overlay', selected_percent: 0.04 });
  });
});

describe('new_canvas', () => {
  it('gives the new Photoshop document its id', async () => {
    const { bodies, ctx } = harness('photoshop', '1', undefined, [
      { id: 12, name: 'Poster', width: 1080, height: 1350 },
    ]);
    const r = await photoshopDocument.new_canvas!.default!.run(
      { width: 1080, height: 1350, fill: '#102030', name: 'Poster', bit_depth: 16 },
      ctx
    );
    expect(sc(r)).toMatchObject({ document: 'ps:12', width: 1080, height: 1350 });
    expect(bodies[0]).toContain('BitsPerChannelType.SIXTEEN');
    expect(bodies[0]).toContain('"102030"');
  });

  it('refuses 32 bits for cmyk in Photoshop', async () => {
    const { ctx } = harness('photoshop', '1');
    await expect(
      photoshopDocument.new_canvas!.default!.run(
        { width: 9, height: 9, color_mode: 'cmyk', bit_depth: 32 },
        ctx
      )
    ).rejects.toMatchObject({ code: 'unsupported_field' });
  });

  it('gives the new GIMP image its id, and refuses what GIMP lacks', async () => {
    const { calls, ctx } = harness('gimp', '4', () => ({
      content: [],
      structuredContent: { image: 7 },
    }));
    const r = await gimpDocument.new_canvas!.default!.run(
      { width: 800, height: 600, fill: 'transparent', bit_depth: 16 },
      ctx
    );
    expect(calls[0].args).toEqual({
      width: 800,
      height: 600,
      fill: 'transparent',
      precision: '16',
    });
    expect(sc(r).document).toBe('gimp:7');
    for (const a of [{ name: 'x' }, { color_mode: 'lab' }, { fill: '#336699' }]) {
      await expect(
        gimpDocument.new_canvas!.default!.run({ width: 9, height: 9, ...a }, ctx)
      ).rejects.toMatchObject({ code: 'unsupported_field' });
    }
  });
});

describe('crop and resize', () => {
  const region = { x: 10, y: 20, width: 100, height: 50 };

  it('sends each editor its own box', async () => {
    const ps = harness('photoshop', '1', () => ({
      content: [],
      structuredContent: { newWidth: 100, newHeight: 50 },
    }));
    const r = await photoshopDocument.crop!.default!.run({ region }, ps.ctx);
    expect(ps.calls[0].args).toEqual({ left: 10, top: 20, right: 110, bottom: 70 });
    expect(sc(r)).toMatchObject({ width: 100, height: 50 });
    const g = harness('gimp', '4');
    await gimpDocument.crop!.default!.run({ region }, g.ctx);
    expect(g.calls[0].args).toEqual({ image: 4, left: 10, top: 20, width: 100, height: 50 });
    await expect(async () =>
      gimpDocument.crop!.default!.run({ region: { ...region, x: -1 } }, g.ctx)
    ).rejects.toMatchObject({ code: 'bad_input' });
  });

  it('works out the largest frame of an aspect that holds every keep box', () => {
    // 3000×2000 landscape to 4:5: the full height, 1600 wide, centered on the image.
    expect(aspectFrame({ width: 3000, height: 2000 }, 0.8)).toEqual({
      x: 700,
      y: 0,
      width: 1600,
      height: 2000,
    });
    // Centered on what keep holds, then pushed back inside the image.
    expect(
      aspectFrame({ width: 3000, height: 2000 }, 0.8, [{ x: 100, y: 300, width: 400, height: 900 }])
    ).toEqual({ x: 0, y: 0, width: 1600, height: 2000 });
    const f = aspectFrame({ width: 4000, height: 3000 }, 16 / 9, [
      { x: 1200.4, y: 2000, width: 800, height: 900.6 },
    ]);
    expect(f.width / f.height).toBeCloseTo(16 / 9, 2);
    expect(f.x).toBeLessThanOrEqual(1200);
    expect(f.y + f.height).toBeGreaterThanOrEqual(2901);
    expect(f.y + f.height).toBeLessThanOrEqual(3000);
  });

  it('refuses boxes too wide for the aspect, and reads ratios written several ways', () => {
    expect(() =>
      aspectFrame({ width: 3000, height: 2000 }, 0.8, [
        { x: 0, y: 0, width: 1000, height: 100 },
        { x: 2500, y: 0, width: 400, height: 100 },
      ])
    ).toThrow(/spans 2900×100 px.*largest frame of that aspect in this image is 1600×2000/);
    expect(parseAspect('4:5')).toBeCloseTo(0.8);
    expect(parseAspect('16x9')).toBeCloseTo(16 / 9);
    expect(parseAspect(1.5)).toBe(1.5);
    expect(() => parseAspect('square')).toThrow(/like "4:5"/);
  });

  it('crops to an aspect in both editors and says the frame it took', async () => {
    const ps = harness(
      'photoshop',
      '1',
      () => ({ content: [], structuredContent: { newWidth: 1600, newHeight: 2000 } }),
      [{ width: 3000, height: 2000 }]
    );
    const r = await photoshopDocument.crop!.default!.run({ aspect: '4:5' }, ps.ctx);
    expect(ps.calls[0].args).toEqual({ left: 700, top: 0, right: 2300, bottom: 2000 });
    expect(sc(r).region).toEqual({ x: 700, y: 0, width: 1600, height: 2000 });
    const g = harness('gimp', '4', (tool) => ({
      content: [],
      structuredContent: tool === 'gimp_inspect' ? { width: 3000, height: 2000 } : {},
    }));
    await gimpDocument.crop!.default!.run({ aspect: '4:5' }, g.ctx);
    expect(g.calls.at(-1)!.args).toEqual({
      image: 4,
      left: 700,
      top: 0,
      width: 1600,
      height: 2000,
    });
    for (const a of [{}, { region, aspect: '4:5' }, { region, keep: [region] }]) {
      await expect(async () =>
        photoshopDocument.crop!.default!.run(a, ps.ctx)
      ).rejects.toMatchObject({ code: 'bad_input' });
    }
  });

  it('crops for a platform: its shape, then down to its size, in both editors', async () => {
    // 4000×3000 to Instagram portrait: a 2400×3000 frame, scaled down to 1080×1350.
    const g = harness('gimp', '4', (tool) => ({
      content: [],
      structuredContent: tool === 'gimp_inspect' ? { width: 4000, height: 3000 } : {},
    }));
    const r = await gimpDocument.crop!.default!.run({ platform: 'instagram_portrait' }, g.ctx);
    expect(g.calls.map((c) => c.tool)).toEqual([
      'gimp_inspect',
      'gimp_crop_document',
      'gimp_resize_image',
    ]);
    expect(g.calls[1].args).toEqual({ image: 4, left: 800, top: 0, width: 2400, height: 3000 });
    expect(g.calls[2].args).toEqual({ image: 4, width: 1080, height: 1350 });
    expect(sc(r)).toMatchObject({ platform: 'instagram_portrait', width: 1080, height: 1350 });
    expect(sc(r).kept_smaller).toBeUndefined();

    const ps = harness(
      'photoshop',
      '1',
      () => ({ content: [], structuredContent: { newWidth: 1688, newHeight: 3000 } }),
      [
        { width: 4000, height: 3000 },
        { width: 1080, height: 1920 },
      ]
    );
    const s = await photoshopDocument.crop!.default!.run({ platform: 'story_reel' }, ps.ctx);
    expect(ps.bodies[1]).toContain('TW=1080,TH=1920');
    expect(sc(s)).toMatchObject({
      width: 1080,
      height: 1920,
      safe_band: { top: 260, bottom: 1680 },
    });
    expect(s.content[0]).toMatchObject({
      text: expect.stringContaining('between rows 260 and 1680'),
    });
  });

  it('never scales a platform crop up, and scales the safe rows with it', async () => {
    const g = harness('gimp', '4', (tool) => ({
      content: [],
      structuredContent: tool === 'gimp_inspect' ? { width: 1000, height: 800 } : {},
    }));
    const r = await gimpDocument.crop!.default!.run({ platform: 'story_reel' }, g.ctx);
    expect(g.calls.map((c) => c.tool)).not.toContain('gimp_resize_image');
    // An 800-tall frame at 9:16 is 450×800; the safe rows scale by 800/1920.
    expect(sc(r)).toMatchObject({
      width: 450,
      height: 800,
      kept_smaller: true,
      safe_band: { top: 108, bottom: 700 },
    });
    // A shape with no size only crops.
    const w = harness('gimp', '4', (tool) => ({
      content: [],
      structuredContent: tool === 'gimp_inspect' ? { width: 4000, height: 3000 } : {},
    }));
    const c = await gimpDocument.crop!.default!.run({ platform: 'cinema_wide' }, w.ctx);
    expect(w.calls.map((x) => x.tool)).not.toContain('gimp_resize_image');
    expect(sc(c)).toMatchObject({ platform: 'cinema_wide', width: 4000, height: 1673 });
    expect(sc(c).kept_smaller).toBeUndefined();
  });

  it('refuses an unknown platform, a platform with region or aspect, and says a failed scale left the crop', async () => {
    const g = harness('gimp', '4', (tool) => ({
      content: [],
      structuredContent: tool === 'gimp_inspect' ? { width: 4000, height: 3000 } : {},
    }));
    for (const a of [
      { platform: 'myspace' },
      { platform: 'x_post', aspect: '16:9' },
      { platform: 'x_post', region },
    ]) {
      await expect(async () => gimpDocument.crop!.default!.run(a, g.ctx)).rejects.toMatchObject({
        code: 'bad_input',
      });
    }
    expect(g.calls.map((c) => c.tool)).not.toContain('gimp_crop_document');
    const f = harness('gimp', '4', (tool) =>
      tool === 'gimp_resize_image'
        ? { content: [{ type: 'text', text: 'out of memory' }], isError: true }
        : {
            content: [],
            structuredContent: tool === 'gimp_inspect' ? { width: 4000, height: 3000 } : {},
          }
    );
    await expect(async () =>
      gimpDocument.crop!.default!.run({ platform: 'x_post' }, f.ctx)
    ).rejects.toMatchObject({
      code: 'edit_failed',
      message: expect.stringMatching(
        /^Cropped to 4000x2250, but scaling it to 1600x900 failed: out of memory\. The crop stands/
      ),
    });
  });

  it('resizes by the long edge or the sides, never both', async () => {
    const ps = harness('photoshop', '1', undefined, [{ width: 2048, height: 1365 }]);
    const r = await photoshopDocument.resize!.default!.run(
      { long_edge_px: 2048, resample: 'nearest' },
      ps.ctx
    );
    expect(ps.bodies[0]).toContain('ResampleMethod.NEARESTNEIGHBOR');
    expect(sc(r)).toEqual({ width: 2048, height: 1365, resample: 'nearest' });
    await expect(
      photoshopDocument.resize!.default!.run({ long_edge_px: 9, width: 9 }, ps.ctx)
    ).rejects.toMatchObject({ code: 'bad_input' });
    const g = harness('gimp', '4');
    await gimpDocument.resize!.default!.run({ long_edge_px: 1600 }, g.ctx);
    expect(g.calls[0].args).toEqual({ image: 4, long_edge: 1600 });
    await expect(async () =>
      gimpDocument.resize!.default!.run({ width: 9, resample: 'auto' }, g.ctx)
    ).rejects.toMatchObject({ code: 'unsupported_field' });
  });
});

describe('canvas_size', () => {
  it("fills a Photoshop Background layer's added space, and puts the background color back", async () => {
    const { bodies, ctx } = harness('photoshop', '1', undefined, [
      { width: 4200, height: 3000, background_unlocked: false, fill_layer: null },
    ]);
    const r = await photoshopDocument.canvas_size!.default!.run(
      { width: 4200, height: 3000, anchor: 'top_left', fill: '#000000' },
      ctx
    );
    expect(bodies[0]).toContain('AnchorPosition.TOPLEFT');
    expect(bodies[0]).toContain('app.backgroundColor=keepBg');
    expect(sc(r)).toEqual({ width: 4200, height: 3000 });
  });

  it('reports the fill layer each editor added', async () => {
    const ps = harness('photoshop', '1', undefined, [
      { width: 9, height: 9, background_unlocked: false, fill_layer: 'Canvas Fill' },
    ]);
    const r = await photoshopDocument.canvas_size!.default!.run(
      { width: 9, height: 9, fill: '#ffffff' },
      ps.ctx
    );
    expect(sc(r).fill_layer).toBe('Canvas Fill');
    const g = harness('gimp', '4', (tool) =>
      tool === 'gimp_inspect'
        ? {
            content: [],
            structuredContent: { layers: [{ name: 'Photo' }, { name: 'Canvas Fill #1' }] },
          }
        : { content: [], structuredContent: {} }
    );
    const gr = await gimpDocument.canvas_size!.default!.run(
      { width: 9, height: 9, fill: '#FFFFFF', anchor: 'center' },
      g.ctx
    );
    expect(g.calls[0].args).toEqual({
      image: 4,
      width: 9,
      height: 9,
      anchor: 'center',
      fill: '#ffffff',
    });
    expect(sc(gr).fill_layer).toBe('Canvas Fill #1');
  });
});

describe('transform_image and convert_mode', () => {
  it('rotates GIMP to the rotated size, as Photoshop does', async () => {
    const g = harness('gimp', '4');
    await gimpDocument.transform_image!.rotate!.run({ op: 'rotate', angle_degrees: 5 }, g.ctx);
    await gimpDocument.transform_image!.flip!.run({ op: 'flip', direction: 'vertical' }, g.ctx);
    expect(g.calls.map((c) => c.args)).toEqual([
      { image: 4, op: 'rotate', degrees: 5, expand: true },
      { image: 4, op: 'flip', orientation: 'vertical' },
    ]);
    const ps = harness('photoshop', '1', undefined, [{ width: 2000, height: 3000 }]);
    const r = await photoshopDocument.transform_image!.rotate!.run(
      { op: 'rotate', angle_degrees: 90 },
      ps.ctx
    );
    expect(ps.calls[0].args).toEqual({ op: 'rotate', degrees: 90 });
    expect(sc(r)).toMatchObject({ width: 2000, height: 3000 });
  });

  it('says when Photoshop flattened the layers', async () => {
    const { calls, ctx } = harness('photoshop', '1', undefined, [{ layers: 4 }, { layers: 1 }]);
    const r = await photoshopDocument.convert_mode!.default!.run(
      { color_mode: 'bitmap', screen_lpi: 60, dot_shape: 'line' },
      ctx
    );
    expect(calls[0].args).toEqual({ mode: 'bitmap', frequency: 60, shape: 'line' });
    expect(sc(r)).toMatchObject({ flattened: true, layers_before: 4, layers_after: 1 });
  });

  it('refuses halftone fields outside bitmap, and what GIMP lacks', async () => {
    const { ctx } = harness('photoshop', '1');
    await expect(
      photoshopDocument.convert_mode!.default!.run({ color_mode: 'rgb', screen_lpi: 60 }, ctx)
    ).rejects.toMatchObject({ code: 'bad_input' });
    const g = harness('gimp', '4');
    const r = await gimpDocument.convert_mode!.default!.run({ color_mode: 'grayscale' }, g.ctx);
    expect(sc(r)).toMatchObject({ color_mode: 'grayscale', flattened: false });
    for (const a of [{ color_mode: 'cmyk' }, { color_mode: 'rgb', bit_depth: 16 }]) {
      await expect(gimpDocument.convert_mode!.default!.run(a, g.ctx)).rejects.toMatchObject({
        code: 'unsupported_field',
      });
    }
  });
});
