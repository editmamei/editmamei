/**
 * Old calls to the tools the retouch family replaces, as their verb calls (convert.ts). Each
 * returns undefined when the verb would do something else: a field it has no place for (a named
 * placement, a fill opacity), or a value other than the old default for a setting it leaves out.
 */
import { keep, only, to, withDocument, type Conversion } from '../../convert-util.js';

type Args = Record<string, unknown>;

/** True when each of `keys` is unset or at the old tool's default (the verb's own). */
const inPlace = (a: Args) =>
  a.apply_to_active_layer !== undefined ? { in_place: a.apply_to_active_layer } : {};

function psRetouch(a: Args) {
  const common = ['method', 'apply_to_active_layer'];
  if (a.method === 'content_aware_fill') {
    const own = ['color_adaptation', 'rotate', 'scale', 'mirror', 'opacity', 'blend_mode'];
    if (!only(a, [...common, ...own])) return undefined;
    const out: Args = { op: 'fill', ...inPlace(a) };
    for (const k of own) if (a[k] !== undefined) out[k] = a[k];
    return to('retouch', out);
  }
  const op = a.method === 'patch' ? 'patch' : a.method === 'content_aware_move' ? 'move' : '';
  if (!op || typeof a.offset_x !== 'number' || typeof a.offset_y !== 'number') return undefined;
  const own = op === 'patch' ? ['use_source'] : ['reshuffle'];
  const used = [...common, 'offset_x', 'offset_y', 'patch_structure', 'patch_color'];
  const tuning = ['heal_smooth_factor', 'sample_all_layers', 'transparent'];
  if (!only(a, [...used, ...tuning, ...own])) return undefined;
  return to('retouch', {
    op,
    offset_px: [a.offset_x, a.offset_y],
    ...(a.patch_structure !== undefined ? { structure: a.patch_structure } : {}),
    ...(a.patch_color !== undefined ? { color_amount: a.patch_color } : {}),
    ...(a.heal_smooth_factor !== undefined ? { smoothing: a.heal_smooth_factor } : {}),
    ...(a.sample_all_layers !== undefined ? { sample_all_layers: a.sample_all_layers } : {}),
    ...(a.transparent !== undefined ? { respect_transparency: a.transparent } : {}),
    ...(a.use_source !== undefined ? { use_source: a.use_source } : {}),
    ...(a.reshuffle !== undefined ? { reshuffle: a.reshuffle } : {}),
    ...inPlace(a),
  });
}

function gimpRetouch(a: Args) {
  const base: Args = withDocument('gimp', {
    image: a.image,
    ...(a.layer !== undefined ? { layer: a.layer } : {}),
    ...(a.target !== undefined ? { in_place: a.target === 'in_place' } : {}),
  });
  if (a.method === 'spot_heal') {
    if (!only(a, ['image', 'layer', 'method', 'spots', 'target'])) return undefined;
    const spots = a.spots as { x: number; y: number; radius: number }[] | undefined;
    if (!Array.isArray(spots)) return undefined;
    return to('retouch', {
      ...base,
      op: 'spot_heal',
      spots: spots.map((s) => ({ x: s.x, y: s.y, radius_px: s.radius })),
    });
  }
  if (a.method !== 'heal' && a.method !== 'clone') return undefined;
  const fields = ['image', 'layer', 'method', 'points', 'source', 'source_offset'];
  if (!only(a, [...fields, 'brush_size', 'hardness', 'target'])) return undefined;
  const points = a.points as number[][] | undefined;
  if (!Array.isArray(points) || !Array.isArray(points[0])) return undefined;
  const src = a.source as { x: number; y: number } | undefined;
  const off = a.source_offset as { dx: number; dy: number } | undefined;
  if (!src === !off) return undefined;
  const offsetPx = off ? [off.dx, off.dy] : [src!.x - points[0][0], src!.y - points[0][1]];
  return to('retouch', {
    ...base,
    op: a.method,
    points,
    offset_px: offsetPx,
    ...(a.brush_size !== undefined ? { size_px: a.brush_size } : {}),
    ...(typeof a.hardness === 'number'
      ? { hardness_pct: Math.round(a.hardness * 10000) / 100 }
      : {}),
  });
}

function psDetect(a: Args) {
  const fields = ['target', 'max_dimension', 'face_threshold', 'object_threshold'];
  if (!only(a, [...fields, 'max_objects', 'annotate'])) return undefined;
  const kind = (a.target as string | undefined) ?? 'both';
  // The kind it doesn't look for ignored its threshold.
  const face = kind === 'objects' ? undefined : a.face_threshold;
  const object = kind === 'faces' ? undefined : a.object_threshold;
  // One confidence when both kinds agree; otherwise each kind keeps its own.
  const same = kind === 'both' ? face !== undefined && face === object : false;
  const single = kind === 'both' ? undefined : (face ?? object);
  return to('find_objects', {
    ...(a.target !== undefined ? { kind } : {}),
    ...(same ? { min_confidence: face } : {}),
    ...(single !== undefined ? { min_confidence: single } : {}),
    ...(kind === 'both' && !same && face !== undefined ? { min_face_confidence: face } : {}),
    ...(kind === 'both' && !same && object !== undefined ? { min_object_confidence: object } : {}),
    ...(a.max_dimension !== undefined ? { max_px: a.max_dimension } : {}),
    ...(a.max_objects !== undefined ? { max_objects: a.max_objects } : {}),
    ...(a.annotate !== undefined ? { show_boxes: a.annotate } : {}),
  });
}

/** Why blur_background and spotlight have no one-call home: each is two verb calls now. */
export const EDIT_OBJECT_TWO_STEPS: Record<string, string> = {
  blur_background:
    'blur_background is two calls now: select mode=named_object with the label and invert true, then add_effect type=gaussian_blur on that selection',
  spotlight:
    'spotlight is two calls now: select mode=named_object with the label and invert true, then add_adjustment (curves or exposure, darker) on that selection',
};

/**
 * The old object tool. remove is retouch fill on the object by name (it filled the object's box);
 * blur_background and spotlight are a named-object selection plus an effect or an adjustment.
 */
function psEditObject(a: Args) {
  if (typeof a.op === 'string' && Object.hasOwn(EDIT_OBJECT_TWO_STEPS, a.op)) {
    return keep('ps_edit_object', EDIT_OBJECT_TWO_STEPS[a.op]);
  }
  if (a.op !== 'remove' || typeof a.label !== 'string') return undefined;
  if (!only(a, ['op', 'label', 'all', 'amount', 'object_threshold', 'max_dimension'])) {
    return undefined;
  }
  return to('retouch', {
    op: 'fill',
    object: {
      label: a.label,
      ...(a.all === true ? { which: 'all' } : {}),
      ...(a.object_threshold !== undefined ? { min_confidence: a.object_threshold } : {}),
      ...(a.max_dimension !== undefined ? { max_px: a.max_dimension } : {}),
    },
    around: 'box',
  });
}

export const RETOUCH_CONVERSIONS: Record<string, Conversion> = {
  ps_retouch: psRetouch,
  ps_edit_object: psEditObject,
  gimp_retouch: gimpRetouch,
  ps_detect: psDetect,
};
