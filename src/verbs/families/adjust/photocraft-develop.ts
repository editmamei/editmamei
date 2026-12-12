/**
 * develop's settings in PhotoCraft's Camera Raw terms, both ways: the verb's fields onto
 * filter.cameraRaw's parameters (merged into the filter's own, so a setting left out keeps its
 * value), and a filter's parameters back as the verb's fields.
 */
import { VerbError } from '../../types.js';
import { E, type Args } from '../../adapters/photocraft-lib.js';

/** Camera Raw's eight HSL colors, in its own order. */
export const HSL_COLORS = ['red', 'orange', 'yellow', 'green', 'aqua', 'blue', 'purple', 'magenta'];

const SAME = [
  'tint',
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
] as const;

/** Each group field: [verb sub-field, PhotoCraft parameter]. */
const GROUPS: Record<string, [string, string][]> = {
  parametric_curve: [
    ['highlights', 'curveHighlights'],
    ['lights', 'curveLights'],
    ['darks', 'curveDarks'],
    ['shadows', 'curveShadows'],
  ],
  sharpening: [
    ['amount', 'sharpenAmount'],
    ['radius_px', 'sharpenRadius'],
    ['detail', 'sharpenDetail'],
    ['masking', 'sharpenMasking'],
  ],
  noise_reduction: [
    ['luminance', 'noiseLuminance'],
    ['luminance_detail', 'noiseLuminanceDetail'],
    ['color', 'noiseColor'],
    ['color_detail', 'noiseColorDetail'],
  ],
  grain: [
    ['amount', 'grainAmount'],
    ['size', 'grainSize'],
    ['frequency', 'grainRoughness'],
  ],
  vignette: [
    ['amount', 'vignetteAmount'],
    ['midpoint', 'vignetteMidpoint'],
    ['feather', 'vignetteFeather'],
    ['roundness', 'vignetteRoundness'],
  ],
  color_grade: [
    ['balance', 'gradeBalance'],
    ['blending', 'gradeBlending'],
  ],
};

/** color_grade's wheels: [verb prefix, PhotoCraft parameter, its keys]. */
const WHEELS: [string, string, string[]][] = [
  ['shadow', 'gradeShadows', ['hue', 'saturation']],
  ['highlight', 'gradeHighlights', ['hue', 'saturation']],
  ['global', 'gradeGlobal', ['hue', 'saturation', 'luminance']],
];
const WHEEL_KEY: Record<string, string> = { hue: 'hue', saturation: 'sat', luminance: 'lum' };

const HSL: [string, string][] = [
  ['hue', 'hslHue'],
  ['saturation', 'hslSat'],
  ['luminance', 'hslLum'],
];

/** What PhotoCraft's Camera Raw has no slider for. */
const NOT_HERE: Record<string, string[]> = {
  noise_reduction: ['luminance_contrast', 'color_smoothness'],
};

const sub = (a: Args, k: string) => (a[k] ?? {}) as Args;

/** The verb's settings merged into the filter's own parameters `current`. */
export function developParams(a: Args, current: Record<string, unknown>): Record<string, unknown> {
  if (a.lens !== undefined) {
    throw new VerbError(
      'PhotoCraft’s Camera Raw has no lens corrections: leave out lens (add_effect vignette darkens the corners).',
      'unsupported_field',
      { editor: E, fields: ['lens'] }
    );
  }
  for (const [group, keys] of Object.entries(NOT_HERE)) {
    const given = keys.filter((k) => sub(a, group)[k] !== undefined);
    if (given.length) {
      throw new VerbError(
        `PhotoCraft’s Camera Raw has no ${given.map((k) => `${group}.${k}`).join(', ')}: leave ${given.length > 1 ? 'them' : 'it'} out.`,
        'unsupported_field',
        { editor: E, fields: [group] }
      );
    }
  }
  const out: Record<string, unknown> = {};
  for (const k of SAME) if (a[k] !== undefined) out[k] = Number(a[k]);
  if (a.temperature_shift !== undefined) out.temperature = Number(a.temperature_shift);
  for (const [group, pairs] of Object.entries(GROUPS)) {
    const g = sub(a, group);
    for (const [mine, theirs] of pairs) if (g[mine] !== undefined) out[theirs] = Number(g[mine]);
  }
  const grade = sub(a, 'color_grade');
  for (const [prefix, param, keys] of WHEELS) {
    const given = keys.filter((k) => grade[`${prefix}_${k}`] !== undefined);
    if (!given.length) continue;
    const wheel = { ...((current[param] ?? {}) as Record<string, unknown>) };
    for (const k of given) wheel[WHEEL_KEY[k]] = Number(grade[`${prefix}_${k}`]);
    out[param] = wheel;
  }
  const hsl = sub(a, 'hsl');
  for (const [mine, param] of HSL) {
    const colors = (hsl[mine] ?? {}) as Args;
    if (!Object.keys(colors).length) continue;
    const now = Array.isArray(current[param]) ? (current[param] as number[]) : [];
    out[param] = HSL_COLORS.map((c, i) =>
      colors[c] !== undefined ? Number(colors[c]) : Number(now[i] ?? 0)
    );
  }
  return out;
}

/** A Camera Raw filter's parameters as develop's fields, the shape adjust_layer takes. */
export function developRead(p: Record<string, unknown>): Args {
  const num = (k: string, fallback = 0) => (typeof p[k] === 'number' ? (p[k] as number) : fallback);
  const out: Args = {};
  for (const k of SAME) out[k] = num(k);
  out.temperature_shift = num('temperature');
  const defaults: Record<string, number> = {
    sharpenRadius: 1,
    sharpenDetail: 25,
    noiseLuminanceDetail: 50,
    noiseColorDetail: 50,
    grainSize: 25,
    grainRoughness: 50,
    vignetteMidpoint: 50,
    vignetteFeather: 50,
    gradeBlending: 50,
  };
  for (const [group, pairs] of Object.entries(GROUPS)) {
    out[group] = Object.fromEntries(
      pairs.map(([mine, theirs]) => [mine, num(theirs, defaults[theirs] ?? 0)])
    );
  }
  const grade = out.color_grade as Args;
  for (const [prefix, param, keys] of WHEELS) {
    const w = (p[param] ?? {}) as Record<string, unknown>;
    for (const k of keys) grade[`${prefix}_${k}`] = Number(w[WHEEL_KEY[k]] ?? 0);
  }
  out.hsl = Object.fromEntries(
    HSL.map(([mine, param]) => {
      const arr = Array.isArray(p[param]) ? (p[param] as number[]) : [];
      return [mine, Object.fromEntries(HSL_COLORS.map((c, i) => [c, Number(arr[i] ?? 0)]))];
    })
  );
  return out;
}
