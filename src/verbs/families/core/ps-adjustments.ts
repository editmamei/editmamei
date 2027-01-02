/**
 * Photoshop adjustment layers in add_adjustment's own terms, both ways: what a layer's settings
 * are (for re-editing and for reading back), and the same settings with a call's fields changed.
 * Built on the descriptor tree (adapters/ps-descriptor.ts): every key the mapping doesn't know is
 * written back as it was read.
 */
import {
  bool,
  list,
  num,
  READ_ADJUSTMENT,
  sameKind,
  type PsDesc,
  type PsValue,
} from '../../adapters/ps-descriptor.js';
import { PS_CURVE_POINTS } from '../../../editors/curve-points.js';
import { curvePoints, hexToRgb } from '../../adapters/util.js';
import { VerbError } from '../../types.js';
import { BW_DEFAULTS } from '../fields.js';

type Args = Record<string, unknown>;

export interface AdjustmentCodec {
  /** add_adjustment's type. */
  type: string;
  /** Photoshop's class for it, as the descriptor reader names it. */
  cls: string;
  /** The settings in add_adjustment's terms. */
  read(s: PsDesc): Args;
  /** The settings with the call's fields changed; everything else as it was. */
  apply(s: PsDesc, a: Args): PsDesc;
}

/** Photoshop's class for every adjustment layer kind, by add_adjustment's type (or its own). */
export const ADJUSTMENT_CLASS_TYPE: Record<string, string> = {
  curves: 'curves',
  levels: 'levels',
  exposure: 'exposure',
  brightnessEvent: 'brightness_contrast',
  hueSaturation: 'hue_saturation',
  colorBalance: 'color_balance',
  vibrance: 'vibrance',
  photoFilter: 'photo_filter',
  blackAndWhite: 'black_and_white',
  channelMixer: 'channel_mixer',
  selectiveColor: 'selective_color',
  gradientMapClass: 'gradient_map',
  posterization: 'posterize',
  thresholdClassEvent: 'threshold',
  invert: 'invert',
  clarity: 'clarity',
  grainAdjustment: 'grain',
  colorLookup: 'color_lookup',
};

const CUSTOM: PsValue = { t: 'e', e: 'presetKindType', v: 'presetKindCustom' };

/** Mark the settings as custom, where the kind has presets: a preset ignores its own values. */
const custom = (s: PsDesc): PsDesc => ('presetKind' in s ? { ...s, presetKind: CUSTOM } : s);

const CHANNEL_NAME: Record<string, string> = {
  composite: 'value',
  red: 'red',
  green: 'green',
  blue: 'blue',
};
const CHANNEL_ID: Record<string, string> = {
  value: 'composite',
  red: 'red',
  green: 'green',
  blue: 'blue',
};

/** The channel an adjustment entry (a curve, a levels row) is for. */
function channelOf(entry: PsValue): string | undefined {
  if (entry.t !== 'o') return undefined;
  const ref = entry.v.channel;
  if (ref?.t !== 'r') return undefined;
  const part = ref.v[0];
  return part?.f === 'e' ? CHANNEL_NAME[part.v] : undefined;
}

const channelRef = (channel: string): PsValue => ({
  t: 'r',
  v: [{ f: 'e', c: 'channel', e: 'channel', v: CHANNEL_ID[channel] ?? 'composite' }],
});

/** Replace (or add) the entry for `channel` in the settings' adjustment list. */
function withChannelEntry(
  s: PsDesc,
  channel: string,
  make: (prev: PsDesc | undefined) => { c: string; v: PsDesc }
): PsDesc {
  const entries = [...(list(s, 'adjustment') ?? [])];
  const at = entries.findIndex((e) => channelOf(e) === channel);
  const prev = at >= 0 && entries[at].t === 'o' ? entries[at].v : undefined;
  const made = make(prev);
  const entry: PsValue = { t: 'o', c: made.c, v: made.v };
  if (at >= 0) entries[at] = entry;
  else entries.push(entry);
  return { ...s, adjustment: { t: 'l', v: entries } };
}

/** Each entry of the adjustment list, by channel. */
function byChannel<T>(s: PsDesc, read: (e: PsDesc) => T): Record<string, T> {
  const out: Record<string, T> = {};
  for (const e of list(s, 'adjustment') ?? []) {
    const ch = channelOf(e);
    if (ch && e.t === 'o') out[ch] = read(e.v);
  }
  return out;
}

const given = (a: Args, k: string) => a[k] !== undefined && a[k] !== null;

/** Set `key` to the call's field `field`, in the kind it was read. */
function put(s: PsDesc, a: Args, field: string, key: string, kind: 'd' | 'i' = 'd'): PsDesc {
  return given(a, field) ? { ...s, [key]: sameKind(s[key], Number(a[field]), kind) } : s;
}

const curves: AdjustmentCodec = {
  type: 'curves',
  cls: 'curves',
  read: (s) => ({
    // Photoshop drops an identity curve from the list, so a missing composite is linear.
    curves: {
      value: [
        [0, 0],
        [255, 255],
      ],
      ...byChannel(s, (e) =>
        (list(e, 'curve') ?? []).map((p) =>
          p.t === 'o' ? [num(p.v, 'horizontal') ?? 0, num(p.v, 'vertical') ?? 0] : [0, 0]
        )
      ),
    },
  }),
  apply(s, a) {
    if (!given(a, 'points')) return s;
    const pts = curvePoints(a.points, PS_CURVE_POINTS);
    const channel = String(a.channel ?? 'value');
    return custom(
      withChannelEntry(s, channel, (prev) => ({
        c: 'curvesAdjustment',
        v: {
          ...(prev ?? {}),
          channel: channelRef(channel),
          curve: {
            t: 'l',
            v: pts.map(([x, y]) => ({
              t: 'o',
              c: 'paint',
              v: { horizontal: { t: 'd', v: x }, vertical: { t: 'd', v: y } },
            })),
          },
        },
      }))
    );
  },
};

type LevelsRow = {
  in_low: number;
  in_high: number;
  gamma: number;
  out_low: number;
  out_high: number;
};

function levelsRow(e: PsDesc | undefined): LevelsRow {
  const pair = (k: string, lo: number, hi: number) => {
    const l = list(e, k);
    const v = (i: number, d: number) => {
      const x = l?.[i];
      return x && (x.t === 'i' || x.t === 'd') ? x.v : d;
    };
    return [v(0, lo), v(1, hi)];
  };
  const [in_low, in_high] = pair('input', 0, 255);
  const [out_low, out_high] = pair('output', 0, 255);
  return { in_low, in_high, gamma: num(e, 'gamma') ?? 1, out_low, out_high };
}

const levels: AdjustmentCodec = {
  type: 'levels',
  cls: 'levels',
  read: (s) => ({ levels: byChannel(s, levelsRow) }),
  apply(s, a) {
    const fields = ['in_low', 'in_high', 'gamma', 'out_low', 'out_high'];
    if (!fields.some((k) => given(a, k))) return s;
    const channel = String(a.channel ?? 'value');
    return custom(
      withChannelEntry(s, channel, (prev) => {
        const row = { ...levelsRow(prev) };
        for (const k of fields) if (given(a, k)) row[k as keyof LevelsRow] = Number(a[k]);
        if (row.in_low >= row.in_high) {
          throw new VerbError(
            `in_low (${row.in_low}) must stay below in_high (${row.in_high}).`,
            'bad_input'
          );
        }
        const ints = (x: number, y: number): PsValue => ({
          t: 'l',
          v: [
            { t: 'i', v: Math.round(x) },
            { t: 'i', v: Math.round(y) },
          ],
        });
        return {
          c: 'levelsAdjustment',
          v: {
            ...(prev ?? {}),
            channel: channelRef(channel),
            input: ints(row.in_low, row.in_high),
            gamma: { t: 'd', v: row.gamma },
            output: ints(row.out_low, row.out_high),
          },
        };
      })
    );
  },
};

const exposure: AdjustmentCodec = {
  type: 'exposure',
  cls: 'exposure',
  read: (s) => ({
    exposure: num(s, 'exposure') ?? 0,
    offset: num(s, 'offset') ?? 0,
    gamma: num(s, 'gammaCorrection') ?? 1,
  }),
  apply(s, a) {
    if (!['exposure', 'offset', 'gamma'].some((k) => given(a, k))) return s;
    const out = put(
      put(put(s, a, 'exposure', 'exposure'), a, 'offset', 'offset'),
      a,
      'gamma',
      'gammaCorrection'
    );
    return custom(out);
  },
};

const brightnessContrast: AdjustmentCodec = {
  type: 'brightness_contrast',
  cls: 'brightnessEvent',
  read: (s) => ({ brightness: num(s, 'brightness') ?? 0, contrast: num(s, 'center') ?? 0 }),
  apply: (s, a) => put(put(s, a, 'brightness', 'brightness', 'i'), a, 'contrast', 'center', 'i'),
};

/** The Hue/Saturation entry for all colors at once: the one without a color range. */
function masterIndex(s: PsDesc): number {
  return (list(s, 'adjustment') ?? []).findIndex((e) => e.t === 'o' && !('localRange' in e.v));
}

const hueSaturation: AdjustmentCodec = {
  type: 'hue_saturation',
  cls: 'hueSaturation',
  read(s) {
    const e = list(s, 'adjustment')?.[masterIndex(s)];
    const m = e?.t === 'o' ? e.v : undefined;
    return {
      hue: num(m, 'hue') ?? 0,
      saturation: num(m, 'saturation') ?? 0,
      lightness: num(m, 'lightness') ?? 0,
      ...(bool(s, 'colorize') ? { colorize: true } : {}),
    };
  },
  apply(s, a) {
    const fields = ['hue', 'saturation', 'lightness'];
    if (!fields.some((k) => given(a, k))) return s;
    if (bool(s, 'colorize')) {
      throw new VerbError(
        'This Hue/Saturation layer is set to Colorize, where hue means a color, not a shift. Add a new hue_saturation instead.',
        'unsupported_field'
      );
    }
    const entries = [...(list(s, 'adjustment') ?? [])];
    const at = masterIndex(s);
    const prev = at >= 0 && entries[at].t === 'o' ? entries[at].v : {};
    let m: PsDesc = { ...prev };
    for (const k of fields) m = put(m, a, k, k, 'i');
    const entry: PsValue = { t: 'o', c: 'hueSatAdjustmentV2', v: m };
    if (at >= 0) entries[at] = entry;
    else entries.unshift(entry);
    return custom({ ...s, adjustment: { t: 'l', v: entries } });
  },
};

const RANGE_KEY: Record<string, string> = {
  shadows: 'shadowLevels',
  midtones: 'midtoneLevels',
  highlights: 'highlightLevels',
};
const BALANCE = ['cyan_red', 'magenta_green', 'yellow_blue'] as const;

function balanceOf(s: PsDesc, key: string): Record<string, number> {
  const l = list(s, key) ?? [];
  return Object.fromEntries(
    BALANCE.map((k, i) => {
      const x = l[i];
      return [k, x && (x.t === 'i' || x.t === 'd') ? x.v : 0];
    })
  );
}

const colorBalance: AdjustmentCodec = {
  type: 'color_balance',
  cls: 'colorBalance',
  read: (s) => ({
    shadows: balanceOf(s, 'shadowLevels'),
    midtones: balanceOf(s, 'midtoneLevels'),
    highlights: balanceOf(s, 'highlightLevels'),
    preserve_luminosity: bool(s, 'preserveLuminosity') ?? true,
  }),
  apply(s, a) {
    let out = s;
    if (BALANCE.some((k) => given(a, k))) {
      const key = RANGE_KEY[String(a.range ?? 'midtones')];
      const cur = balanceOf(s, key);
      for (const k of BALANCE) if (given(a, k)) cur[k] = Number(a[k]);
      out = {
        ...out,
        [key]: { t: 'l', v: BALANCE.map((k) => ({ t: 'i', v: Math.round(cur[k]) }) as PsValue) },
      };
    }
    if (given(a, 'preserve_luminosity')) {
      out = { ...out, preserveLuminosity: { t: 'b', v: a.preserve_luminosity === true } };
    }
    return out;
  },
};

/** One integer setting under one field, as most single-slider kinds are. */
const single = (type: string, cls: string, field: string, key: string): AdjustmentCodec => ({
  type,
  cls,
  read: (s) => ({ [field]: num(s, key) ?? 0 }),
  apply: (s, a) => put(s, a, field, key, 'i'),
});

/** Integer sliders on one layer: [verb field, descriptor key] each. */
const pair = (type: string, cls: string, ...fields: [string, string][]): AdjustmentCodec => ({
  type,
  cls,
  read: (s) => Object.fromEntries(fields.map(([f, k]) => [f, num(s, k) ?? 0])),
  apply: (s, a) => fields.reduce((out, [f, k]) => put(out, a, f, k, 'i'), s),
});

const toHex = (c: PsDesc | undefined) =>
  '#' +
  ['red', 'grain', 'blue']
    .map((k) =>
      Math.max(0, Math.min(255, Math.round(num(c, k) ?? 0)))
        .toString(16)
        .padStart(2, '0')
    )
    .join('');

const rgbColor = (hex: unknown): PsValue => {
  const [r, g, b] = hexToRgb(hex);
  return {
    t: 'o',
    c: 'RGBColor',
    v: { red: { t: 'd', v: r }, grain: { t: 'd', v: g }, blue: { t: 'd', v: b } },
  };
};

const objOf = (s: PsDesc, key: string): PsDesc | undefined => {
  const v = s[key];
  return v?.t === 'o' ? v.v : undefined;
};

/** An RGB color object under `key`, as "#rrggbb"; undefined when there is none. */
export function colorHexOf(s: PsDesc, key: string): string | undefined {
  const c = objOf(s, key);
  return c ? toHex(c) : undefined;
}

const photoFilter: AdjustmentCodec = {
  type: 'photo_filter',
  cls: 'photoFilter',
  read: (s) => ({
    color: toHex(objOf(s, 'color')),
    density: num(s, 'density') ?? 25,
    preserve_luminosity: bool(s, 'preserveLuminosity') ?? true,
  }),
  apply(s, a) {
    let out = put(s, a, 'density', 'density', 'i');
    if (given(a, 'preserve_luminosity')) {
      out = { ...out, preserveLuminosity: { t: 'b', v: Boolean(a.preserve_luminosity) } };
    }
    if (given(a, 'color')) out = { ...out, color: rgbColor(a.color) };
    return out;
  },
};

/** black_and_white's weights: add_adjustment's name, Photoshop's key, the default. */
const BW_KEY: Record<string, string> = {
  reds: 'red',
  yellows: 'yellow',
  greens: 'grain',
  cyans: 'cyan',
  blues: 'blue',
  magentas: 'magenta',
};
const BW_WEIGHTS = Object.entries(BW_DEFAULTS).map(([f, d]) => [f, BW_KEY[f], d] as const);

const blackAndWhite: AdjustmentCodec = {
  type: 'black_and_white',
  cls: 'blackAndWhite',
  read: (s) => ({
    weights: Object.fromEntries(BW_WEIGHTS.map(([f, k, d]) => [f, num(s, k) ?? d])),
    tint: bool(s, 'useTint') ? toHex(objOf(s, 'tintColor')) : 'none',
  }),
  apply(s, a) {
    if (!given(a, 'weights') && !given(a, 'tint')) return s;
    let out = s;
    const w = (a.weights ?? {}) as Args;
    for (const [f, k] of BW_WEIGHTS) out = put(out, w, f, k, 'i');
    if (given(a, 'tint')) {
      out =
        a.tint === 'none'
          ? { ...out, useTint: { t: 'b', v: false } }
          : { ...out, useTint: { t: 'b', v: true }, tintColor: rgbColor(a.tint) };
    }
    return custom(out);
  },
};

const percent = (v: number): PsValue => ({ t: 'u', u: 'percentUnit', v });
const MIX_KEYS: [string, string][] = [
  ['red', 'red'],
  ['green', 'grain'],
  ['blue', 'blue'],
  ['constant', 'constant'],
];
const mixOf = (m: PsDesc | undefined) =>
  Object.fromEntries(MIX_KEYS.map(([f, k]) => [f, num(m, k) ?? 0]));
const mixValue = (prev: PsDesc | undefined, change: Record<string, unknown>, base: number[]) => {
  const v: PsDesc = {};
  MIX_KEYS.forEach(([f, k], i) => {
    v[k] = percent(change[f] !== undefined ? Number(change[f]) : (num(prev, k) ?? base[i]));
  });
  return { t: 'o', c: 'channelMatrix', v } as PsValue;
};
const CHANNELS: [string, string, number[]][] = [
  ['red', 'red', [100, 0, 0, 0]],
  ['green', 'grain', [0, 100, 0, 0]],
  ['blue', 'blue', [0, 0, 100, 0]],
];

const channelMixer: AdjustmentCodec = {
  type: 'channel_mixer',
  cls: 'channelMixer',
  read(s) {
    if (bool(s, 'monochromatic')) return { monochrome: true, gray: mixOf(objOf(s, 'gray')) };
    return {
      monochrome: false,
      ...Object.fromEntries(CHANNELS.map(([f, k]) => [f, mixOf(objOf(s, k))])),
    };
  },
  apply(s, a) {
    const fields = ['monochrome', 'red', 'green', 'blue', 'gray'];
    if (!fields.some((k) => given(a, k))) return s;
    const mono = given(a, 'monochrome') ? a.monochrome === true : bool(s, 'monochromatic') === true;
    if (mono && ['red', 'green', 'blue'].some((k) => given(a, k))) {
      throw new VerbError(
        'monochrome takes gray only; leave out red, green and blue.',
        'bad_input'
      );
    }
    if (!mono && given(a, 'gray')) throw new VerbError('gray needs monochrome true.', 'bad_input');
    const out: PsDesc = { ...s, monochromatic: { t: 'b', v: mono } };
    const change = (f: string) => (a[f] ?? {}) as Record<string, unknown>;
    if (mono) {
      for (const [, k] of CHANNELS) delete out[k];
      out.gray = mixValue(objOf(s, 'gray'), change('gray'), [40, 40, 20, 0]);
    } else {
      delete out.gray;
      for (const [f, k, base] of CHANNELS) out[k] = mixValue(objOf(s, k), change(f), base);
    }
    return custom(out);
  },
};

/** Selective Color's families, as Photoshop names them in the descriptor. */
const FAMILY_ID: Record<string, string> = {
  reds: 'radius',
  yellows: 'yellows',
  greens: 'graininess',
  cyans: 'cyans',
  blues: 'blues',
  magentas: 'magenta',
  whites: 'whites',
  neutrals: 'neutrals',
  blacks: 'blacks',
};
const FAMILY_NAME = Object.fromEntries(Object.entries(FAMILY_ID).map(([n, id]) => [id, n]));
const INK: [string, string][] = [
  ['cyan', 'cyan'],
  ['magenta', 'magenta'],
  ['yellow', 'yellowColor'],
  ['black', 'black'],
];
const familyOf = (e: PsValue) => {
  if (e.t !== 'o') return undefined;
  const c = e.v.colors;
  return c?.t === 'e' ? FAMILY_NAME[c.v] : undefined;
};

const selectiveColor: AdjustmentCodec = {
  type: 'selective_color',
  cls: 'selectiveColor',
  read(s) {
    const colors: Record<string, Record<string, number>> = {};
    for (const e of list(s, 'colorCorrection') ?? []) {
      const fam = familyOf(e);
      if (fam && e.t === 'o')
        colors[fam] = Object.fromEntries(INK.map(([f, k]) => [f, num(e.v, k) ?? 0]));
    }
    const m = s.method;
    return { colors, method: m?.t === 'e' ? m.v : 'relative' };
  },
  apply(s, a) {
    let out = s;
    if (given(a, 'colors')) {
      const entries = [...(list(s, 'colorCorrection') ?? [])];
      for (const [fam, ink] of Object.entries(
        a.colors as Record<string, Record<string, unknown>>
      )) {
        const id = FAMILY_ID[fam];
        if (!id) throw new VerbError(`selective_color has no color family ${fam}.`, 'bad_input');
        const at = entries.findIndex((e) => familyOf(e) === fam);
        const prev = at >= 0 && entries[at].t === 'o' ? entries[at].v : undefined;
        const v: PsDesc = { colors: { t: 'e', e: 'colors', v: id } };
        for (const [f, k] of INK)
          v[k] = percent(ink[f] !== undefined ? Number(ink[f]) : (num(prev, k) ?? 0));
        const entry: PsValue = { t: 'o', c: 'colorCorrection', v };
        if (at >= 0) entries[at] = entry;
        else entries.push(entry);
      }
      out = { ...out, colorCorrection: { t: 'l', v: entries } };
    }
    if (given(a, 'method')) {
      out = { ...out, method: { t: 'e', e: 'correctionMethod', v: String(a.method) } };
    }
    return out === s ? s : custom(out);
  },
};

const GRADIENT_SPAN = 4096;

const gradientMap: AdjustmentCodec = {
  type: 'gradient_map',
  cls: 'gradientMapClass',
  read(s) {
    const g = objOf(s, 'gradient');
    return {
      stops: (list(g, 'colors') ?? []).map((e) => {
        const v = e.t === 'o' ? e.v : {};
        return {
          color: toHex(objOf(v, 'color')),
          at: Math.round(((num(v, 'location') ?? 0) / GRADIENT_SPAN) * 1000) / 10,
        };
      }),
      reverse: s.reverse?.t === 'b' ? s.reverse.v : false,
      dither: s.dither?.t === 'b' ? s.dither.v : false,
    };
  },
  apply(s0, a) {
    let s = s0;
    for (const k of ['reverse', 'dither']) {
      if (given(a, k)) s = { ...s, [k]: { t: 'b', v: Boolean(a[k]) } };
    }
    if (!given(a, 'stops')) return s;
    const stops = a.stops as { color: string; at: number }[];
    const g = objOf(s, 'gradient') ?? {};
    const colors: PsValue = {
      t: 'l',
      v: stops.map((st) => ({
        t: 'o',
        c: 'colorStop',
        v: {
          color: rgbColor(st.color),
          type: { t: 'e', e: 'colorStopType', v: 'userStop' },
          location: { t: 'i', v: Math.round((Number(st.at) / 100) * GRADIENT_SPAN) },
          midpoint: { t: 'i', v: 50 },
        },
      })),
    };
    return {
      ...s,
      gradient: {
        t: 'o',
        c: 'gradientClassEvent',
        v: {
          ...g,
          gradientForm: { t: 'e', e: 'gradientForm', v: 'customStops' },
          colors,
        },
      },
    };
  },
};

const invert: AdjustmentCodec = {
  type: 'invert',
  cls: 'invert',
  read: () => ({}),
  apply: (s) => s,
};

/** A Color Lookup layer's LUT: the file name Photoshop stored with it when it loaded the file. */
export function readColorLookup(s: PsDesc): Args {
  const v = s.name;
  return { lut: v?.t === 's' ? v.v : undefined };
}

/**
 * Load the LUT `lut` into the selected Color Lookup layer, then read the layer back. Photoshop
 * renders a LUT only from the profile it builds while reading the file itself, so a re-tune can't
 * write settings: it hands Photoshop the file's path, as a new layer does. The same steps as the
 * old tool's loader (go-core AdjCLTd and AdjCLNote): find the file by absolute path or by name in
 * Photoshop's 3DLUTs presets, refuse a .look, rewrite a .3dl as a .cube in the temp folder, then
 * `set` the layer `from` that file. On failure the layer keeps the LUT it had.
 */
export function colorLookupLoadScript(lut: string): string {
  return `var __lut=${JSON.stringify(lut)};var __S=stringIDToTypeID;var __path=null;
if((__lut.length>1&&__lut.charAt(1)===':')||__lut.charAt(0)==='/'){__path=__lut;}
else{var __dir=new Folder(String(app.path)+'/Presets/3DLUTs');
if(__dir.exists){var __es=__dir.getFiles();var __wb=__lut.replace(/\\.(cube|3dl|look|icc)$/i,'').toLowerCase();
for(var __i=0;__i<__es.length;__i++){var __e=__es[__i];if(!(__e instanceof File))continue;var __en=decodeURI(__e.name);
if(__en===__lut||__en.replace(/\\.(cube|3dl|look|icc)$/i,'').toLowerCase()===__wb){__path=__e.fsName;break;}}}}
if(__path===null)throw new Error('Color Lookup: LUT not found: '+__lut+'. Pass an absolute path, or a name matching a file in '+new Folder(String(app.path)+'/Presets/3DLUTs').fsName+'.');
var __leaf=decodeURI(new File(__path).name);var __f=new File(__path);var __tmp=false;
if(/\\.look$/i.test(__path))throw new Error('Color Lookup: '+__leaf+' is a .look file, which Photoshop loads only through its own panel. Use a .cube or .3dl LUT.');
if(/\\.3dl$/i.test(__path)){__f.encoding='UTF-8';if(!__f.open('r'))throw new Error('Color Lookup: could not open '+__path);
var __ls=__f.read().split(/\\r?\\n/);__f.close();var __n=0,__d=4095,__v=[];
for(var __j=0;__j<__ls.length;__j++){var __l=__ls[__j].replace(/^\\s+|\\s+$/g,'');if(__l===''||__l.charAt(0)==='#')continue;
var __m=/^Mesh\\s+(\\d+)\\s+(\\d+)/i.exec(__l);if(__m){__d=Math.pow(2,Number(__m[2]))-1;continue;}
if(!/^[\\d\\s.]+$/.test(__l))continue;var __t=__l.split(/\\s+/);
if(__t.length===3&&__n>0)__v.push(Number(__t[0]),Number(__t[1]),Number(__t[2]));else if(__t.length>3&&__n===0)__n=__t.length;}
if(__n<2||__v.length!==__n*__n*__n*3)throw new Error('Color Lookup: '+__leaf+' is not a 3D LUT this reader understands.');
var __o=['TITLE "'+__leaf.replace(/"/g,'')+'"','LUT_3D_SIZE '+__n];
for(var __b=0;__b<__n;__b++)for(var __g=0;__g<__n;__g++)for(var __r=0;__r<__n;__r++){var __k=((__r*__n+__g)*__n+__b)*3;
__o.push((__v[__k]/__d).toFixed(6)+' '+(__v[__k+1]/__d).toFixed(6)+' '+(__v[__k+2]/__d).toFixed(6));}
__f=new File(Folder.temp+'/editmamei-lut-'+__leaf.replace(/[^\\w.-]/g,'_')+'.cube');__f.encoding='UTF-8';__f.lineFeed='Unix';
if(!__f.open('w'))throw new Error('Color Lookup: could not write a temporary .cube for '+__leaf);
__f.write(__o.join('\\n')+'\\n');__f.close();__tmp=true;}
else if(!/\\.cube$/i.test(__path))throw new Error('Color Lookup: '+__leaf+' is not a .cube or .3dl LUT.');
try{var __sd=new ActionDescriptor();var __sr=new ActionReference();
__sr.putEnumerated(__S('adjustmentLayer'),__S('ordinal'),__S('targetEnum'));__sd.putReference(__S('null'),__sr);
var __lk=new ActionDescriptor();__lk.putString(__S('name'),__leaf);__lk.putPath(__S('from'),__f);
__sd.putObject(__S('to'),__S('colorLookup'),__lk);executeAction(__S('set'),__sd,DialogModes.NO);}
catch(__x){if(__tmp){try{__f.remove();}catch(__y){}}var __said=new Error('Color Lookup: Photoshop could not load '+__leaf+': '+__x.message);try{__said.number=__x.number;__said.line=__x.line;}catch(__n){}throw __said;}
if(__tmp){try{__f.remove();}catch(__z){}}
${READ_ADJUSTMENT}`;
}

/** The adjustment kinds that can be read and re-edited, by Photoshop's class. */
export const PS_ADJUSTMENT_CODECS: Record<string, AdjustmentCodec> = Object.fromEntries(
  [
    curves,
    levels,
    exposure,
    brightnessContrast,
    hueSaturation,
    colorBalance,
    pair('vibrance', 'vibrance', ['vibrance', 'vibrance'], ['saturation', 'saturation']),
    photoFilter,
    blackAndWhite,
    channelMixer,
    selectiveColor,
    gradientMap,
    single('posterize', 'posterization', 'levels_count', 'levels'),
    single('threshold', 'thresholdClassEvent', 'level', 'level'),
    invert,
    pair('clarity', 'clarity', ['clarity', 'clarity'], ['dehaze', 'dehaze']),
    // add_effect type=grain makes it; add_effect re-tunes it by the layer's name.
    pair(
      'grain',
      'grainAdjustment',
      ['amount', 'grainAmount'],
      ['grain_size', 'grainSize'],
      ['roughness', 'grainRoughness']
    ),
  ].map((c) => [c.cls, c])
);
