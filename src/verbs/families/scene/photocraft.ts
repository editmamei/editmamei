/**
 * The scene family in PhotoCraft: read_scene measured on this computer from the document's
 * composite, with the same detectors and facets as Photoshop's; relight with PhotoCraft's own
 * Relight filter, one light, rendered on this computer.
 */
import { photoCraft } from '../../../editors/photocraft/connection.js';
import { jpegBase64 } from '../../../editors/photocraft/image.js';
import { relightLayer, relightPreview } from '../../../editors/photocraft/relight.js';
import { readSceneIn } from '../../../editors/photocraft/scene.js';
import { selectObject } from '../../../editors/photocraft/select.js';
import { direct, docIndex, E, result, str, type Args } from '../../adapters/photocraft-lib.js';
import { VerbError, type AdapterBindings, type Binding } from '../../types.js';
import { photocraftCutOut } from '../layers/cut-out-photocraft.js';
import { placeSkyFile, type OwnSkyKit } from './own-sky.js';
import { measuredScene } from './photoshop.js';

const readScene = direct(async (a, ctx) => {
  // Every call measures afresh, so refresh has nothing to change.
  const r = await readSceneIn(photoCraft(), docIndex(ctx), {
    ...(a.max_px !== undefined ? { maxPx: Number(a.max_px) } : {}),
    annotate: a.show_boxes === true,
  });
  return measuredScene({
    content: r.image ? [{ type: 'image', data: r.image, mimeType: 'image/jpeg' }] : [],
    structuredContent: r.structured,
  });
});

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * The verb's light in PhotoCraft's Relight terms. angle: 0 lights from the right, 90 from above,
 * 180 from the left, -90 from below (checked by eye). elevation: a light beside the camera stands
 * high over the photo, one behind the subject grazes it. warmth: by mired from daylight (5500 K),
 * +100 at 2000 K, -100 at 10000 K.
 *
 * Relight scales the photo by about 0.0165 x ambient + 0.0171 x intensity x sin(elevation)
 * (measured), so ambient 60 alone keeps its exposure: original_light_pct is that share of 60, and a
 * light at intensity_pct p adds about p/2 percent, the same at any elevation.
 */
export function relightParams(a: Args): Record<string, unknown> {
  const lights = (a.lights ?? []) as Args[];
  if (lights.length > 1) {
    throw new VerbError(
      `PhotoCraft’s Relight has one light and ${lights.length} were given: give one.`,
      'unsupported_field',
      { editor: E, fields: ['lights'] }
    );
  }
  const l = lights[0] ?? {};
  if (l.color !== undefined) {
    throw new VerbError(
      'PhotoCraft’s Relight has no gel color: give color_kelvin instead.',
      'unsupported_field',
      { editor: E, fields: ['lights'] }
    );
  }
  const n = (v: unknown, d: number) => (v === undefined ? d : Number(v));
  const x = (n(l.from_left_pct, 50) - 50) / 50;
  const y = (n(l.height_pct, 60) - 50) / 50;
  const angle = x === 0 && y === 0 ? 90 : Math.round((Math.atan2(y, x) * 180) / Math.PI);
  const elevation = Math.round(5 + 75 * (1 - clamp(n(l.depth_pct, 40), 0, 100) / 100));
  const mired = 1e6 / clamp(n(l.color_kelvin, 5500), 1000, 10000);
  const day = 1e6 / 5500;
  const warmth =
    mired >= day ? ((mired - day) / (500 - day)) * 100 : ((mired - day) / (day - 100)) * 100;
  const added = clamp(n(l.intensity_pct, 50), 0, 100) / 200;
  const sin = Math.sin((elevation * Math.PI) / 180);
  return {
    angle,
    elevation,
    intensity: Math.round(clamp(added / (0.0171 * sin), 0, 100)),
    ambient: Math.round(0.6 * clamp(n(a.original_light_pct, 80), 0, 100)),
    warmth: Math.round(clamp(warmth, -100, 100)),
    softness: clamp(n(l.softness_pct, 40), 1, 100),
  };
}

const relightOps: Record<string, Binding> = {
  preview: direct(async (a, ctx) => {
    const img = await relightPreview(
      photoCraft(),
      docIndex(ctx),
      str(a.layer),
      relightParams(a),
      1024
    );
    return result(
      `Relight preview, ${img.width}x${img.height}. Nothing was kept: op=render adds it.`,
      { view: 'image', width: img.width, height: img.height },
      { data: jpegBase64(img), mimeType: 'image/jpeg' }
    );
  }),
  render: direct(async (a, ctx) => {
    // PhotoCraft renders on this computer, so there are no credits to confirm.
    const r = await relightLayer(
      photoCraft(),
      docIndex(ctx),
      str(a.layer),
      relightParams(a),
      a.new_layer === true
    );
    return result(
      `${r.added ? 'Added a Relight Smart Filter to' : 'Re-lit the Relight Smart Filter on'} "${r.layer}" (filter_id ${r.filterId}); manage_filters edits or removes it.`,
      { layer: r.layer, filter_id: r.filterId, added: r.added }
    );
  }),
};

/** PhotoCraft's own sky selection goes by color and leaves the clouds, so our model picks here. */
const ownSky: OwnSkyKit = {
  measure: photocraftCutOut.measure,
  pick: async (ctx) => {
    await selectObject(photoCraft(), docIndex(ctx), { sky: true });
  },
};

export const photocraftScene: AdapterBindings = {
  read_scene: { default: readScene },
  relight: relightOps,
  replace_sky: {
    replace: direct((a, ctx) => placeSkyFile(a, ctx, ownSky, E, 'PhotoCraft')),
  },
};
