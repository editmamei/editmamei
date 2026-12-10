/**
 * add_effect edit: re-tuning an effect in place. Photoshop reads the Smart Filter's whole settings,
 * changes the fields the call gave and writes them back whole (the trees here were read from
 * Smart Filters add_effect made in Photoshop 27); GIMP hands the filter_id to its own merging
 * re-edit, with only the fields given.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { photoshopAdjust } from '@editmamei/verbs/families/adjust/photoshop.ts';
import { gimpAdjust, gimpEffectArgs } from '@editmamei/verbs/families/adjust/gimp.ts';
import {
  filterCodec,
  pickFilterScript,
  writeFilterScript,
  type FilterCodec,
  type FilterRead,
} from '@editmamei/verbs/families/adjust/ps-filters.ts';
import { addEffect } from '@editmamei/verbs/families/adjust/spec.ts';
import { sameSettings, type PsDesc } from '@editmamei/verbs/adapters/ps-descriptor.ts';
import { resetGimpSelections, setGimpSelection } from '@editmamei/verbs/adapters/gimp-state.ts';
import { checkVerbArgs } from '@editmamei/verbs/check-args.ts';
import { VerbError, type BindContext, type Binding } from '@editmamei/verbs/types.ts';

type Args = Record<string, unknown>;

interface Captured {
  type: string;
  args: Args;
  cls?: string;
  settings?: PsDesc;
  fid?: string;
}

const RAW = JSON.parse(
  readFileSync(new URL('../fixtures/ps-filter-trees.json', import.meta.url), 'utf8')
) as Record<string, unknown>;
const SIZE = RAW._size as { width: number; height: number };
const TREES = Object.fromEntries(Object.entries(RAW).filter(([k]) => k !== '_size')) as Record<
  string,
  Captured
>;

/** What the pick script returns for a captured filter, as filter `index` of `count` on "fx". */
function read(label: string, over: Partial<Captured> = {}, opacity = 100): FilterRead {
  const t = { ...structuredClone(TREES[label]), ...over };
  return {
    kind: 'filter',
    layer: 'fx',
    count: 3,
    entry: {
      name: { t: 's', v: label },
      blendOptions: {
        t: 'o',
        c: 'blendOptions',
        v: {
          opacity: { t: 'u', u: 'percentUnit', v: opacity },
          mode: { t: 'e', e: 'blendMode', v: 'screen' },
        },
      },
      ...(t.settings ? { filter: { t: 'o', c: t.cls!, v: t.settings } } : {}),
    },
    fid: t.fid ?? '',
    width: SIZE.width,
    height: SIZE.height,
  };
}

const codecOf = (label: string): FilterCodec =>
  filterCodec(read(label) as Extract<FilterRead, { kind: 'filter' }>)!;

/** The value as add_effect gave it, for the fields the filter keeps. */
const made = (label: string) => {
  const c = codecOf(label);
  return Object.fromEntries(
    Object.entries(TREES[label].args).filter(([k]) => c.fields.includes(k) && k !== 'style')
  );
};

async function refused(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof VerbError) return e.code;
    throw e;
  }
  return 'not refused';
}

function harness(scripts: unknown[] = [], replies: Record<string, Args> = {}) {
  const calls: { tool: string; args: Args }[] = [];
  const bodies: string[] = [];
  const ctx: BindContext = {
    doc: { editor: 'photoshop', id: '1' },
    has: () => true,
    invoke: async (tool, args): Promise<ToolResult> => {
      calls.push({ tool, args });
      const key = `${tool} ${String(args.op ?? '')}`.trim();
      return { content: [], structuredContent: replies[key] ?? replies[tool] ?? {} };
    },
    executeScript: async (body) => {
      bodies.push(body);
      return scripts.shift();
    },
  };
  return { calls, bodies, ctx };
}

const run = (b: Binding | undefined, args: Args, ctx: BindContext) => b!.run(args, ctx);
const fx = photoshopAdjust.add_effect!;

afterEach(() => resetGimpSelections());

describe('the Smart Filter trees Photoshop gave', () => {
  it('name the type and style that made each one', () => {
    for (const [label, t] of Object.entries(TREES)) {
      const c = codecOf(label);
      expect(c, label).toBeDefined();
      expect(c.type, label).toBe(t.type);
      // radial_blur's spin or zoom is a setting of the one filter, not a style of its own.
      expect(c.style, label).toBe(t.type === 'radial_blur' ? undefined : t.args.style);
    }
  });

  it('read back as the values each was made with', () => {
    for (const [label, t] of Object.entries(TREES)) {
      if (!t.settings) continue;
      const got = codecOf(label).read(t.settings, SIZE);
      for (const [k, v] of Object.entries(made(label))) {
        if (typeof v === 'number') expect(got[k], `${label} ${k}`).toBeCloseTo(v, 6);
        else expect(got[k], `${label} ${k}`).toEqual(v);
      }
    }
    expect(codecOf('radial_blur').read(TREES.radial_blur.settings!, SIZE).style).toBe('zoom');
  });

  it('every add_effect field of a filter is one its mapping keeps', () => {
    const ops = new Map(addEffect.ops.map((o) => [o.name, o.fields]));
    for (const label of Object.keys(TREES)) {
      const c = codecOf(label);
      const fields = ops.get(c.type) ?? [];
      // A style's own fields only: twirl takes angle_degrees, not amount.
      for (const f of c.fields) expect(fields, `${label} ${f}`).toContain(f);
    }
  });
});

describe('changing only the fields a call gives', () => {
  it('leaves the settings as they were when the call changes nothing', () => {
    for (const [label, t] of Object.entries(TREES)) {
      if (!t.settings) continue;
      expect(codecOf(label).apply(t.settings, {}, SIZE), label).toBe(t.settings);
      // The values the filter already has: written back the same.
      const same = codecOf(label).apply(t.settings, made(label), SIZE);
      expect(sameSettings(same, t.settings), label).toBe(true);
    }
  });

  it('moves each number given and keeps every other key', () => {
    for (const [label, t] of Object.entries(TREES)) {
      if (!t.settings) continue;
      const c = codecOf(label);
      const before = c.read(t.settings, SIZE);
      for (const f of c.fields) {
        if (typeof before[f] !== 'number') continue;
        const v = Number(before[f]) + 1;
        const next = c.apply(t.settings, { [f]: v }, SIZE);
        expect(c.read(next, SIZE)[f], `${label} ${f}`).toBeCloseTo(v, 6);
        expect(c.read(next, SIZE), `${label} ${f}`).toEqual({
          ...before,
          [f]: c.read(next, SIZE)[f],
        });
        expect(Object.keys(next), label).toEqual(Object.keys(t.settings));
      }
    }
  });

  it('keeps each value in the kind Photoshop stored it', () => {
    const g = codecOf('gaussian_blur').apply(TREES.gaussian_blur.settings!, { radius_px: 7 }, SIZE);
    expect(g.radius).toEqual({ t: 'u', u: 'pixelsUnit', v: 7 });
    const d = codecOf('dust_and_scratches').apply(
      TREES.dust_and_scratches.settings!,
      { radius_px: 3.6 },
      SIZE
    );
    expect(d.radius).toEqual({ t: 'i', v: 4 });
  });

  it('the vignette is Camera Raw’s post-crop amount, negated', () => {
    const c = codecOf('vignette');
    expect(c.read(TREES.vignette.settings!, SIZE)).toEqual({ amount: 30 });
    const next = c.apply(TREES.vignette.settings!, { amount: 55 }, SIZE);
    expect(next['#PCVA']).toEqual({ t: 'i', v: -55 });
    expect(next['#CrVe']).toEqual(TREES.vignette.settings!['#CrVe']);
  });

  it('switches smart sharpen’s blur, add noise’s spread and grayness, and keeps the rest', () => {
    const ss = codecOf('smart_sharpen');
    const s = TREES.smart_sharpen.settings!;
    const lens = ss.apply(s, { remove_blur: 'lens' }, SIZE);
    expect(lens.blur).toEqual({ t: 'e', e: 'blurType', v: '#LnsB' });
    expect(lens.shadowMode).toEqual(s.shadowMode);
    // The same blur again writes nothing new.
    expect(ss.apply(s, { remove_blur: 'gaussian' }, SIZE)).toBe(s);
    const n = codecOf('add_noise');
    const uni = n.apply(
      TREES.add_noise.settings!,
      { distribution: 'uniform', monochrome: false },
      SIZE
    );
    expect(n.read(uni, SIZE)).toEqual({ amount: 3.5, distribution: 'uniform', monochrome: false });
  });

  it('reduce noise changes its composite entry, radial blur its center and method', () => {
    const rn = codecOf('noise_reduction');
    const s = TREES.noise_reduction.settings!;
    expect(rn.read(rn.apply(s, { strength: 8, preserve_details: 20 }, SIZE), SIZE)).toEqual({
      strength: 8,
      preserve_details: 20,
      color_noise: 30,
      sharpen_details: 25,
      remove_jpeg_artifact: false,
    });
    const rb = codecOf('radial_blur');
    const r = rb.apply(TREES.radial_blur.settings!, { style: 'spin', center: [400, 300] }, SIZE);
    expect(rb.read(r, SIZE)).toEqual({
      amount: 20,
      style: 'spin',
      center: [400, 300],
      render_quality: 'good',
    });
    expect(r.blurQuality).toEqual(TREES.radial_blur.settings!.blurQuality);
  });

  it('offset moves both ways at once', () => {
    const c = codecOf('offset');
    expect(c.read(c.apply(TREES.offset.settings!, { shift_px: [-10, 5] }, SIZE), SIZE)).toEqual({
      shift_px: [-10, 5],
    });
  });
});

describe('add_effect edit in Photoshop', () => {
  it('re-tunes filter_id on the named layer: one script to read, one to write', async () => {
    const next = codecOf('gaussian_blur').apply(
      TREES.gaussian_blur.settings!,
      { radius_px: 7 },
      SIZE
    );
    const h = harness([read('gaussian_blur'), read('gaussian_blur', { settings: next })]);
    const r = await run(
      fx.gaussian_blur,
      { type: 'gaussian_blur', edit: '2', layer: 'fx', radius_px: 7 },
      h.ctx
    );
    expect(h.calls).toEqual([]);
    expect(h.bodies).toHaveLength(2);
    expect(h.bodies[0]).toContain('var __want="fx";');
    expect(h.bodies[0]).toContain('var __fi=2;');
    expect(h.bodies[1]).toContain(JSON.stringify(next));
    expect(h.bodies[1]).toContain('__fset(__ws)');
    expect(h.bodies[1]).not.toContain('__fset(__wb)');
    expect(r.structuredContent).toMatchObject({
      type: 'gaussian_blur',
      layer: 'fx',
      filter_id: 2,
      edited: true,
      settings: { radius_px: 7 },
      opacity: 100,
    });
  });

  it('writes nothing when nothing changes, and only the blend options for an opacity', async () => {
    const same = harness([read('gaussian_blur')]);
    await run(fx.gaussian_blur, { type: 'gaussian_blur', edit: 1, radius_px: 3.5 }, same.ctx);
    expect(same.bodies).toHaveLength(1);
    // No layer named: the selected one, nothing selected by name.
    expect(same.bodies[0]).not.toContain('__want');

    const op = harness([read('pixelate_facet'), read('pixelate_facet', {}, 40)]);
    const r = await run(fx.pixelate, { type: 'pixelate', edit: '1', opacity: 40 }, op.ctx);
    expect(op.bodies[1]).toContain('__fset(__wb)');
    expect(op.bodies[1]).not.toContain('__fset(__ws)');
    // The blend mode is kept as it was.
    expect(op.bodies[1]).toContain('"mode":{"t":"e","e":"blendMode","v":"screen"}');
    expect(r.structuredContent).toMatchObject({ style: 'facet', opacity: 40 });
  });

  it('re-tunes the vignette (a Camera Raw filter) the same way', async () => {
    const h = harness([read('vignette'), read('vignette')]);
    await run(fx.vignette, { type: 'vignette', edit: '1', amount: 55 }, h.ctx);
    expect(h.bodies[1]).toContain('"#PCVA":{"t":"i","v":-55}');
    expect(h.bodies[1]).toContain('__id("Adobe Camera Raw Filter")');
  });

  it('refuses another type or style, a field the filter lacks, and a value out of range', async () => {
    const one = (label: string, args: Args) =>
      refused(run(fx[String(args.type)], args, harness([read(label)]).ctx));
    expect(await one('gaussian_blur', { type: 'box_blur', edit: '1', radius_px: 2 })).toBe(
      'bad_input'
    );
    expect(await one('distort_twirl', { type: 'distort', style: 'pinch', edit: '1' })).toBe(
      'bad_input'
    );
    expect(await one('distort_twirl', { type: 'distort', edit: '1', amount: 20 })).toBe(
      'unsupported_field'
    );
    expect(await one('motion_blur', { type: 'motion_blur', edit: '1', angle_degrees: 400 })).toBe(
      'bad_input'
    );
    expect(await one('gaussian_blur', { type: 'gaussian_blur', edit: '1', smart: false })).toBe(
      'bad_input'
    );
    // radial_blur's spin and zoom are one filter's setting.
    const spin = harness([read('radial_blur'), read('radial_blur')]);
    await run(fx.radial_blur, { type: 'radial_blur', edit: '1', style: 'spin' }, spin.ctx);
    expect(spin.bodies[1]).toContain('"blurMethod":{"t":"e","e":"blurMethod","v":"spin"}');
  });

  it('refuses a filter_id that is not there, a layer without filters, and a filter it did not make', async () => {
    const with_ = (r: FilterRead, args: Args = {}) =>
      refused(
        run(fx.gaussian_blur, { type: 'gaussian_blur', edit: '4', ...args }, harness([r]).ctx)
      );
    expect(await with_({ kind: 'no_filter', layer: 'fx', count: 3 })).toBe('bad_input');
    expect(await with_({ kind: 'not_smart', layer: 'Background' })).toBe('bad_input');
    expect(await with_({ kind: 'none' }, { layer: 'nope' })).toBe('bad_input');
    expect(await with_({ kind: 'ambiguous', count: 2 }, { layer: 'fx' })).toBe('bad_input');
    const foreign = read('gaussian_blur', { cls: 'liquify' });
    expect(await with_(foreign)).toBe('unsupported_op');
    expect(
      await refused(run(fx.gaussian_blur, { type: 'gaussian_blur', edit: 'fx' }, harness().ctx))
    ).toBe('bad_input');
  });

  it('refuses a baked effect: nothing is left to re-tune', async () => {
    const h = harness();
    expect(
      await refused(run(fx.shadows_highlights, { type: 'shadows_highlights', edit: '1' }, h.ctx))
    ).toBe('unsupported_op');
    expect(h.bodies).toEqual([]);
  });

  it('re-tunes grain by its layer name, as an adjustment layer', async () => {
    const grain = (amount: number) => ({
      kind: 'adjustment',
      layer: 'Grain 1',
      cls: 'grainAdjustment',
      settings: {
        grainAmount: { t: 'i', v: amount },
        grainSize: { t: 'i', v: 25 },
        grainRoughness: { t: 'i', v: 50 },
        grainSeed: { t: 'i', v: 7 },
      },
    });
    const h = harness([grain(20), grain(35)]);
    const r = await run(
      fx.grain,
      { type: 'grain', edit: 'Grain 1', amount: 35, opacity: 60 },
      h.ctx
    );
    expect(h.bodies[0]).toContain('var __want="Grain 1";');
    expect(h.bodies[1]).toContain('"grainAmount":{"t":"i","v":35}');
    expect(h.bodies[1]).toContain('"grainSeed":{"t":"i","v":7}');
    expect(h.calls).toEqual([{ tool: 'ps_set_layer', args: { property: 'opacity', opacity: 60 } }]);
    expect(r.structuredContent).toMatchObject({
      settings: { amount: 35, grain_size: 25, roughness: 50 },
      opacity: 60,
    });
  });

  it('the scripts carry the filter index, the blend options and the settings whole', () => {
    expect(pickFilterScript(undefined, 3)).toContain('var __fi=3;');
    const w = writeFilterScript(
      2,
      { cls: 'gaussianBlur', v: { radius: { t: 'd', v: 1 } } },
      undefined
    );
    expect(w).toContain("__t.putIndex(stringIDToTypeID('filterFX'),__fi)");
    expect(w).toContain('__id("gaussianBlur")');
  });
});

describe('add_effect edit in GIMP', () => {
  it('sends only the fields given, never a default', () => {
    expect(gimpEffectArgs({ type: 'vignette', edit: '3' }).args).toEqual({ type: 'vignette' });
    expect(gimpEffectArgs({ type: 'vignette' }).args).toEqual({
      type: 'vignette',
      strength: 0.484,
      softness: 0.575,
      gamma: 1.873,
      radius: 1.0588,
    });
    expect(gimpEffectArgs({ type: 'shadows_highlights', edit: '3', highlights: 20 }).args).toEqual({
      type: 'shadows_highlights',
      highlights: -20,
    });
    expect(gimpEffectArgs({ type: 'shadows_highlights' }).args).toEqual({
      type: 'shadows_highlights',
      shadows: 35,
      highlights: -0,
    });
    expect(gimpEffectArgs({ type: 'add_noise', edit: '3' }).args).toEqual({ type: 'add_noise' });
    expect(gimpEffectArgs({ type: 'sharpen', edit: '3', radius_px: 2 }).args).toEqual({
      type: 'sharpen',
      radius: 2,
    });
  });

  it('passes the filter_id, without the selection as a mask, to the tool for its type', async () => {
    setGimpSelection('1', 'editmamei-selection-t-1');
    const calls: { tool: string; args: Args }[] = [];
    const ctx: BindContext = {
      doc: { editor: 'gimp', id: '1' },
      has: () => true,
      invoke: async (tool, args) => {
        calls.push({ tool, args });
        return {
          content: [],
          structuredContent:
            tool === 'gimp_filter' ? { filters: [{ id: 5, layer: 'Photo' }] } : { filter_id: 5 },
        };
      },
    };
    const fxg = gimpAdjust.add_effect!;
    const r = await run(fxg.motion_blur, { type: 'motion_blur', edit: '5', length_px: 40 }, ctx);
    expect(calls).toEqual([
      {
        tool: 'gimp_add_effect',
        args: { image: 1, filter_id: 5, type: 'motion_blur', length: 40 },
      },
    ]);
    expect(r.structuredContent).toMatchObject({ edited: true });
    calls.length = 0;
    await run(
      fxg.gaussian_blur,
      { type: 'gaussian_blur', edit: 5, layer: 'Photo', radius_px: 3 },
      ctx
    );
    expect(calls.map((c) => c.tool)).toEqual(['gimp_filter', 'gimp_add_adjustment']);
    expect(calls[1].args).toEqual({ image: 1, filter_id: 5, type: 'gaussian_blur', radius: 3 });
    expect(
      await refused(
        run(fxg.gaussian_blur, { type: 'gaussian_blur', edit: 5, layer: 'Sky', radius_px: 3 }, ctx)
      )
    ).toBe('bad_input');
    expect(await refused(run(fxg.vignette, { type: 'vignette', edit: 'x' }, ctx))).toBe(
      'bad_input'
    );
  });
});

describe('the edit field', () => {
  it('lifts the requires: fields left out keep their values', () => {
    expect(() =>
      checkVerbArgs(addEffect, 'pixelate', { type: 'pixelate', cell_size_px: 4 })
    ).toThrow();
    expect(
      checkVerbArgs(addEffect, 'pixelate', { type: 'pixelate', edit: 2, cell_size_px: 4 })
    ).toMatchObject({ edit: '2' });
  });
});
