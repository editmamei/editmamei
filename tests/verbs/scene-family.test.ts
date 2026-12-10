/**
 * The scene family's translations: read_scene keeps only measured facts, relight and replace_sky
 * map their tidied fields onto Photoshop's tools and refuse while a selection exists, and old
 * calls convert.
 */
import { describe, expect, it } from 'vitest';
import { photoshopAdapter } from '@editmamei/verbs/adapters/photoshop.ts';
import { convertCall } from '@editmamei/verbs/convert.ts';
import { schemaProblems, type Schema } from '@editmamei/verbs/schema-check.ts';
import { VerbError, type BindContext } from '@editmamei/verbs/types.ts';
import { recorder } from './helpers.ts';
import { realSpecs } from './real-specs.ts';

const SPECS = realSpecs();
const ps = { editor: 'photoshop' as const, id: '7' };

function bind(verb: string, op: string) {
  const b = photoshopAdapter.bindings[verb]?.[op];
  if (!b) throw new Error(`no binding ${verb} ${op}`);
  return b;
}

async function refused(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof VerbError) return e.code;
    throw e;
  }
  return 'not refused';
}

const problems = (tool: string, args: Record<string, unknown>) =>
  schemaProblems(args, SPECS.get(tool)!.inputSchema as Schema, tool);

/** A context whose scripts say a selection exists. */
function withSelection(base = recorder()): BindContext {
  return { ...base.ctx(ps), executeScript: async () => ({ has_selection: true }) };
}

describe('read_scene', () => {
  const scene = {
    doc: { width: 4000, height: 3000 },
    subjects: [
      { id: 's0', label: 'person', bbox: [100, 200, 500, 1400], confidence: 0.934, is_main: true },
    ],
    faces: [{ bbox: [220, 260, 320, 380], confidence: 0.81, is_primary: true }],
    regions: [{ kind: 'sky', coverage: 0.08, recipe: {} }],
    region_menu: [{ target: 'sky' }],
    horizon: { detected: true, y: 1100.4, placement: 0.3668, confidence: 0.724 },
    tonal_zones: {
      shadows: { lower: 0, upper: 60, coverage: 0.214 },
      midtones: { lower: 61, upper: 190, coverage: 0.6 },
      highlights: { lower: 191, upper: 255, coverage: 0.186 },
    },
    composition: { balance: 'left-weighted' },
    provenance: { cache_key: 'k' },
  };

  it('keeps boxes, horizon and tonal zones, and drops the estimated regions', async () => {
    const r = recorder({
      ps_read_scene: () => ({
        content: [{ type: 'text', text: 'sky ~8%. Selectable by name: sky' }],
        structuredContent: scene,
      }),
    });
    const res = await bind('read_scene', 'default').run({ show_boxes: true }, r.ctx(ps));
    expect(r.calls[0]).toEqual({ tool: 'ps_read_scene', args: { annotate: true } });
    expect(res.structuredContent).toEqual({
      size: { width: 4000, height: 3000 },
      objects: [
        {
          label: 'person',
          box: { x: 100, y: 200, width: 400, height: 1200 },
          confidence: 0.93,
          main: true,
        },
      ],
      faces: [
        { box: { x: 220, y: 260, width: 100, height: 120 }, confidence: 0.81, primary: true },
      ],
      horizon: { found: true, y: 1100, placement_pct: 37, confidence: 0.72 },
      tonal_zones: {
        shadows: { lower: 0, upper: 60, share_pct: 21 },
        midtones: { lower: 61, upper: 190, share_pct: 60 },
        highlights: { lower: 191, upper: 255, share_pct: 19 },
      },
    });
    const text = res.content!.map((c) => (c.type === 'text' ? c.text : '')).join('');
    expect(text).not.toMatch(/sky|Selectable/);
    expect(text).toMatch(/horizon at y=1100/);
  });

  it('says why the horizon is missing', async () => {
    const r = recorder({
      ps_read_scene: () => ({
        content: [],
        structuredContent: { ...scene, horizon: { detected: false, reason: 'dominant-subject' } },
      }),
    });
    const res = await bind('read_scene', 'default').run({}, r.ctx(ps));
    expect(res.structuredContent).toMatchObject({
      horizon: { found: false, reason: 'dominant-subject' },
    });
    expect(res.content![0]).toMatchObject({ text: expect.stringMatching(/a large subject/) });
  });
});

describe('relight', () => {
  const lights = [
    { from_left_pct: 20, height_pct: 70, depth_pct: 10, softness_pct: 55, color: '#ff3366' },
  ];

  it('previews with the panel’s own slider names', async () => {
    const r = recorder();
    await bind('relight', 'preview').run(
      { op: 'preview', lights, original_light_pct: 50, layer: 'Bg' },
      r.ctx(ps)
    );
    expect(r.scripts).toEqual([]);
    expect(r.calls[0]).toEqual({
      tool: 'ps_relight',
      args: {
        lights: [{ left_right: 20, low_high: 70, close_far: 10, diffusion: 55, color: '#ff3366' }],
        original_lighting: 50,
        layer: 'Bg',
        preview: true,
      },
    });
    expect(problems('ps_relight', r.calls[0].args)).toEqual([]);
  });

  it('renders with the approval fields, naming the new layer', async () => {
    const r = recorder({
      ps_relight: () => ({ content: [], structuredContent: { layer_name: 'Relight Layer' } }),
    });
    const res = await bind('relight', 'render').run(
      {
        op: 'render',
        lights: [{ intensity_pct: 60 }],
        new_layer: true,
        confirm_adobe_credits: true,
      },
      r.ctx(ps)
    );
    expect(r.calls[0].args).toEqual({
      lights: [{ intensity: 60 }],
      new_layer: true,
      confirm_adobe_credits: true,
    });
    expect(res.structuredContent).toMatchObject({ layer: 'Relight Layer' });
  });

  it('refuses a render while a selection exists, and a light with two colors', async () => {
    const r = recorder();
    expect(
      await refused(bind('relight', 'render').run({ op: 'render', lights }, withSelection(r)))
    ).toBe('unsupported_op');
    expect(r.calls).toEqual([]);
    expect(
      await refused(
        bind('relight', 'preview').run(
          { op: 'preview', lights: [{ color: '#ffffff', color_kelvin: 3200 }] },
          recorder().ctx(ps)
        )
      )
    ).toBe('bad_input');
  });
});

describe('replace_sky', () => {
  it('maps the tidied fields onto Sky Replacement and names the group', async () => {
    const r = recorder({
      ps_replace_sky: () => ({
        content: [],
        structuredContent: { group_name: 'Sky Replacement Group' },
      }),
    });
    const res = await bind('replace_sky', 'replace').run(
      {
        op: 'replace',
        sky: 'Sunset Sky 003',
        shift_edge: -5,
        fade_edge: 60,
        sky_brightness: 10,
        sky_warmth: -20,
        harmonize_pct: 40,
        foreground_light_pct: 70,
        edge_light_pct: 50,
      },
      r.ctx(ps)
    );
    expect(r.calls[0]).toEqual({
      tool: 'ps_replace_sky',
      args: {
        sky: 'Sunset Sky 003',
        shift_edge: -5,
        border_smoothness: 60,
        brightness: 10,
        temperature: -20,
        harmonization_opacity: 40,
        foreground_lighting_opacity: 70,
        edge_lighting_opacity: 50,
      },
    });
    expect(problems('ps_replace_sky', r.calls[0].args)).toEqual([]);
    expect(res.structuredContent).toMatchObject({ layer: 'Sky Replacement Group' });
  });

  it('lists skies as its own op, and refuses the old magic name and two skies', async () => {
    const r = recorder();
    await bind('replace_sky', 'list_skies').run({ op: 'list_skies' }, r.ctx());
    expect(r.calls[0]).toEqual({ tool: 'ps_replace_sky', args: { sky: 'list' } });
    for (const a of [
      { op: 'replace', sky: 'List' },
      { op: 'replace', sky: 'Blue Sky 001', sky_file: 'C:/s.jpg' },
    ]) {
      expect(await refused(bind('replace_sky', 'replace').run(a, recorder().ctx(ps)))).toBe(
        'bad_input'
      );
    }
    const r2 = recorder();
    expect(
      await refused(bind('replace_sky', 'replace').run({ op: 'replace' }, withSelection(r2)))
    ).toBe('unsupported_op');
    expect(r2.calls).toEqual([]);
  });
});

describe('old calls', () => {
  it('convert exactly where the verb does the same', () => {
    expect(convertCall('ps_read_scene', { annotate: true })).toEqual({
      verb: 'read_scene',
      args: { show_boxes: true },
      exact: true,
    });
    expect(
      convertCall('ps_relight', {
        lights: [{ left_right: 30, color_kelvin: 5500, color: '#ffaa00' }],
        preview: true,
      })
    ).toEqual({
      verb: 'relight',
      args: { op: 'preview', lights: [{ from_left_pct: 30, color: '#ffaa00' }] },
      exact: true,
    });
    expect(
      convertCall('ps_relight', { lights: [{ intensity: 70 }], original_lighting: 60 })
    ).toMatchObject({
      args: { op: 'render', lights: [{ intensity_pct: 70 }], original_light_pct: 60 },
    });
    expect(convertCall('ps_replace_sky', { sky: 'list' })).toEqual({
      verb: 'replace_sky',
      args: { op: 'list_skies' },
      exact: true,
    });
    expect(
      convertCall('ps_replace_sky', { sky: 'Blue Sky 002', harmonization_opacity: 50 })
    ).toEqual({
      verb: 'replace_sky',
      args: { op: 'replace', sky: 'Blue Sky 002', harmonize_pct: 50 },
      exact: true,
    });
  });

  it('keep the estimated regions under the old name', () => {
    expect(convertCall('ps_read_scene', { save_regions: true }).exact).toBe(false);
    expect(
      convertCall('ps_read_scene', { composition_context: { profile: 'big_sky' } }).exact
    ).toBe(false);
  });
});
