/**
 * Old calls to the tools the adjust verbs replace, rewritten as verb calls (convert.ts). Each one
 * converts only what the verb runs the same way, and returns undefined otherwise.
 */
import {
  only,
  pickDefined,
  rgbHex,
  to,
  withDocument,
  type Conversion,
  type Converted,
} from '../../convert-util.js';
import { BLEND } from '../../adapters/photoshop-lib.js';
import { GIMP_BLEND } from '../core/gimp.js';
import { GIMP_STYLE_SIZE_PER_RADIUS as PER } from '../core/gimp-read.js';
import {
  colorCorrection,
  featherFor,
  midpointFor,
  thresholdFor,
  vignetteAmount,
} from './gimp-scales.js';

export { vignetteAmount };

type Args = Record<string, unknown>;

const PS_BLEND = Object.fromEntries(Object.entries(BLEND).map(([v, ps]) => [ps, v]));
const FROM_GIMP_BLEND = Object.fromEntries(Object.entries(GIMP_BLEND).map(([v, g]) => [g, v]));

/** Rename the fields set, `[old, new]`, leaving out the ones not set. */
function renamed(a: Args, pairs: [string, string][]): Args {
  const out: Args = {};
  for (const [from, field] of pairs) if (a[from] !== undefined) out[field] = a[from];
  return out;
}

const REMOVE_BLUR: Record<string, string> = {
  gaussianBlur: 'gaussian',
  lensBlur: 'lens',
  motionBlur: 'motion',
};

const FILTER_BASE = ['op', 'type', 'apply_to_active_layer', 'as_smart_filter'];

/** The types that pick their filter with mode. */
const MODE_TYPES = ['pixelate', 'distort', 'stylize', 'render', 'other', 'denoise', 'blur'];

/** The fields each distort mode takes besides mode. */
const DISTORT_FIELDS: Record<string, string[]> = {
  twirl: ['angle'],
  ripple: ['amount', 'size'],
  zigzag: ['amount', 'ridges'],
  wave: [
    'scale_horizontal',
    'scale_vertical',
    'random_seed',
    'undefined_areas',
    'generators',
    'wavelength_min',
    'wavelength_max',
    'amplitude_min',
    'amplitude_max',
  ],
  polar: ['conversion'],
};

const ANGLES = ['angle_1', 'angle_2', 'angle_3', 'angle_4'];
const HALFTONE_ANGLES = [108, 162, 90, 45];

/** The fields each stylize mode takes besides mode. */
const STYLIZE_FIELDS: Record<string, string[]> = {
  emboss: ['angle', 'amount', 'height'],
  wind: ['wind_method', 'wind_direction'],
  trace_contour: ['edge', 'level'],
  tiles: ['offset', 'number'],
};

/** ps_filter's op=apply, one type at a time: the fields each takes, and the add_effect call. */
function filterEffect(a: Args): Args | undefined {
  const ok = (fields: string[]) =>
    only(a, [...FILTER_BASE, ...(MODE_TYPES.includes(String(a.type)) ? ['mode'] : []), ...fields]);
  switch (a.type) {
    case 'gaussian_blur':
    case 'high_pass':
      return ok(['radius'])
        ? { type: a.type, ...renamed(a, [['radius', 'radius_px']]) }
        : undefined;
    case 'lens_blur':
      return ok([
        'radius',
        'iris_shape',
        'depth_source',
        'iris_blade_curvature',
        'iris_rotation',
        'specular_brightness',
        'specular_threshold',
        'noise_amount',
        'noise_distribution',
        'noise_monochromatic',
        'focal_distance',
        'invert_depth',
      ])
        ? {
            type: a.type,
            ...renamed(a, [
              ['radius', 'radius_px'],
              ['iris_shape', 'iris_shape'],
              ['iris_blade_curvature', 'iris_curvature'],
              ['iris_rotation', 'iris_rotation_degrees'],
              ['specular_brightness', 'specular_brightness'],
              ['specular_threshold', 'specular_threshold'],
              ['noise_amount', 'amount'],
              ['noise_distribution', 'distribution'],
              ['noise_monochromatic', 'monochrome'],
              ['focal_distance', 'focal_distance'],
              ['invert_depth', 'invert_depth'],
            ]),
            ...(a.depth_source !== undefined
              ? { depth_source: a.depth_source === 'layerMask' ? 'layer_mask' : a.depth_source }
              : {}),
          }
        : undefined;
    case 'motion_blur':
      return ok(['radius', 'angle'])
        ? {
            type: 'motion_blur',
            ...renamed(a, [
              ['radius', 'length_px'],
              ['angle', 'angle_degrees'],
            ]),
          }
        : undefined;
    case 'radial_blur':
      return ok(['amount', 'method', 'quality', 'center_x', 'center_y'])
        ? {
            type: 'radial_blur',
            ...renamed(a, [
              ['amount', 'amount'],
              ['method', 'style'],
              ['quality', 'render_quality'],
            ]),
            ...(a.center_x !== undefined || a.center_y !== undefined
              ? {
                  center_percent: [
                    Number(a.center_x ?? 0.5) * 100,
                    Number(a.center_y ?? 0.5) * 100,
                  ],
                }
              : {}),
          }
        : undefined;
    case 'sharpen':
      return ok(['amount', 'radius', 'threshold'])
        ? {
            type: 'sharpen',
            ...renamed(a, [
              ['amount', 'amount'],
              ['radius', 'radius_px'],
              ['threshold', 'threshold'],
            ]),
          }
        : undefined;
    case 'smart_sharpen':
      return ok([
        'amount',
        'radius',
        'remove_mode',
        'motion_angle',
        'shadow_fade',
        'shadow_tonal_width',
        'shadow_radius',
        'highlight_fade',
        'highlight_tonal_width',
        'highlight_radius',
      ])
        ? {
            type: 'smart_sharpen',
            ...renamed(a, [
              ['amount', 'amount'],
              ['radius', 'radius_px'],
              ['motion_angle', 'angle_degrees'],
              ['shadow_fade', 'shadow_fade'],
              ['shadow_tonal_width', 'shadow_width'],
              ['shadow_radius', 'shadow_radius_px'],
              ['highlight_fade', 'highlight_fade'],
              ['highlight_tonal_width', 'highlight_width'],
              ['highlight_radius', 'highlight_radius_px'],
            ]),
            ...(a.remove_mode !== undefined
              ? { remove_blur: REMOVE_BLUR[String(a.remove_mode)] }
              : {}),
          }
        : undefined;
    case 'noise':
      return ok(['amount', 'distribution', 'monochromatic'])
        ? {
            type: 'add_noise',
            ...renamed(a, [
              ['amount', 'amount'],
              ['monochromatic', 'monochrome'],
            ]),
            ...(a.distribution !== undefined
              ? { distribution: String(a.distribution).toLowerCase() }
              : {}),
          }
        : undefined;
    case 'reduce_noise':
      return ok([
        'strength',
        'preserve_details',
        'color_noise',
        'sharpen_details',
        'remove_jpeg_artifact',
        'per_channel',
      ])
        ? {
            type: 'noise_reduction',
            ...pickDefined(a, [
              'strength',
              'preserve_details',
              'color_noise',
              'sharpen_details',
              'remove_jpeg_artifact',
              'per_channel',
            ]),
          }
        : undefined;
    case 'pixelate': {
      const size = a.mode === 'color_halftone' ? 'max_radius' : 'cell_size';
      const angles = a.mode === 'color_halftone' ? ANGLES.filter((k) => a[k] !== undefined) : [];
      return ok([size, ...angles])
        ? {
            type: 'pixelate',
            style: a.mode,
            ...renamed(a, [[size, 'cell_size_px']]),
            // The four angles are one field: the ones left out keep Photoshop's defaults.
            ...(angles.length
              ? { screen_angles_degrees: ANGLES.map((k, i) => a[k] ?? HALFTONE_ANGLES[i]) }
              : {}),
          }
        : undefined;
    }
    case 'distort':
      return ok(DISTORT_FIELDS[String(a.mode)] ?? ['amount'])
        ? {
            type: 'distort',
            style: a.mode,
            ...renamed(a, [
              ['angle', 'angle_degrees'],
              ['amount', 'amount'],
              ['size', 'ripple_size'],
              ['undefined_areas', 'undefined_areas'],
              ['conversion', 'polar_conversion'],
              ['ridges', 'ridges'],
              ['scale_horizontal', 'horizontal_scale'],
              ['scale_vertical', 'vertical_scale'],
              ['random_seed', 'seed'],
              ['generators', 'wave_generators'],
              ['wavelength_min', 'wavelength_min'],
              ['wavelength_max', 'wavelength_max'],
              ['amplitude_min', 'amplitude_min'],
              ['amplitude_max', 'amplitude_max'],
            ]),
          }
        : undefined;
    case 'stylize':
      return ok(STYLIZE_FIELDS[String(a.mode)] ?? [])
        ? {
            type: 'stylize',
            style: a.mode,
            ...renamed(a, [
              ['angle', 'angle_degrees'],
              ['amount', 'amount'],
              ['wind_method', 'wind_method'],
              ['wind_direction', 'wind_direction'],
              ['edge', 'contour_edge'],
              ['offset', 'tile_offset_percent'],
              ['number', 'tile_count'],
              ['level', 'contour_level'],
              ['height', 'relief_height_px'],
            ]),
          }
        : undefined;
    case 'render':
      return ok(a.mode === 'fibers' ? ['variance', 'fiber_strength', 'seed'] : [])
        ? {
            type: 'render',
            style: a.mode,
            ...pickDefined(a, ['variance', 'fiber_strength', 'seed']),
          }
        : undefined;
    case 'other':
      if (a.mode === 'offset') {
        return ok(['horizontal', 'vertical'])
          ? { type: 'offset', shift_px: [Number(a.horizontal ?? 0), Number(a.vertical ?? 0)] }
          : undefined;
      }
      return ok(['radius', 'preserve'])
        ? {
            type: a.mode,
            ...renamed(a, [
              ['radius', 'radius_px'],
              ['preserve', 'preserve_shape'],
            ]),
          }
        : undefined;
    case 'denoise':
      return ok(['radius', 'threshold'])
        ? {
            type: a.mode,
            ...renamed(a, [
              ['radius', 'radius_px'],
              ['threshold', 'threshold'],
            ]),
          }
        : undefined;
    case 'blur':
      return ok(['radius', 'threshold'])
        ? {
            type: a.mode,
            ...renamed(a, [
              ['radius', 'radius_px'],
              ['threshold', 'threshold'],
            ]),
          }
        : undefined;
    case 'displace':
      return ok([
        'map_path',
        'horizontal_scale',
        'vertical_scale',
        'displacement_map',
        'undefined_areas',
      ])
        ? {
            type: 'displace',
            ...renamed(a, [
              ['map_path', 'file_path'],
              ['horizontal_scale', 'horizontal_scale'],
              ['vertical_scale', 'vertical_scale'],
              ['displacement_map', 'map_fit'],
              ['undefined_areas', 'undefined_areas'],
            ]),
          }
        : undefined;
    case 'oil_paint':
      return ok([
        'stylization',
        'cleanliness',
        'brush_scale',
        'bristle_detail',
        'light_direction',
        'shine',
        'lighting_on',
      ])
        ? {
            type: 'oil_paint',
            ...pickDefined(a, [
              'stylization',
              'cleanliness',
              'brush_scale',
              'bristle_detail',
              'shine',
            ]),
            ...renamed(a, [
              ['light_direction', 'light_direction_degrees'],
              ['lighting_on', 'lighting'],
            ]),
          }
        : undefined;
  }
  return undefined;
}

/** ps_filter's Smart Filter ops, as manage_filters. */
function filterManage(a: Args): Args | undefined {
  switch (a.op) {
    case 'list':
      return only(a, ['op']) ? { op: 'list' } : undefined;
    case 'set_visibility':
      return only(a, ['op', 'index', 'enabled']) && typeof a.enabled === 'boolean'
        ? { op: a.enabled ? 'show' : 'hide', filter_id: a.index }
        : undefined;
    case 'remove':
      return only(a, ['op', 'index']) ? { op: 'remove', filter_id: a.index } : undefined;
    case 'set_blend':
      if (!only(a, ['op', 'index', 'opacity', 'blend_mode'])) return undefined;
      if (a.blend_mode !== undefined && !PS_BLEND[String(a.blend_mode)]) return undefined;
      return {
        op: 'set_blend',
        filter_id: a.index,
        ...pickDefined(a, ['opacity']),
        ...(a.blend_mode !== undefined ? { blend_mode: PS_BLEND[String(a.blend_mode)] } : {}),
      };
  }
  return undefined;
}

/**
 * The add_effect call for the types gimp_add_adjustment runs that the verb calls effects, with the
 * fields in the verb's terms. Null for any other type; undefined when the values don't fit.
 */
function gimpAdjustmentEffect(a: Args): Args | null | undefined {
  const ok = (fields: string[]) =>
    only(a, ['image', 'type', 'layer', 'filter_id', 'name', ...fields]);
  const creating = a.filter_id === undefined;
  const num = (v: unknown) => (typeof v === 'number' ? v : undefined);
  switch (a.type) {
    case 'gaussian_blur':
      return ok(['radius'])
        ? { type: 'gaussian_blur', ...renamed(a, [['radius', 'radius_px']]) }
        : undefined;
    case 'sharpen':
      return ok(['amount', 'radius', 'threshold'])
        ? {
            type: 'sharpen',
            ...(num(a.amount) !== undefined ? { amount: num(a.amount)! * 100 } : {}),
            ...renamed(a, [['radius', 'radius_px']]),
            ...(num(a.threshold) !== undefined
              ? { threshold: Math.round(num(a.threshold)! * 255) }
              : {}),
          }
        : undefined;
    case 'noise_reduction': {
      if (!ok(['strength'])) return undefined;
      if (a.strength === undefined) return { type: 'noise_reduction' };
      // The verb's strength reaches GIMP scaled by 0.8 and rounded: convert where that returns it.
      const s = Math.round(Number(a.strength) / 0.8);
      return s >= 1 && s <= 10 && Math.max(1, Math.round(s * 0.8)) === Number(a.strength)
        ? { type: 'noise_reduction', strength: s }
        : undefined;
    }
    case 'shadows_highlights': {
      if (
        !ok([
          'shadows',
          'highlights',
          'whitepoint',
          'radius',
          'compress',
          'shadows_ccorrect',
          'highlights_ccorrect',
        ])
      ) {
        return undefined;
      }
      // GIMP's shadows lift from 0 and its highlights recover below 0; a new filter starts at 0.
      const shadows = a.shadows ?? (creating ? 0 : undefined);
      const highlights =
        a.highlights === undefined ? (creating ? 0 : undefined) : -Number(a.highlights);
      if (shadows !== undefined && !(Number(shadows) >= 0 && Number(shadows) <= 100))
        return undefined;
      if (highlights !== undefined && !(highlights >= 0 && highlights <= 100)) return undefined;
      const out: Args = {
        type: 'shadows_highlights',
        ...(shadows !== undefined ? { shadows } : {}),
        ...(highlights !== undefined ? { highlights: highlights === 0 ? 0 : highlights } : {}),
        ...renamed(a, [
          ['radius', 'radius_px'],
          ['whitepoint', 'white_point_shift'],
        ]),
      };
      if (a.compress !== undefined) {
        out.shadow_width = 100 - Number(a.compress);
        out.highlight_width = 100 - Number(a.compress);
      }
      for (const [from, field] of [
        ['shadows_ccorrect', 'color_correction'],
        ['highlights_ccorrect', 'highlight_color_correction'],
      ]) {
        if (a[from] === undefined) continue;
        const c = colorCorrection(Number(a[from]));
        if (c === undefined) return undefined;
        out[field] = c;
      }
      return out;
    }
  }
  return null;
}

/** GIMP's monochrome mixer as the channel mixer: weights are fractions, percent in the verb. */
function gimpMixer(a: Args): Converted | undefined {
  if (
    !only(a, [
      'image',
      'type',
      'layer',
      'name',
      'red_weight',
      'green_weight',
      'blue_weight',
      'preserve_luminosity',
    ])
  ) {
    return undefined;
  }
  // A new mixer starts at a third each.
  const pct = (k: string) => (a[k] === undefined ? 33.3 : Math.round(Number(a[k]) * 1e6) / 1e4);
  const gray = { red: pct('red_weight'), green: pct('green_weight'), blue: pct('blue_weight') };
  if (Object.values(gray).some((v) => !(v >= -200 && v <= 200))) return undefined;
  return to(
    'add_adjustment',
    withDocument('gimp', {
      image: a.image,
      ...pickDefined(a, ['layer', 'name']),
      type: 'channel_mixer',
      monochrome: true,
      gray,
      ...(a.preserve_luminosity === true ? { preserve_luminosity: true } : {}),
    })
  );
}

function gimpEffect(a: Args): Args | undefined {
  const ok = (fields: string[]) => only(a, ['image', 'type', 'layer', 'name', ...fields]);
  const body = gimpEffectBody(a, ok);
  return body ? { ...body, ...pickDefined(a, ['name']) } : undefined;
}

function gimpEffectBody(a: Args, ok: (fields: string[]) => boolean): Args | undefined {
  switch (a.type) {
    case 'motion_blur':
      return ok(['length', 'angle']) && a.length !== undefined
        ? {
            type: 'motion_blur',
            length_px: a.length,
            ...(a.angle !== undefined ? { angle_degrees: -Number(a.angle) || 0 } : {}),
          }
        : undefined;
    case 'lens_blur':
      return ok(['radius', 'highlight_factor']) && a.radius !== undefined
        ? {
            type: 'lens_blur',
            radius_px: a.radius,
            ...(a.highlight_factor !== undefined
              ? { specular_brightness: Number(a.highlight_factor) * 255 }
              : {}),
          }
        : undefined;
    case 'add_noise':
      return ok(['noise_amount', 'alpha', 'seed']) && a.noise_amount !== undefined
        ? {
            type: 'add_noise',
            amount: Number(a.noise_amount) * 100,
            ...(a.alpha !== undefined ? { alpha_noise: Number(a.alpha) * 100 } : {}),
            ...pickDefined(a, ['seed']),
          }
        : undefined;
    case 'surface_blur':
      return ok(['radius', 'edge_preservation'])
        ? {
            type: 'surface_blur',
            ...renamed(a, [['radius', 'radius_px']]),
            ...(a.edge_preservation !== undefined
              ? { threshold: thresholdFor(Number(a.edge_preservation)) }
              : {}),
          }
        : undefined;
    case 'vignette': {
      if (!ok(['radius', 'softness', 'gamma', 'center_x', 'center_y'])) return undefined;
      const out: Args = { type: 'vignette' };
      if (a.radius !== undefined) {
        const amount = vignetteAmount(Number(a.radius));
        if (amount === undefined) return undefined;
        out.amount = amount;
      }
      if (a.softness !== undefined) out.feather = featherFor(Number(a.softness));
      if (a.gamma !== undefined) {
        const midpoint = midpointFor(Number(a.gamma));
        if (midpoint === undefined) return undefined;
        out.midpoint = midpoint;
      }
      if (a.center_x !== undefined || a.center_y !== undefined) {
        out.center_percent = [Number(a.center_x ?? 0.5) * 100, Number(a.center_y ?? 0.5) * 100];
      }
      return out;
    }
  }
  return undefined;
}

const DEVELOP_BASIC = [
  'exposure',
  'contrast',
  'highlights',
  'shadows',
  'whites',
  'blacks',
  'texture',
  'clarity',
  'dehaze',
  'vibrance',
];

const WHITE_BALANCE: Record<string, string> = {
  'As Shot': 'as_shot',
  Auto: 'auto',
  Daylight: 'daylight',
  Cloudy: 'cloudy',
  Shade: 'shade',
  Tungsten: 'tungsten',
  Fluorescent: 'fluorescent',
  Flash: 'flash',
};

const UPRIGHT = ['off', 'auto', 'level', 'vertical', 'full', 'guided'];

/** Camera Raw's own key to the verb's key inside `perspective`, `crop` and `tone_curve`. */
const PERSPECTIVE_KEYS: [string, string][] = [
  ['perspective_vertical', 'vertical'],
  ['perspective_horizontal', 'horizontal'],
  ['rotate', 'rotate_degrees'],
  ['perspective_scale', 'scale'],
  ['perspective_aspect', 'aspect'],
  ['perspective_x', 'offset_x'],
  ['perspective_y', 'offset_y'],
];
const CROP_KEYS: [string, string][] = [
  ['crop_left', 'left'],
  ['crop_top', 'top'],
  ['crop_right', 'right'],
  ['crop_bottom', 'bottom'],
  ['crop_angle', 'angle_degrees'],
  ['has_crop', 'enabled'],
];
const CURVE_KEYS: [string, string][] = [
  ['curve', 'rgb'],
  ['curve_red', 'red'],
  ['curve_green', 'green'],
  ['curve_blue', 'blue'],
];

const HSL_KEY = /^(hue|saturation|luminance)_(red|orange|yellow|green|aqua|blue|purple|magenta)$/;

/** ps_develop_raw's adjust groups as develop adjust_file, or undefined for a key it has no place for. */
function developFile(a: Args): Args | undefined {
  const top = ['mode', 'file_path', 'preset', 'open_after', 'bit_depth', 'force_reopen'];
  const groups = [
    'basic',
    'auto',
    'geometry',
    'crop',
    'lens',
    'detail',
    'hsl',
    'split_tone',
    'effects',
    'bw',
    'profile',
    'curve',
  ];
  if (!only(a, [...top, ...groups])) return undefined;
  const g = (k: string) => (a[k] ?? {}) as Args;
  const fits = (k: string, keys: string[]) => only(g(k), keys);
  if (
    !fits('basic', [
      ...DEVELOP_BASIC,
      'saturation',
      'tint',
      'shadow_tint',
      'temperature',
      'white_balance',
    ]) ||
    !fits('auto', ['auto_tone']) ||
    !fits('geometry', ['upright', ...PERSPECTIVE_KEYS.map(([k]) => k)]) ||
    !fits(
      'crop',
      CROP_KEYS.map(([k]) => k)
    ) ||
    !fits('lens', [
      'lens_profile_enable',
      'manual_distortion',
      'defringe_purple',
      'defringe_green',
    ]) ||
    !fits('bw', ['convert_to_grayscale']) ||
    !fits('profile', ['camera_profile']) ||
    !fits(
      'curve',
      CURVE_KEYS.map(([k]) => k)
    ) ||
    !fits('detail', [
      'sharpness',
      'sharpen_radius',
      'sharpen_detail',
      'sharpen_masking',
      'luminance_noise_reduction',
      'color_noise_reduction',
    ]) ||
    !Object.keys(g('hsl')).every((k) => HSL_KEY.test(k)) ||
    !fits('split_tone', [
      'split_shadow_hue',
      'split_shadow_saturation',
      'split_highlight_hue',
      'split_highlight_saturation',
      'split_balance',
    ]) ||
    !fits('effects', ['post_crop_vignette', 'grain_amount', 'grain_size'])
  ) {
    return undefined;
  }
  const basic = g('basic');
  const wb = basic.white_balance;
  let white: Args = {};
  if (basic.temperature !== undefined) {
    if (wb !== 'Custom') return undefined;
    white = { temperature_kelvin: basic.temperature };
  } else if (wb !== undefined) {
    if (!WHITE_BALANCE[String(wb)]) return undefined;
    white = { white_balance: WHITE_BALANCE[String(wb)] };
  }
  const upright = g('geometry').upright;
  if (upright !== undefined && !UPRIGHT[Number(upright)]) return undefined;
  const lens = g('lens').lens_profile_enable;
  const hsl: Record<string, Args> = {};
  for (const [k, v] of Object.entries(g('hsl'))) {
    const [, part, color] = HSL_KEY.exec(k)!;
    (hsl[part] ??= {})[color] = v;
  }
  const nest = (o: Args) => (Object.keys(o).length ? o : undefined);
  const d = g('detail');
  const st = g('split_tone');
  const fx = g('effects');
  const nested = {
    sharpening: nest(
      renamed(d, [
        ['sharpness', 'amount'],
        ['sharpen_radius', 'radius_px'],
        ['sharpen_detail', 'detail'],
        ['sharpen_masking', 'masking'],
      ])
    ),
    noise_reduction: nest(
      renamed(d, [
        ['luminance_noise_reduction', 'luminance'],
        ['color_noise_reduction', 'color'],
      ])
    ),
    hsl: nest(hsl),
    color_grade: nest(
      renamed(st, [
        ['split_shadow_hue', 'shadow_hue'],
        ['split_shadow_saturation', 'shadow_saturation'],
        ['split_highlight_hue', 'highlight_hue'],
        ['split_highlight_saturation', 'highlight_saturation'],
        ['split_balance', 'balance'],
      ])
    ),
    vignette: nest(renamed(fx, [['post_crop_vignette', 'amount']])),
    grain: nest(
      renamed(fx, [
        ['grain_amount', 'amount'],
        ['grain_size', 'size'],
      ])
    ),
  };
  return {
    op: 'adjust_file',
    ...pickDefined(a, ['file_path', 'preset', 'open_after', 'bit_depth']),
    ...renamed(a, [['force_reopen', 'reopen']]),
    ...pickDefined(basic, [...DEVELOP_BASIC, 'saturation', 'tint', 'shadow_tint']),
    ...white,
    ...renamed(g('auto'), [['auto_tone', 'auto_tone']]),
    ...(upright !== undefined ? { upright: UPRIGHT[Number(upright)] } : {}),
    ...(nest(renamed(g('geometry'), PERSPECTIVE_KEYS))
      ? { perspective: renamed(g('geometry'), PERSPECTIVE_KEYS) }
      : {}),
    ...(nest(renamed(g('crop'), CROP_KEYS)) ? { crop: renamed(g('crop'), CROP_KEYS) } : {}),
    ...(lens !== undefined ? { lens_profile: Boolean(lens) } : {}),
    ...(nest(
      renamed(g('lens'), [
        ['manual_distortion', 'distortion'],
        ['defringe_purple', 'defringe_purple'],
        ['defringe_green', 'defringe_green'],
      ])
    )
      ? {
          lens: renamed(g('lens'), [
            ['manual_distortion', 'distortion'],
            ['defringe_purple', 'defringe_purple'],
            ['defringe_green', 'defringe_green'],
          ]),
        }
      : {}),
    ...renamed(g('bw'), [['convert_to_grayscale', 'black_and_white']]),
    ...renamed(g('profile'), [['camera_profile', 'camera_profile']]),
    ...(nest(renamed(g('curve'), CURVE_KEYS))
      ? { tone_curve: renamed(g('curve'), CURVE_KEYS) }
      : {}),
    ...Object.fromEntries(Object.entries(nested).filter(([, v]) => v !== undefined)),
  };
}

/** ps_apply_camera_raw's fields as develop adjust_layer, or undefined for one it has no place for. */
function developLayer(a: Args): Args | undefined {
  const nested: Record<string, [string, string[]]> = {
    sharpening: ['sharpening', ['amount', 'radius', 'detail', 'masking']],
    noise_reduction: [
      'noise_reduction',
      [
        'luminance',
        'luminance_detail',
        'luminance_contrast',
        'color',
        'color_detail',
        'color_smoothness',
      ],
    ],
    parametric_curve: ['parametric_curve', ['highlights', 'lights', 'darks', 'shadows']],
    color_grade: [
      'color_grade',
      [
        'shadow_hue',
        'shadow_saturation',
        'highlight_hue',
        'highlight_saturation',
        'balance',
        'blending',
        'global_hue',
        'global_saturation',
        'global_luminance',
      ],
    ],
    hsl: ['hsl', ['hue', 'saturation', 'luminance']],
    grain: ['grain', ['amount', 'size', 'frequency']],
    post_crop_vignette: ['vignette', ['amount', 'midpoint', 'feather', 'roundness']],
    lens: [
      'lens',
      [
        'vignette_amount',
        'vignette_midpoint',
        'defringe_purple_amount',
        'defringe_purple_hue_low',
        'defringe_purple_hue_high',
        'defringe_green_amount',
        'defringe_green_hue_low',
        'defringe_green_hue_high',
      ],
    ],
  };
  if (!only(a, ['mode', 'temperature', 'tint', ...DEVELOP_BASIC, ...Object.keys(nested)])) {
    return undefined;
  }
  const out: Args = {
    op: 'adjust_layer',
    ...renamed(a, [['temperature', 'temperature_shift']]),
    ...pickDefined(a, ['tint', ...DEVELOP_BASIC]),
  };
  for (const [from, [field, keys]] of Object.entries(nested)) {
    if (a[from] === undefined) continue;
    const v = a[from] as Args;
    if (!only(v, keys)) return undefined;
    out[field] =
      from === 'sharpening'
        ? {
            ...pickDefined(v, ['amount', 'detail', 'masking']),
            ...renamed(v, [['radius', 'radius_px']]),
          }
        : from === 'lens'
          ? {
              ...pickDefined(v, [
                'vignette_amount',
                'vignette_midpoint',
                'defringe_purple_hue_low',
                'defringe_purple_hue_high',
                'defringe_green_hue_low',
                'defringe_green_hue_high',
              ]),
              ...renamed(v, [
                ['defringe_purple_amount', 'defringe_purple'],
                ['defringe_green_amount', 'defringe_green'],
              ]),
            }
          : v;
  }
  return out;
}

/**
 * GIMP's old drop_shadow, outline and outer_glow as layer_style add: the offset becomes a distance
 * and the angle the light comes from, the blur the size, the glow's spread a share of it. The
 * old defaults are filled in, so the call means the same. A call with no layer, a mask, or a
 * re-edit stays old.
 */
function gimpStyle(a: Args) {
  const own = ['image', 'type', 'layer', 'offset_x', 'offset_y', 'opacity', 'width', 'spread'];
  if (!only(a, [...own, 'radius', 'color']) || typeof a.layer !== 'string') return undefined;
  const round = (v: number, places: number) => Math.round(v * 10 ** places) / 10 ** places;
  const base = withDocument('gimp', { image: a.image, op: 'add', layer: a.layer });
  if (a.type === 'drop_shadow') {
    if (a.width !== undefined || a.spread !== undefined || a.color !== undefined) return undefined;
    const x = Number(a.offset_x ?? 20);
    const y = Number(a.offset_y ?? 20);
    const distance = Math.hypot(x, y);
    if (Number(a.radius ?? 10) * PER > 1500) return undefined;
    return to('layer_style', {
      ...base,
      style: 'drop_shadow',
      distance_px: round(distance, 3),
      angle_degrees: distance ? round((Math.atan2(y, -x) * 180) / Math.PI, 3) : 90,
      size_px: round(Number(a.radius ?? 10) * PER, 4),
      opacity: round(Number(a.opacity ?? 0.5) * 100, 2),
    });
  }
  if (a.type === 'outline') {
    const lacking = ['offset_x', 'offset_y', 'opacity', 'spread', 'radius'];
    if (lacking.some((k) => a[k] !== undefined)) return undefined;
    return to('layer_style', {
      ...base,
      style: 'stroke',
      size_px: Number(a.width ?? 4),
      color: String(a.color ?? '#000000'),
    });
  }
  if (['offset_x', 'offset_y', 'width'].some((k) => a[k] !== undefined)) return undefined;
  const size = Number(a.radius ?? 20) * PER;
  const share = (Number(a.spread ?? 4) / size) * 100;
  if (!(size > 0 && size <= 250 && share <= 100)) return undefined;
  return to('layer_style', {
    ...base,
    style: 'outer_glow',
    size_px: round(size, 4),
    spread_percent: round(share, 4),
    opacity: round(Number(a.opacity ?? 0.75) * 100, 2),
    color: String(a.color ?? '#ffffff'),
  });
}

export const ADJUST_CONVERSIONS: Record<string, Conversion> = {
  ps_filter(a) {
    if (a.op !== undefined && a.op !== 'apply') {
      const m = filterManage(a);
      return m ? to('manage_filters', m) : undefined;
    }
    // Without apply_to_active_layer the old tool filtered a copy of the layer, which is baked.
    const copy = a.apply_to_active_layer !== true;
    if (copy && a.as_smart_filter === true) return undefined;
    const e = filterEffect(a);
    if (!e) return undefined;
    return to(
      'add_effect',
      copy ? { ...e, smart: false, on_copy: true } : { ...e, smart: a.as_smart_filter === true }
    );
  },
  gimp_add_adjustment(a) {
    // An explicit mask channel is GIMP's own selection model; the verb tracks its own.
    if (a.mask !== undefined) return undefined;
    // An old filter_id re-tunes that filter, which the verb calls edit.
    const { filter_id, ...own } = a;
    const edit = filter_id !== undefined ? { edit: String(filter_id) } : {};
    const doc = (rest: Args) => withDocument('gimp', { ...rest, ...edit });
    const effect = gimpAdjustmentEffect(a);
    if (effect !== null) return effect ? to('add_effect', doc(effect)) : undefined;
    // The verb draws brightness_contrast and color_balance as curves, unlike GIMP's own filters.
    if (a.type === 'brightness_contrast' || a.type === 'color_balance') return undefined;
    // GIMP subtracts its black level before the exposure scales; the verb's offset is added after.
    const { black_level, ...rest } = own;
    if (black_level !== undefined) {
      if (a.type !== 'exposure') return undefined;
      Object.assign(rest, {
        offset: Math.round(-Number(black_level) * 2 ** Number(a.exposure ?? 0) * 10000) / 10000,
      });
    }
    // GIMP's vibrance saturation is a multiplier (1 leaves it); the verb's is a -100 to 100 slider.
    if (a.type === 'vibrance' && a.saturation !== undefined) {
      const percent = Math.round((Number(a.saturation) - 1) * 10000) / 100;
      if (!(percent >= -100 && percent <= 100)) return undefined;
      Object.assign(rest, { saturation: percent });
    }
    if (a.type === 'hue_saturation') {
      if (a.range !== undefined && a.range !== 'all') return undefined;
      const { range: _range, ...hue } = rest;
      return to('add_adjustment', doc(hue));
    }
    return to('add_adjustment', doc(rest));
  },
  gimp_add_effect(a) {
    if (['drop_shadow', 'outline', 'outer_glow'].includes(String(a.type))) return gimpStyle(a);
    if (a.type === 'black_white') return gimpMixer(a);
    const e = gimpEffect(a);
    return e
      ? to(
          'add_effect',
          withDocument('gimp', { image: a.image, ...pickDefined(a, ['layer']), ...e })
        )
      : undefined;
  },
  ps_apply_adjustment(a) {
    const copy = a.apply_to_active_layer !== true ? { on_copy: true } : {};
    if (a.type === 'equalize') {
      return only(a, ['type', 'apply_to_active_layer'])
        ? to('add_effect', { type: 'equalize', ...copy })
        : undefined;
    }
    if (a.type === 'color_lookup') {
      // Only 3D LUTs, the default slot, are the verb's.
      return only(a, ['type', 'apply_to_active_layer', 'cl_lut_name', 'cl_lut_type']) &&
        typeof a.cl_lut_name === 'string' &&
        (a.cl_lut_type === undefined || a.cl_lut_type === '3dlut')
        ? to('add_effect', { type: 'color_lookup', lut: a.cl_lut_name, ...copy })
        : undefined;
    }
    if (a.type !== 'shadows_highlights') return undefined;
    const fields = [
      'shadow_amount',
      'highlight_amount',
      'shadow_radius',
      'highlight_radius',
      'shadow_width',
      'highlight_width',
      'color_correction',
      'midtone_contrast',
      'black_clip',
      'white_clip',
    ];
    if (!only(a, ['type', 'apply_to_active_layer', ...fields])) return undefined;
    // One radius for both rides on radius_px; two different ones keep their own fields.
    const same = a.shadow_radius === a.highlight_radius;
    return to('add_effect', {
      type: 'shadows_highlights',
      ...copy,
      ...renamed(a, [
        ['shadow_amount', 'shadows'],
        ['highlight_amount', 'highlights'],
        ['shadow_width', 'shadow_width'],
        ['highlight_width', 'highlight_width'],
        ['color_correction', 'color_correction'],
        ['midtone_contrast', 'midtone_contrast'],
        ['black_clip', 'black_clip_percent'],
        ['white_clip', 'white_clip_percent'],
      ]),
      ...(same
        ? renamed(a, [['shadow_radius', 'radius_px']])
        : renamed(a, [
            ['shadow_radius', 'shadow_radius_px'],
            ['highlight_radius', 'highlight_radius_px'],
          ])),
    });
  },
  gimp_filter(a) {
    const doc = withDocument('gimp', { image: a.image });
    switch (a.op) {
      case 'list':
        return only(a, ['image', 'op']) ? to('manage_filters', { ...doc, op: 'list' }) : undefined;
      case 'set_visibility':
        return only(a, ['image', 'op', 'filter_id', 'visible']) &&
          a.filter_id !== undefined &&
          typeof a.visible === 'boolean'
          ? to('manage_filters', {
              ...doc,
              op: a.visible ? 'show' : 'hide',
              filter_id: a.filter_id,
            })
          : undefined;
      case 'delete':
        return only(a, ['image', 'op', 'filter_id', 'filter_ids']) &&
          (a.filter_id === undefined) !== (a.filter_ids === undefined)
          ? to('manage_filters', {
              ...doc,
              op: 'remove',
              ...pickDefined(a, ['filter_id', 'filter_ids']),
            })
          : undefined;
    }
    return undefined;
  },
  gimp_inspect: (a) =>
    a.what === 'filter' && only(a, ['image', 'what', 'filter_id']) && a.filter_id !== undefined
      ? to(
          'manage_filters',
          withDocument('gimp', { image: a.image, op: 'list', filter_id: a.filter_id })
        )
      : undefined,
  gimp_bake: (a) =>
    only(a, ['image', 'layer', 'all'])
      ? to('bake', withDocument('gimp', { op: 'in_place', ...a }))
      : undefined,
  ps_bake_layer: (a) => (only(a, []) ? to('bake', { op: 'new_layer' }) : undefined),
  ps_fill_layer: (a) =>
    only(a, ['red', 'green', 'blue'])
      ? to('fill', { op: 'color', color: rgbHex(a.red, a.green, a.blue) })
      : undefined,
  ps_add_fill_layer(a) {
    if (a.fill_type === 'solid_color') {
      return only(a, ['fill_type', 'red', 'green', 'blue']) &&
        [a.red, a.green, a.blue].every((v) => v !== undefined)
        ? to('fill', { op: 'color_layer', color: rgbHex(a.red, a.green, a.blue) })
        : undefined;
    }
    if (a.fill_type !== 'gradient') return undefined;
    if (
      !only(a, [
        'fill_type',
        'gradient_type',
        'angle',
        'stops',
        'opacity_stops',
        'scale',
        'reverse',
        'dither',
        'offset_x',
        'offset_y',
      ])
    ) {
      return undefined;
    }
    if (!Array.isArray(a.stops)) return undefined;
    const stops = a.stops as Args[];
    if (stops.some((s) => s.midpoint !== undefined && s.midpoint !== 50)) return undefined;
    const ops = (a.opacity_stops ?? []) as Args[];
    if (ops.some((s) => s.midpoint !== undefined && s.midpoint !== 50)) return undefined;
    // Opacity stops on the color stops' own positions ride on the stops; others stay as they are.
    const onStops =
      ops.length === stops.length && ops.every((s, i) => s.location === stops[i].location);
    return to('fill', {
      op: 'gradient_layer',
      stops: stops.map((s, i) => ({
        color: rgbHex(s.red, s.green, s.blue),
        at: s.location,
        ...(ops.length && onStops ? { opacity: ops[i].opacity } : {}),
      })),
      ...(ops.length && !onStops
        ? { opacity_stops: ops.map((s) => ({ at: s.location, opacity: s.opacity })) }
        : {}),
      ...renamed(a, [
        ['angle', 'angle_degrees'],
        ['gradient_type', 'style'],
        ['scale', 'scale_percent'],
        ['reverse', 'reverse'],
        ['dither', 'dither'],
      ]),
      ...(a.offset_x !== undefined || a.offset_y !== undefined
        ? { offset_percent: [Number(a.offset_x ?? 0), Number(a.offset_y ?? 0)] }
        : {}),
    });
  },
  gimp_fill(a) {
    const own = ['start', 'end', 'center', 'radius'];
    if (!only(a, ['image', 'op', 'layer', 'name', 'color', 'stops', 'mode', 'opacity', ...own])) {
      return undefined;
    }
    const pt = (v: unknown) => {
      const p = v as { x?: unknown; y?: unknown } | undefined;
      return [p?.x, p?.y];
    };
    if (a.mode !== undefined && !FROM_GIMP_BLEND[String(a.mode)]) return undefined;
    const base = withDocument('gimp', {
      image: a.image,
      ...pickDefined(a, ['layer', 'name', 'opacity']),
      ...(a.mode !== undefined ? { blend_mode: FROM_GIMP_BLEND[String(a.mode)] } : {}),
    });
    if (a.op === 'solid') {
      return a.stops === undefined && a.color !== undefined
        ? to('fill', { op: 'color_layer', ...base, color: a.color })
        : undefined;
    }
    if (a.color !== undefined || !Array.isArray(a.stops)) return undefined;
    const stops = (a.stops as Args[]).map((s) => ({
      color: s.color,
      at: Number(s.offset) * 100,
      ...pickDefined(s, ['opacity']),
    }));
    if (a.op === 'linear_gradient') {
      if (a.center !== undefined || a.radius !== undefined) return undefined;
      if ((a.start === undefined) !== (a.end === undefined)) return undefined;
      const ends =
        a.start !== undefined
          ? { start: pt(a.start), end: pt(a.end) }
          : // GIMP's default runs top to bottom.
            { angle_degrees: -90 };
      return to('fill', { op: 'gradient_layer', ...base, stops, ...ends });
    }
    if (a.op === 'radial_gradient') {
      if (a.start !== undefined || a.end !== undefined) return undefined;
      return to('fill', {
        op: 'gradient_layer',
        ...base,
        stops,
        style: 'radial',
        ...(a.center !== undefined ? { center: pt(a.center) } : {}),
        ...(a.radius !== undefined ? { radius_px: a.radius } : {}),
      });
    }
    return undefined;
  },
  gimp_match_layer: (a) =>
    a.layer_id === undefined ? to('match_layer', withDocument('gimp', a)) : undefined,
  ps_develop_raw(a) {
    if (a.mode === 'read') {
      return only(a, ['mode', 'file_path'])
        ? to('develop', { op: 'read_file', file_path: a.file_path })
        : undefined;
    }
    if (a.mode === 'list_presets') {
      return only(a, ['mode']) ? to('develop', { op: 'list_presets' }) : undefined;
    }
    // apply replaced the whole sidecar; adjust_file merges into it.
    if (a.mode !== 'adjust') return undefined;
    const d = developFile(a);
    return d ? to('develop', d) : undefined;
  },
  ps_apply_camera_raw(a) {
    if (a.mode === 'read')
      return only(a, ['mode']) ? to('develop', { op: 'read_layer' }) : undefined;
    // apply always stacked a new Camera Raw filter; adjust_layer re-tunes the one already there.
    if (a.mode !== 'adjust_existing') return undefined;
    const d = developLayer(a);
    return d ? to('develop', d) : undefined;
  },
};
