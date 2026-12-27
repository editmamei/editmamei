/**
 * The scene family in Photoshop: read_scene keeps the measured part of the scene
 * read (boxes, horizon, tonal zones) and drops the estimated regions; relight and replace_sky run
 * Photoshop's Relight and Sky Replacement. Both work on the whole image, so they refuse while a
 * selection exists rather than ignore it.
 */
import { VerbError, type AdapterBindings, type Binding } from '../../types.js';
import { sc } from '../../adapters/util.js';
import type { ToolResult } from '../../../core/tool-registry.js';
import { defaultSkyPreset, loadSkyPresets, matchSkyPreset } from '../../../utils/sky-presets.js';
import { cutSky, OWN_CUT_TOOL } from '../core/photoshop.js';
import { photoshopCutOut } from '../layers/cut-out-photoshop.js';
import { placeOwnSky, type NewSky, type OwnSkyKit } from './own-sky.js';
import { boxOf, namedLayer, refuseWithSelection, tally } from '../retouch/photoshop.js';

type Args = Record<string, unknown>;

const bind = (tool: string, run: Binding['run'], extra: Partial<Binding> = {}): Binding => ({
  tool,
  run,
  ...extra,
});

const round2 = (v: unknown) => Math.round(Number(v) * 100) / 100;

// ── read_scene ──────────────────────────────────────────────────────────────

const HORIZON_MISSING: Record<string, string> = {
  'no-row-profile': "the photo's rows couldn't be measured",
  'no-luminance-crossing': 'there is no clear step in brightness between sky and ground',
  'dominant-subject': 'a large subject fills the frame where the horizon would be',
};

type Zone = { lower?: number; upper?: number; coverage?: number };

/** ps_read_scene's result, keeping only what it measures. */
export function measuredScene(r: ToolResult): ToolResult {
  const s = sc(r);
  const subjects = (s.subjects as Record<string, unknown>[] | undefined) ?? [];
  const objects = subjects.map((o) => ({
    label: String(o.label),
    box: boxOf(o.bbox),
    confidence: round2(o.confidence),
    main: o.is_main === true,
  }));
  const faces = ((s.faces as Record<string, unknown>[] | undefined) ?? []).map((f) => ({
    box: boxOf(f.bbox),
    confidence: round2(f.confidence),
    primary: f.is_primary === true,
  }));
  const h = (s.horizon ?? {}) as Record<string, unknown>;
  const horizon =
    h.detected === true
      ? {
          found: true,
          y: Math.round(Number(h.y)),
          placement_pct: Math.round(Number(h.placement) * 100),
          confidence: round2(h.confidence),
        }
      : { found: false, reason: String(h.reason ?? 'unknown') };
  const zones = (s.tonal_zones ?? {}) as Record<string, Zone>;
  const tonal: Record<string, { lower: number; upper: number; share_pct: number }> = {};
  for (const k of ['shadows', 'midtones', 'highlights']) {
    const z = zones[k];
    if (!z) continue;
    tonal[k] = {
      lower: Number(z.lower),
      upper: Number(z.upper),
      share_pct: Math.round(Number(z.coverage) * 100),
    };
  }

  const t = tally(objects);
  const parts = [
    `${objects.length} object${objects.length === 1 ? '' : 's'}${t ? ` (${t})` : ''}`,
    `${faces.length} face${faces.length === 1 ? '' : 's'}`,
    horizon.found
      ? `horizon at y=${horizon.y} (${horizon.placement_pct}% down, confidence ${horizon.confidence})`
      : `no horizon: ${HORIZON_MISSING[String(horizon.reason)] ?? String(horizon.reason)}`,
  ];
  if (tonal.shadows && tonal.highlights) {
    parts.push(
      `${tonal.shadows.share_pct}% shadows (0-${tonal.shadows.upper}), ${tonal.highlights.share_pct}% highlights (${tonal.highlights.lower}-255)`
    );
  }
  const text = `${parts.join('; ')}. Boxes are {x, y, width, height} in document pixels.`;
  const images = (r.content ?? []).filter((c) => c.type === 'image');
  return {
    content: [...images, { type: 'text', text }],
    structuredContent: {
      ...(s.doc ? { size: s.doc } : {}),
      objects,
      faces,
      horizon,
      tonal_zones: tonal,
    },
  };
}

const readScene = bind('ps_read_scene', async (a, ctx) => {
  const r = await ctx.invoke('ps_read_scene', {
    ...(a.show_boxes !== undefined ? { annotate: a.show_boxes } : {}),
    ...(a.max_px !== undefined ? { max_dimension: a.max_px } : {}),
    ...(a.refresh !== undefined ? { refresh: a.refresh } : {}),
  });
  return r.isError ? r : measuredScene(r);
});

// ── relight ─────────────────────────────────────────────────────────────────

const LIGHT_FIELDS: [string, string][] = [
  ['from_left_pct', 'left_right'],
  ['height_pct', 'low_high'],
  ['depth_pct', 'close_far'],
  ['intensity_pct', 'intensity'],
  ['softness_pct', 'diffusion'],
  ['color_kelvin', 'color_kelvin'],
  ['color', 'color'],
];

/** The verb's lights in the Relight panel's own slider names. */
export function relightLights(lights: unknown): Args[] {
  return (lights as Args[]).map((l, i) => {
    if (l.color !== undefined && l.color_kelvin !== undefined) {
      throw new VerbError(
        `Light ${i + 1} sets both color and color_kelvin; give one.`,
        'bad_input'
      );
    }
    const out: Args = {};
    for (const [mine, theirs] of LIGHT_FIELDS) if (l[mine] !== undefined) out[theirs] = l[mine];
    return out;
  });
}

function relightArgs(a: Args): Args {
  return {
    lights: relightLights(a.lights),
    ...(a.original_light_pct !== undefined ? { original_lighting: a.original_light_pct } : {}),
    ...(typeof a.layer === 'string' ? { layer: a.layer } : {}),
  };
}

const relightOps: Record<string, Binding> = {
  preview: bind('ps_relight', async (a, ctx) =>
    ctx.invoke('ps_relight', { ...relightArgs(a), preview: true })
  ),
  render: bind('ps_relight', async (a, ctx) => {
    await refuseWithSelection(ctx, 'A Relight render lights the whole layer');
    const r = await ctx.invoke('ps_relight', {
      ...relightArgs(a),
      ...(a.new_layer !== undefined ? { new_layer: a.new_layer } : {}),
      ...(a.confirm_adobe_credits !== undefined
        ? { confirm_adobe_credits: a.confirm_adobe_credits }
        : {}),
    });
    return namedLayer(r, 'layer_name');
  }),
};

// ── replace_sky ─────────────────────────────────────────────────────────────

const SKY_FIELDS: [string, string][] = [
  ['sky', 'sky'],
  ['sky_file', 'sky_file'],
  ['shift_edge', 'shift_edge'],
  ['fade_edge', 'border_smoothness'],
  ['sky_brightness', 'brightness'],
  ['sky_warmth', 'temperature'],
  ['harmonize_pct', 'harmonization_opacity'],
  ['foreground_light_pct', 'foreground_lighting_opacity'],
  ['edge_light_pct', 'edge_lighting_opacity'],
  ['sky_name', 'sky_name'],
];

export function replaceSkyArgs(a: Args): Args {
  if (a.sky !== undefined && a.sky_file !== undefined) {
    throw new VerbError('Give sky or sky_file, not both.', 'bad_input');
  }
  if (typeof a.sky === 'string' && a.sky.trim().toLowerCase() === 'list') {
    throw new VerbError('op=list_skies names the built-in skies.', 'bad_input');
  }
  const out: Args = {};
  for (const [mine, theirs] of SKY_FIELDS) if (a[mine] !== undefined) out[theirs] = a[mine];
  return out;
}

/** What Sky Replacement says when Photoshop has no sky model, or finds no sky. */
const NO_SKY_MODEL = /Sky Replacement returned no result/;

const ownSky: OwnSkyKit = {
  measure: photoshopCutOut.measure,
  placingDeselects: true,
  pick: async (ctx) => {
    await cutSky(ctx, 'replace');
  },
};

/** The file ps_replace_sky would have used: it has checked by now that the sky asked for exists. */
function skyFileOf(a: Args): NewSky | undefined {
  if (typeof a.sky_file === 'string') return { file: a.sky_file };
  const skies = loadSkyPresets();
  const sky = typeof a.sky === 'string' ? matchSkyPreset(skies, a.sky) : defaultSkyPreset(skies);
  return sky && { file: sky.file, onlySky: true };
}

const replaceSkyOps: Record<string, Binding> = {
  replace: bind('ps_replace_sky', async (a, ctx) => {
    const args = replaceSkyArgs(a);
    await refuseWithSelection(ctx, 'Sky Replacement finds the sky in the whole image');
    const r = await ctx.invoke('ps_replace_sky', args);
    const said = r.content?.find((c) => c.type === 'text');
    if (r.isError && said?.type === 'text' && NO_SKY_MODEL.test(said.text)) {
      const sky = ctx.has(OWN_CUT_TOOL) ? skyFileOf(a) : undefined;
      if (sky) return placeOwnSky(a, ctx, ownSky, sky);
    }
    return namedLayer(r, 'group_name');
  }),
  list_skies: bind('ps_replace_sky', (_a, ctx) => ctx.invoke('ps_replace_sky', { sky: 'list' })),
};

export const photoshopScene: AdapterBindings = {
  read_scene: { default: readScene },
  relight: relightOps,
  replace_sky: replaceSkyOps,
};
