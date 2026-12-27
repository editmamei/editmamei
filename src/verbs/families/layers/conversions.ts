/**
 * Old layer tool calls as their verb calls (convert.ts). Each returns undefined when the verb
 * would act differently, so the call is kept under its old name.
 */
import { only, rgbHex, to, withDocument, type Conversion } from '../../convert-util.js';

type Args = Record<string, unknown>;

const set = (out: Args, key: string, v: unknown) => {
  if (v !== undefined) out[key] = v;
};

/** The old layer style's own fields, by the style they applied to. */
const STYLE_OLD_FIELDS: Record<string, string[]> = {
  drop_shadow: ['angle', 'distance', 'spread', 'size'],
  inner_shadow: ['angle', 'distance', 'spread', 'size'],
  outer_glow: ['glow_size', 'glow_spread'],
  inner_glow: ['glow_size', 'glow_spread'],
  stroke: ['stroke_size', 'stroke_position'],
  color_overlay: [],
};

/**
 * ps_add_layer_style. Its opacity 50 and black, for every style, are passed on, since the verb's
 * own defaults differ for some styles; the rest of its defaults are the verb's. A field that
 * style didn't use was ignored by the old tool and is refused by the verb, so such a call is kept.
 * The old tool wiped the layer's other styles; the verb keeps them, which is the fix.
 */
function psAddLayerStyle(a: Args) {
  const style = String(a.style);
  const own = STYLE_OLD_FIELDS[style];
  if (!own || !only(a, ['style', 'color', 'opacity', ...own])) return undefined;
  const c = a.color as { r?: unknown; g?: unknown; b?: unknown } | undefined;
  const out: Args = {
    op: 'add',
    style,
    color: c ? rgbHex(c.r, c.g, c.b) : '#000000',
    opacity: a.opacity ?? 50,
  };
  if (style === 'stroke') {
    set(out, 'size_px', a.stroke_size);
    set(out, 'position', a.stroke_position);
  } else if (style === 'outer_glow' || style === 'inner_glow') {
    set(out, 'size_px', a.glow_size);
    set(out, 'spread_percent', a.glow_spread);
  } else if (style !== 'color_overlay') {
    set(out, 'angle_degrees', a.angle);
    set(out, 'distance_px', a.distance);
    set(out, 'spread_percent', a.spread);
    set(out, 'size_px', a.size);
  }
  return to('layer_style', out);
}

function psConvertToSmartObject(a: Args) {
  if (!only(a, ['mode'])) return undefined;
  return to('smart_object', { op: a.mode === 'new_via_copy' ? 'copy' : 'convert' });
}

/** One old transform call (Photoshop's paired fields or GIMP's points) as transform_layer. */
function transform(a: Args, pair: (name: string) => [unknown, unknown] | undefined) {
  const out: Args = { op: a.op };
  switch (a.op) {
    case 'fit':
      if (!only(a, ['op', 'mode'])) return undefined;
      if (a.mode === 'fill') out.cover = true;
      return out;
    case 'scale': {
      if (!only(a, ['op', 'scale_percent', 'scale_x_percent', 'scale_y_percent', 'center_anchor']))
        return undefined;
      set(out, 'percent', a.scale_percent);
      set(out, 'width_percent', a.scale_x_percent);
      set(out, 'height_percent', a.scale_y_percent);
      if (a.center_anchor === false) out.anchor = 'top_left';
      return out;
    }
    case 'move': {
      const delta = pair('delta');
      const absolute = pair('absolute');
      const center = pair('center_on');
      const given = [delta, absolute, center].filter(Boolean);
      if (given.length !== 1) return undefined;
      if (delta) out.by = delta;
      if (absolute) out.to = absolute;
      if (center) Object.assign(out, { to: center, anchor: 'center' });
      return out;
    }
    case 'rotate':
      if (!only(a, ['op', 'degrees'])) return undefined;
      return { op: 'rotate', angle_degrees: a.degrees };
    case 'flip':
      if (!only(a, ['op', 'axis'])) return undefined;
      return { op: 'flip', direction: a.axis };
    case 'skew':
      if (!only(a, ['op', 'skew_h_degrees', 'skew_v_degrees'])) return undefined;
      set(out, 'horizontal_degrees', a.skew_h_degrees);
      set(out, 'vertical_degrees', a.skew_v_degrees);
      return out;
    case 'free':
      if (!only(a, ['op', 'scale_x_percent', 'scale_y_percent', 'degrees', 'offset_x', 'offset_y']))
        return undefined;
      set(out, 'width_percent', a.scale_x_percent);
      set(out, 'height_percent', a.scale_y_percent);
      set(out, 'angle_degrees', a.degrees);
      if (a.offset_x !== undefined || a.offset_y !== undefined) {
        out.by = [a.offset_x ?? 0, a.offset_y ?? 0];
      }
      return out;
  }
  return undefined;
}

const MOVE_FIELDS_PS = [
  'op',
  'delta_x',
  'delta_y',
  'absolute_x',
  'absolute_y',
  'center_on_x',
  'center_on_y',
];

function psTransformLayer(a: Args) {
  if (a.op === 'move') {
    if (!only(a, MOVE_FIELDS_PS)) return undefined;
    // A pair with one half missing was refused by the old tool.
    for (const n of ['delta', 'absolute', 'center_on'])
      if ((a[`${n}_x`] === undefined) !== (a[`${n}_y`] === undefined)) return undefined;
  }
  const out = transform(a, (n) =>
    a[`${n}_x`] === undefined ? undefined : [a[`${n}_x`], a[`${n}_y`]]
  );
  return out ? to('transform_layer', out) : undefined;
}

/** The ops that resample pixels; a move or a flip moves them whole. */
const RESAMPLING = new Set(['scale', 'fit', 'rotate', 'skew', 'free']);

function gimpTransformLayer(a: Args) {
  // A layer id has no place on the verb. Interpolation counts for the ops that resample; GIMP's
  // default, cubic, is the verb's.
  const { image, layer, interpolation, ...rest } = a;
  if (rest.layer_id !== undefined) return undefined;
  if (a.op === 'move' && !only(rest, ['op', 'delta', 'absolute', 'center_on'])) return undefined;
  const out = transform(rest, (n) => {
    const p = rest[n] as { x?: unknown; y?: unknown } | undefined;
    return p ? [p.x, p.y] : undefined;
  });
  if (!out) return undefined;
  if (interpolation !== undefined && interpolation !== 'cubic' && RESAMPLING.has(String(a.op))) {
    out.interpolation = interpolation;
  }
  return to(
    'transform_layer',
    withDocument('gimp', { image, ...(layer !== undefined ? { layer } : {}), ...out })
  );
}

/** gimp_place_image: x and y were already the top-left corner. */
function gimpPlaceImage(a: Args) {
  if (!only(a, ['image', 'file_path', 'x', 'y', 'width', 'height', 'name', 'position'])) {
    return undefined;
  }
  // Index 0 is the top, which is where the verb puts the layer.
  if (a.position !== undefined && a.position !== 0) return undefined;
  const out: Args = withDocument('gimp', { image: a.image, op: 'file', file_path: a.file_path });
  if (a.x !== undefined || a.y !== undefined) out.at = [a.x ?? 0, a.y ?? 0];
  set(out, 'width_px', a.width);
  set(out, 'height_px', a.height);
  set(out, 'name', a.name);
  return to('place_image', out);
}

const CHANNEL: Record<string, string> = { alpha: 'saved' };

function psApplyImage(a: Args) {
  const allowed = [
    'source_layer',
    'source_channel',
    'source_alpha_name',
    'blend',
    'opacity',
    'apply_to_active_layer',
  ];
  if (!only(a, allowed)) return undefined;
  const out: Args = { op: 'apply', blend_mode: a.blend === 'add' ? 'linear_dodge' : a.blend };
  set(out, 'source', a.source_layer);
  if (a.source_channel !== undefined)
    out.channel = CHANNEL[String(a.source_channel)] ?? a.source_channel;
  set(out, 'selection_name', a.source_alpha_name);
  set(out, 'opacity', a.opacity);
  set(out, 'in_place', a.apply_to_active_layer);
  return to('apply_image', out);
}

function psCalculations(a: Args) {
  const allowed = ['blend', 'opacity'];
  for (const n of ['1', '2'])
    allowed.push(`source${n}_layer`, `source${n}_channel`, `source${n}_alpha_name`);
  if (!only(a, allowed)) return undefined;
  const out: Args = {
    op: 'calculations',
    blend_mode: a.blend === 'add' ? 'linear_dodge' : a.blend,
  };
  set(out, 'source', a.source1_layer);
  out.channel = CHANNEL[String(a.source1_channel ?? 'red')] ?? a.source1_channel ?? 'red';
  set(out, 'selection_name', a.source1_alpha_name);
  set(out, 'source2', a.source2_layer);
  out.channel2 = CHANNEL[String(a.source2_channel ?? 'red')] ?? a.source2_channel ?? 'red';
  set(out, 'selection_name2', a.source2_alpha_name);
  set(out, 'opacity', a.opacity);
  return to('apply_image', out);
}

export const LAYERS_CONVERSIONS: Record<string, Conversion> = {
  ps_add_layer_style: psAddLayerStyle,
  ps_convert_to_smart_object: psConvertToSmartObject,
  ps_transform_layer: psTransformLayer,
  gimp_transform_layer: gimpTransformLayer,
  // ps_place_image put the image's center at an offset from the canvas center, and its size
  // isn't known before it is placed: no exact top-left `at`. Kept under its old name.
  ps_place_image: () => undefined,
  gimp_place_image: gimpPlaceImage,
  ps_apply_image: psApplyImage,
  ps_calculations: psCalculations,
};
