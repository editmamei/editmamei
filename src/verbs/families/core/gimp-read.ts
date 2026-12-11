/**
 * GIMP's filter list read back into the verbs' terms: each filter the bridge made, as the verb and
 * type that make it, with its settings in the fields `edit` takes, wherever the add path's
 * mapping has an exact reverse. Where it doesn't (GIMP's mono mixer for black_and_white, its own
 * brightness/contrast and color balance, a filter made outside Editmamei), the filter is listed
 * with a note and no settings, never a guess.
 */
import {
  clockwise,
  featherFor,
  midpointFor,
  thresholdFor,
  vignetteAmount,
  vignetteSettings,
} from '../adjust/gimp-scales.js';
import { GIMP_BLEND } from './gimp.js';

/**
 * Photoshop's style size is the whole fall-off; GIMP's dropshadow radius is a standard deviation
 * that reaches about three times as far. Matched by look on a drop shadow and an outer glow.
 */
export const GIMP_STYLE_SIZE_PER_RADIUS = 3;

type Args = Record<string, unknown>;

const round = (v: number, places = 3) => {
  const f = 10 ** places;
  return Math.round(v * f) / f;
};
const n = (v: unknown) => Number(v);
/** `{[to]: f(params[from])}` when the filter holds `from`. */
const from = (p: Args, key: string, to: string, f: (v: number) => number = (v) => v): Args =>
  typeof p[key] === 'number' ? { [to]: round(f(p[key] as number)) } : {};
const same = (p: Args, ...keys: string[]): Args =>
  Object.fromEntries(keys.filter((k) => p[k] !== undefined).map((k) => [k, p[k]]));

interface Reverse {
  verb: 'add_adjustment' | 'add_effect' | 'layer_style';
  type: string;
  settings?: (p: Args) => Args;
  note?: (label: string) => string;
}

/** By the bridge's own type. */
const REVERSE: Record<string, Reverse> = {
  curves: { verb: 'add_adjustment', type: 'curves', settings: (p) => same(p, 'channel', 'points') },
  levels: {
    verb: 'add_adjustment',
    type: 'levels',
    settings: (p) => same(p, 'channel', 'in_low', 'in_high', 'gamma', 'out_low', 'out_high'),
  },
  exposure: {
    verb: 'add_adjustment',
    type: 'exposure',
    // The add path sets black level = -offset / 2^exposure.
    settings: (p) => ({
      ...from(p, 'exposure', 'exposure'),
      ...(typeof p.black_level === 'number'
        ? { offset: round(-p.black_level * 2 ** n(p.exposure ?? 0), 4) }
        : {}),
    }),
  },
  hue_saturation: {
    verb: 'add_adjustment',
    type: 'hue_saturation',
    settings: (p) => same(p, 'hue', 'saturation', 'lightness'),
  },
  vibrance: {
    verb: 'add_adjustment',
    type: 'vibrance',
    // GIMP's saturation is a multiplier; the verb's a -100..100 slider.
    settings: (p) => ({
      ...same(p, 'vibrance'),
      ...from(p, 'saturation', 'saturation', (m) => (m - 1) * 100),
    }),
  },
  saturation: { verb: 'add_adjustment', type: 'saturation', settings: (p) => same(p, 'scale') },
  color_temperature: {
    verb: 'add_adjustment',
    type: 'color_temperature',
    settings: (p) => same(p, 'from_kelvin', 'to_kelvin'),
  },
  clarity: { verb: 'add_adjustment', type: 'clarity', settings: (p) => same(p, 'clarity') },
  invert: { verb: 'add_adjustment', type: 'invert', settings: () => ({}) },
  black_and_white: { verb: 'add_adjustment', type: 'black_and_white', settings: () => ({}) },
  photo_filter: {
    verb: 'add_adjustment',
    type: 'photo_filter',
    settings: (p) => same(p, 'color', 'density', 'preserve_luminosity'),
  },
  black_white: {
    verb: 'add_adjustment',
    type: 'black_and_white',
    note: (label) =>
      `${label}'s mono mixer holds three channel weights, so Photoshop's six can't be read back; a re-tune takes all six.`,
  },
  brightness_contrast: {
    verb: 'add_adjustment',
    type: 'brightness_contrast',
    note: (label) =>
      `${label}'s own brightness/contrast, made by the old tool: add_adjustment makes it as a curve now, and can't re-tune this one.`,
  },
  color_balance: {
    verb: 'add_adjustment',
    type: 'color_balance',
    note: (label) =>
      `${label}'s own color balance, made by the old tool: add_adjustment makes it as curves now, and can't re-tune this one.`,
  },
  gaussian_blur: {
    verb: 'add_effect',
    type: 'gaussian_blur',
    settings: (p) => from(p, 'radius', 'radius_px'),
  },
  sharpen: {
    verb: 'add_effect',
    type: 'sharpen',
    settings: (p) => ({
      ...from(p, 'amount', 'amount', (v) => v * 100),
      ...from(p, 'radius', 'radius_px'),
      ...from(p, 'threshold', 'threshold', (v) => v * 255),
    }),
  },
  noise_reduction: {
    verb: 'add_effect',
    type: 'noise_reduction',
    // The add path sends round(strength × 0.8) passes; this is the strength that sends the same.
    settings: (p) => from(p, 'strength', 'strength', (v) => Math.round(v / 0.8)),
  },
  shadows_highlights: {
    verb: 'add_effect',
    type: 'shadows_highlights',
    settings: (p) => ({
      ...from(p, 'shadows', 'shadows'),
      ...from(p, 'highlights', 'highlights', (v) => -v),
      ...from(p, 'radius', 'radius_px'),
      ...from(p, 'compress', 'shadow_width', (v) => 100 - v),
      ...from(p, 'compress', 'highlight_width', (v) => 100 - v),
      ...from(p, 'shadows_ccorrect', 'color_correction', (v) => (v - 50) / 2.5),
      ...from(p, 'highlights_ccorrect', 'highlight_color_correction', (v) => (v - 50) / 2.5),
      ...from(p, 'whitepoint', 'white_point_shift'),
    }),
  },
  motion_blur: {
    verb: 'add_effect',
    type: 'motion_blur',
    settings: (p) => ({
      ...from(p, 'length', 'length_px'),
      ...from(p, 'angle', 'angle_degrees', clockwise),
    }),
  },
  lens_blur: {
    verb: 'add_effect',
    type: 'lens_blur',
    settings: (p) => ({
      ...from(p, 'radius', 'radius_px'),
      ...from(p, 'highlight_factor', 'specular_brightness', (v) => round(v * 255)),
    }),
  },
  add_noise: {
    verb: 'add_effect',
    type: 'add_noise',
    settings: (p) => ({
      ...from(p, 'noise_amount', 'amount', (v) => v * 100),
      ...from(p, 'alpha', 'alpha_noise', (v) => round(v * 100)),
      ...from(p, 'seed', 'seed'),
    }),
  },
  surface_blur: {
    verb: 'add_effect',
    type: 'surface_blur',
    settings: (p) => ({
      ...from(p, 'radius', 'radius_px'),
      ...from(p, 'edge_preservation', 'threshold', thresholdFor),
    }),
  },
  vignette: {
    verb: 'add_effect',
    type: 'vignette',
    settings: (p) => {
      const center =
        typeof p.center_x === 'number' && typeof p.center_y === 'number'
          ? { center_percent: [round(p.center_x * 100, 1), round(p.center_y * 100, 1)] }
          : {};
      if (typeof p.strength === 'number') {
        return {
          ...vignetteSettings({
            strength: p.strength,
            ...(typeof p.softness === 'number' ? { softness: p.softness } : {}),
            ...(typeof p.radius === 'number' ? { radius: p.radius } : {}),
          }),
          ...center,
        };
      }
      // Made before strength: the shape alone set how dark it was.
      const amount = typeof p.radius === 'number' ? vignetteAmount(p.radius) : undefined;
      if (amount === undefined) return {};
      const midpoint = typeof p.gamma === 'number' ? midpointFor(p.gamma) : undefined;
      return {
        amount: round(amount, 1),
        ...from(p, 'softness', 'feather', (v) => round(featherFor(v), 1)),
        ...(midpoint !== undefined ? { midpoint: round(midpoint, 1) } : {}),
        ...(typeof p.center_x === 'number' && typeof p.center_y === 'number'
          ? { center_percent: [round(p.center_x * 100, 1), round(p.center_y * 100, 1)] }
          : {}),
      };
    },
  },
  // layer_style in GIMP: the offset is the distance and the angle the light comes from, 90 being
  // above, so the shadow falls below.
  drop_shadow: {
    verb: 'layer_style',
    type: 'drop_shadow',
    settings: (p) => {
      const x = n(p.offset_x ?? 0);
      const y = n(p.offset_y ?? 0);
      const distance = Math.hypot(x, y);
      return {
        style: 'drop_shadow',
        color: '#000000',
        distance_px: round(distance, 2),
        angle_degrees: distance ? round((Math.atan2(y, -x) * 180) / Math.PI, 1) : 90,
        ...from(p, 'radius', 'size_px', (v) => round(v * GIMP_STYLE_SIZE_PER_RADIUS, 2)),
        spread_percent: 0,
        ...from(p, 'opacity', 'opacity', (v) => v * 100),
      };
    },
  },
  outline: {
    verb: 'layer_style',
    type: 'outline',
    settings: (p) => ({
      style: 'stroke',
      ...from(p, 'width', 'size_px'),
      ...same(p, 'color'),
      opacity: 100,
      position: 'outside',
    }),
  },
  outer_glow: {
    verb: 'layer_style',
    type: 'outer_glow',
    settings: (p) => ({
      style: 'outer_glow',
      ...from(p, 'radius', 'size_px', (v) => round(v * GIMP_STYLE_SIZE_PER_RADIUS, 2)),
      ...(typeof p.spread === 'number' && typeof p.radius === 'number' && p.radius > 0
        ? { spread_percent: round((p.spread / (p.radius * GIMP_STYLE_SIZE_PER_RADIUS)) * 100, 1) }
        : {}),
      ...from(p, 'opacity', 'opacity', (v) => v * 100),
      ...same(p, 'color'),
    }),
  },
};

/** One filter from gimp_filter list, as manage_filters and the verbs name it. */
export function describeGimpFilter(f: Args, label = 'GIMP'): Args {
  const params = (f.params ?? {}) as Args;
  const rev = f.source === 'editmamei' && typeof f.type === 'string' ? REVERSE[f.type] : undefined;
  const base: Args = {
    filter_id: f.filter_id,
    name: f.name,
    enabled: f.visible !== false,
  };
  if (!rev) {
    return {
      ...base,
      operation: f.operation,
      note: "Not one Editmamei made: its settings aren't read here.",
    };
  }
  // The mono mixer is also what black_and_white makes (named Black & White); any other is a mixer.
  if (f.type === 'black_white' && !/^black & white/i.test(String(f.name ?? ''))) {
    const w = (k: string) =>
      typeof params[k] === 'number' ? round((params[k] as number) * 100) : undefined;
    const gray = Object.fromEntries(
      [
        ['red', w('red_weight')],
        ['green', w('green_weight')],
        ['blue', w('blue_weight')],
      ].filter(([, v]) => v !== undefined)
    );
    return {
      ...base,
      verb: 'add_adjustment',
      type: 'channel_mixer',
      settings: { monochrome: true, gray },
    };
  }
  const settings = rev.settings?.(params);
  if (rev.type === 'vignette' && settings && !('amount' in settings)) {
    return { ...base, verb: rev.verb, type: rev.type, note: "Its radius is off the verb's scale." };
  }
  return {
    ...base,
    verb: rev.verb,
    type: rev.type,
    ...(settings ? { settings } : {}),
    ...(rev.note ? { note: rev.note(label) } : {}),
  };
}

/** GIMP's blend mode nicks (`softlight`, `hsv-hue`) back to the verbs' names. */
const NICK_TO_BRIDGE: Record<string, string> = {
  softlight: 'soft_light',
  hardlight: 'hard_light',
  'darken-only': 'darken',
  'lighten-only': 'lighten',
  'hsv-hue': 'hue',
  'hsv-saturation': 'saturation',
  'hsl-color': 'color',
  luminance: 'luminosity',
  'grain-extract': 'grain_extract',
  'grain-merge': 'grain_merge',
};
/** Built on first use: core/gimp.ts imports this module, so GIMP_BLEND isn't ready at load. */
let bridgeToVerb: Record<string, string> | undefined;

export function gimpBlendName(nick: unknown): string {
  const s = String(nick);
  if (s === 'pass-through') return 'pass_through';
  bridgeToVerb ??= Object.fromEntries(Object.entries(GIMP_BLEND).map(([v, g]) => [g, v]));
  const bridge = NICK_TO_BRIDGE[s] ?? s;
  return bridgeToVerb[bridge] ?? s;
}

/** Every node of gimp_inspect's layer tree, depth first. */
export function flattenGimpLayers(nodes: unknown): Args[] {
  const out: Args[] = [];
  const walk = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const node of list as Args[]) {
      out.push(node);
      walk(node.children);
    }
  };
  walk(nodes);
  return out;
}

/** The layer's box in pixels, the same keys as Photoshop's; none when GIMP gave no position. */
function gimpBounds(node: Args): Args {
  const off = node.offsets as { x?: unknown; y?: unknown } | undefined;
  const [left, top, width, height] = [off?.x, off?.y, node.width, node.height];
  if (![left, top, width, height].every((v) => typeof v === 'number')) return {};
  return { bounds: { left, top, width, height } };
}

/**
 * A GIMP text layer's type in the keys inspect gives for a Photoshop one: size in pixels at the
 * image's ppi (GIMP stores points), the color as hex. Text kept as markup has no plain text.
 */
function gimpText(node: Args, ppi: number): Args | undefined {
  if (!node.is_text_layer) return undefined;
  const out: Args = {};
  if (typeof node.text === 'string') out.text = node.text;
  if (node.text_truncated === true && typeof node.text_length === 'number') {
    out.text_length = node.text_length;
  }
  if (node.has_markup === true) out.has_markup = true;
  if (typeof node.font === 'string') out.font = node.font;
  if (typeof node.font_size === 'number') out.size_px = round((node.font_size * ppi) / 72, 1);
  const c = node.color as { red?: unknown; green?: unknown; blue?: unknown } | undefined;
  if (c && [c.red, c.green, c.blue].every((v) => typeof v === 'number')) {
    const hex = (v: unknown) =>
      Math.max(0, Math.min(255, Math.round(v as number)))
        .toString(16)
        .padStart(2, '0');
    out.color = `#${hex(c.red)}${hex(c.green)}${hex(c.blue)}`;
  }
  if (typeof node.alignment === 'string') out.align = node.alignment.toLowerCase();
  return out;
}

/** A GIMP layer and its filters in the verbs' terms; `ppi` sizes a text layer's type. */
export function describeGimpLayer(node: Args, filters: Args[], ppi = 72, label = 'GIMP'): Args {
  const text = gimpText(node, ppi);
  return {
    layer: node.name,
    kind: node.is_group ? 'group' : node.is_text_layer ? 'text' : 'pixel',
    visible: node.visible !== false,
    ...gimpBounds(node),
    opacity: typeof node.opacity === 'number' ? round(node.opacity, 1) : node.opacity,
    blend_mode: gimpBlendName(node.mode),
    ...(typeof node.blend_space === 'string' ? { blend_space: node.blend_space } : {}),
    filters: filters
      .filter((f) => f.layer_id === node.layer_id)
      .map((f) => describeGimpFilter(f, label)),
    ...(text ? { text } : {}),
  };
}
