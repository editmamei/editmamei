/**
 * Old calls to the tools the scene family replaces, as their verb calls (convert.ts). Each returns
 * undefined when the verb would do something else: the scene read's estimated regions, a sky's
 * cosmetic label, or a setting the verb leaves at the old default.
 */
import { only, to, type Conversion } from '../../convert-util.js';

type Args = Record<string, unknown>;

function psReadScene(a: Args) {
  if (!only(a, ['annotate', 'refresh', 'save_regions', 'max_dimension'])) return undefined;
  // The scene read's estimated regions have no verb form.
  if (a.save_regions === true) return undefined;
  if (!only(a, ['annotate', 'refresh', 'save_regions', 'max_dimension'])) return undefined;
  return to('read_scene', {
    ...(a.annotate !== undefined ? { show_boxes: a.annotate } : {}),
    ...(a.max_dimension !== undefined ? { max_px: a.max_dimension } : {}),
    ...(a.refresh !== undefined ? { refresh: a.refresh } : {}),
  });
}

const LIGHT: [string, string][] = [
  ['left_right', 'from_left_pct'],
  ['low_high', 'height_pct'],
  ['close_far', 'depth_pct'],
  ['intensity', 'intensity_pct'],
  ['diffusion', 'softness_pct'],
  ['color_kelvin', 'color_kelvin'],
  ['color', 'color'],
];
const OLD_LIGHT = LIGHT.map(([old]) => old);

function psRelight(a: Args) {
  const fields = ['lights', 'original_lighting', 'layer', 'preview'];
  if (!only(a, [...fields, 'new_layer', 'confirm_adobe_credits'])) return undefined;
  if (!Array.isArray(a.lights)) return undefined;
  const preview = a.preview === true;
  if (preview && (a.new_layer !== undefined || a.confirm_adobe_credits !== undefined)) {
    return undefined;
  }
  const lights: Args[] = [];
  for (const l of a.lights as Args[]) {
    if (typeof l !== 'object' || l === null) return undefined;
    if (!only(l, OLD_LIGHT)) return undefined;
    const out: Args = {};
    for (const [old, now] of LIGHT) if (l[old] !== undefined) out[now] = l[old];
    // The old tool ignored color_kelvin when color was given; the verb takes one.
    if (out.color !== undefined) delete out.color_kelvin;
    lights.push(out);
  }
  return to('relight', {
    op: preview ? 'preview' : 'render',
    lights,
    ...(a.original_lighting !== undefined ? { original_light_pct: a.original_lighting } : {}),
    ...(a.layer !== undefined ? { layer: a.layer } : {}),
    ...(!preview && a.new_layer !== undefined ? { new_layer: a.new_layer } : {}),
    ...(!preview && a.confirm_adobe_credits !== undefined
      ? { confirm_adobe_credits: a.confirm_adobe_credits }
      : {}),
  });
}

const SKY: [string, string][] = [
  ['sky', 'sky'],
  ['sky_file', 'sky_file'],
  ['shift_edge', 'shift_edge'],
  ['border_smoothness', 'fade_edge'],
  ['brightness', 'sky_brightness'],
  ['temperature', 'sky_warmth'],
  ['harmonization_opacity', 'harmonize_pct'],
  ['foreground_lighting_opacity', 'foreground_light_pct'],
  ['edge_lighting_opacity', 'edge_light_pct'],
  ['sky_name', 'sky_name'],
];
const OLD_SKY = SKY.map(([old]) => old);

function psReplaceSky(a: Args) {
  if (!only(a, OLD_SKY)) return undefined;
  const list = typeof a.sky === 'string' && a.sky.trim().toLowerCase() === 'list';
  if (list && a.sky_file === undefined) {
    return only(a, ['sky']) ? to('replace_sky', { op: 'list_skies' }) : undefined;
  }
  const out: Args = { op: 'replace' };
  for (const [old, now] of SKY) if (a[old] !== undefined) out[now] = a[old];
  // The old tool took sky_file over sky; the verb takes one.
  if (out.sky_file !== undefined) delete out.sky;
  return to('replace_sky', out);
}

export const SCENE_CONVERSIONS: Record<string, Conversion> = {
  ps_read_scene: psReadScene,
  ps_relight: psRelight,
  ps_replace_sky: psReplaceSky,
};
