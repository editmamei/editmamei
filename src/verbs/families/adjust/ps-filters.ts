/**
 * Photoshop Smart Filters in add_effect's own terms, both ways: what a filter's settings are (for
 * re-tuning and reading back), and the same settings with a call's fields changed. Built on the
 * descriptor tree like the adjustment layers (core/ps-adjustments.ts): every key a mapping doesn't
 * know is written back as it was read, so Photoshop keeps the settings add_effect has no field for
 * (wave's generators, smart sharpen's shadow tab).
 *
 * Classes and keys were captured live from Smart Filters add_effect made; each one wrote back
 * unchanged (tests/fixtures/ps-filter-trees.json). Filters without settings (average, facet,
 * clouds) store no settings at all, only their event's id.
 */
import {
  DESC_LIB,
  num,
  sameKind,
  selectByNameScript,
  type PsDesc,
  type PsValue,
} from '../../adapters/ps-descriptor.js';

type Args = Record<string, unknown>;

export interface DocSize {
  width: number;
  height: number;
}

export interface FilterCodec {
  /** add_effect's type. */
  type: string;
  /** Its style, for the types that have several. */
  style?: string;
  /** The verb fields this filter keeps; any other is refused on a re-tune. */
  fields: readonly string[];
  /** The settings in add_effect's terms. */
  read(s: PsDesc, size: DocSize): Args;
  /** The settings with the call's fields changed; everything else as it was. */
  apply(s: PsDesc, a: Args, size: DocSize): PsDesc;
}

const given = (a: Args, k: string) => a[k] !== undefined && a[k] !== null;

/** [verb field, descriptor key, kind when the key is missing, verb-to-Photoshop scale]. */
type Slider = [field: string, key: string, kind?: 'd' | 'i', scale?: number];

/** A filter whose fields are plain numbers. */
function sliders(type: string, style: string | undefined, ...map: Slider[]): FilterCodec {
  return {
    type,
    style,
    fields: map.map(([f]) => f),
    read: (s) => {
      const out: Args = {};
      for (const [f, k, , scale = 1] of map) {
        const v = num(s, k);
        if (v !== undefined) out[f] = v / scale;
      }
      return out;
    },
    apply: (s, a) =>
      map.reduce<PsDesc>(
        (out, [f, k, kind = 'd', scale = 1]) =>
          given(a, f) ? { ...out, [k]: sameKind(out[k], Number(a[f]) * scale, kind) } : out,
        s
      ),
  };
}

/** A filter add_effect has no settings for: only its opacity can change. */
const fixed = (type: string, style?: string): FilterCodec => sliders(type, style);

const enumOf = (s: PsDesc, key: string): string | undefined => {
  const v = s[key];
  return v?.t === 'e' ? v.v : undefined;
};

/** Smart Sharpen's blur to remove; written by char id, read by either name. */
const REMOVE_BLUR: Record<string, string> = {
  gaussian: '#GsnB',
  lens: '#LnsB',
  motion: '#MtnB',
};
const REMOVE_BLUR_READ: Record<string, string> = {
  gaussianBlur: 'gaussian',
  '#GsnB': 'gaussian',
  lensBlur: 'lens',
  '#LnsB': 'lens',
  motionBlur: 'motion',
  '#MtnB': 'motion',
};

/** Two codecs for one filter's settings, side by side. */
function extend(c: FilterCodec, extra: FilterCodec): FilterCodec {
  return {
    ...c,
    fields: [...c.fields, ...extra.fields],
    read: (s, size) => ({ ...c.read(s, size), ...extra.read(s, size) }),
    apply: (s, a, size) => extra.apply(c.apply(s, a, size), a, size),
  };
}

/** Yes/no settings: [verb field, descriptor key]. */
function bools(type: string, style: string | undefined, ...map: [string, string][]): FilterCodec {
  return {
    type,
    style,
    fields: map.map(([f]) => f),
    read: (s) => {
      const out: Args = {};
      for (const [f, k] of map) if (s[k]?.t === 'b') out[f] = s[k].v;
      return out;
    },
    apply: (s, a) =>
      map.reduce<PsDesc>(
        (out, [f, k]) => (given(a, f) ? { ...out, [k]: { t: 'b', v: a[f] === true } } : out),
        s
      ),
  };
}

/** Numbers kept inside one of the filter's own objects: [verb field, object key, key inside]. */
function nested(type: string, ...map: [string, string, string][]): FilterCodec {
  const inner = (s: PsDesc, key: string) => {
    const o = s[key];
    return o?.t === 'o' ? o : undefined;
  };
  return {
    type,
    fields: map.map(([f]) => f),
    read: (s) => {
      const out: Args = {};
      for (const [f, obj, k] of map) {
        const v = num(inner(s, obj)?.v, k);
        if (v !== undefined) out[f] = v;
      }
      return out;
    },
    apply: (s, a) =>
      map.reduce<PsDesc>((out, [f, obj, k]) => {
        const o = inner(out, obj);
        if (!given(a, f) || !o) return out;
        return { ...out, [obj]: { ...o, v: { ...o.v, [k]: sameKind(o.v[k], Number(a[f]), 'i') } } };
      }, s),
  };
}

/** An enum setting: add_effect's field, Photoshop's descriptor key and enum type, and both ways. */
type EnumSetting = {
  field: string;
  key: string;
  enumType: string;
  /** The field's value for Photoshop's id, or undefined for an id it doesn't know. */
  read: (v: string) => string | undefined;
  /** Photoshop's id for the field's value. */
  write: (v: string) => string;
};

/** The same string both ways. */
const same = (field: string, key: string, enumType: string, ...values: string[]): EnumSetting => ({
  field,
  key,
  enumType,
  read: (v) => values.find((n) => n === v),
  write: (v) => v,
});

/** A filter that also reads and re-tunes enum settings. */
function withEnums(c: FilterCodec, ...enums: EnumSetting[]): FilterCodec {
  return {
    ...c,
    fields: [...c.fields, ...enums.map((e) => e.field)],
    read: (s, size) => {
      const out = c.read(s, size);
      for (const e of enums) {
        const v = enumOf(s, e.key);
        const n = v === undefined ? undefined : e.read(v);
        if (n !== undefined) out[e.field] = n;
      }
      return out;
    },
    apply: (s, a, size) => {
      let out = c.apply(s, a, size);
      for (const e of enums) {
        if (!given(a, e.field)) continue;
        const now = enumOf(s, e.key);
        // Unchanged, the value is written back as it was read.
        if (now !== undefined && e.read(now) === a[e.field]) continue;
        out = { ...out, [e.key]: { t: 'e', e: e.enumType, v: e.write(String(a[e.field])) } };
      }
      return out;
    },
  };
}

const NO_SIZE: DocSize = { width: 0, height: 0 };

const sharpenSliders = sliders(
  'smart_sharpen',
  undefined,
  ['amount', 'amount'],
  ['radius_px', 'radius']
);

const smartSharpenBase: FilterCodec = {
  type: 'smart_sharpen',
  fields: ['amount', 'radius_px', 'remove_blur'],
  read: (s) => {
    const out = sharpenSliders.read(s, NO_SIZE);
    const blur = enumOf(s, 'blur');
    if (blur && REMOVE_BLUR_READ[blur]) out.remove_blur = REMOVE_BLUR_READ[blur];
    return out;
  },
  apply: (s, a) => {
    let out = sharpenSliders.apply(s, a, NO_SIZE);
    if (given(a, 'remove_blur')) {
      const now = enumOf(s, 'blur');
      // Unchanged, the value is written back as it was read.
      if (!now || REMOVE_BLUR_READ[now] !== a.remove_blur) {
        out = { ...out, blur: { t: 'e', e: 'blurType', v: REMOVE_BLUR[String(a.remove_blur)] } };
      }
    }
    return out;
  },
};

const smartSharpen = extend(
  smartSharpenBase,
  nested(
    'smart_sharpen',
    ['shadow_fade', 'shadowMode', 'amount'],
    ['shadow_width', 'shadowMode', 'width'],
    ['shadow_radius_px', 'shadowMode', 'radius'],
    ['highlight_fade', 'highlightMode', 'amount'],
    ['highlight_width', 'highlightMode', 'width'],
    ['highlight_radius_px', 'highlightMode', 'radius']
  )
);

const addNoise: FilterCodec = {
  type: 'add_noise',
  fields: ['amount', 'distribution', 'monochrome'],
  read: (s) => {
    const out: Args = {};
    const amount = num(s, 'noise');
    if (amount !== undefined) out.amount = amount;
    const d = enumOf(s, 'distort');
    if (d) out.distribution = /gaussian|#Gsn/i.test(d) ? 'gaussian' : 'uniform';
    const m = s.monochromatic;
    if (m?.t === 'b') out.monochrome = m.v;
    return out;
  },
  apply: (s, a) => {
    let out = s;
    if (given(a, 'amount')) out = { ...out, noise: sameKind(out.noise, Number(a.amount)) };
    if (given(a, 'distribution')) {
      const v = a.distribution === 'gaussian' ? 'gaussianDistribution' : 'uniformDistribution';
      out = { ...out, distort: { t: 'e', e: 'distort', v } };
    }
    if (given(a, 'monochrome'))
      out = { ...out, monochromatic: { t: 'b', v: a.monochrome === true } };
    return out;
  },
};

/** Reduce Noise keeps strength and detail on its composite channel's entry. */
function compositeAt(s: PsDesc): { list: PsValue[]; at: number } {
  const v = s.channelDenoise;
  const list = v?.t === 'l' ? v.v : [];
  const at = list.findIndex((e) => {
    if (e.t !== 'o') return false;
    const ch = e.v.channel;
    return ch?.t === 'r' && ch.v[0]?.f === 'e' && ch.v[0].v === 'composite';
  });
  return { list, at };
}

const reduceNoiseBase: FilterCodec = {
  type: 'noise_reduction',
  fields: ['strength', 'preserve_details', 'color_noise'],
  read: (s) => {
    const out: Args = {};
    const { list, at } = compositeAt(s);
    const e = at >= 0 && list[at].t === 'o' ? list[at].v : undefined;
    const strength = num(e, 'amount');
    const detail = num(e, 'edgeFidelity');
    const color = num(s, 'colorNoise');
    if (strength !== undefined) out.strength = strength;
    if (detail !== undefined) out.preserve_details = detail;
    if (color !== undefined) out.color_noise = color;
    return out;
  },
  apply: (s, a) => {
    let out = s;
    const { list, at } = compositeAt(s);
    if ((given(a, 'strength') || given(a, 'preserve_details')) && at >= 0) {
      const entry = list[at];
      if (entry.t === 'o') {
        let v = entry.v;
        if (given(a, 'strength')) v = { ...v, amount: sameKind(v.amount, Number(a.strength), 'i') };
        if (given(a, 'preserve_details')) {
          v = { ...v, edgeFidelity: sameKind(v.edgeFidelity, Number(a.preserve_details), 'i') };
        }
        const next = [...list];
        next[at] = { ...entry, v };
        out = { ...out, channelDenoise: { t: 'l', v: next } };
      }
    }
    if (given(a, 'color_noise')) {
      out = { ...out, colorNoise: sameKind(out.colorNoise, Number(a.color_noise)) };
    }
    return out;
  },
};

const reduceNoise = extend(
  extend(reduceNoiseBase, sliders('noise_reduction', undefined, ['sharpen_details', 'sharpen'])),
  bools('noise_reduction', undefined, ['remove_jpeg_artifact', 'removeJPEGArtifact'])
);

/** Radial blur's spin or zoom is a setting of the one filter, and its center is a fraction. */
const radialBlur: FilterCodec = {
  type: 'radial_blur',
  fields: ['amount', 'style', 'center', 'render_quality'],
  read: (s, size) => {
    const out: Args = {};
    const amount = num(s, 'amount');
    if (amount !== undefined) out.amount = amount;
    const m = enumOf(s, 'blurMethod');
    if (m) out.style = m === 'zoom' || m === '#Zm  ' ? 'zoom' : 'spin';
    const q = enumOf(s, 'blurQuality');
    if (q === 'draft' || q === 'good' || q === 'best') out.render_quality = q;
    const c = s.center;
    if (c?.t === 'o' && size.width && size.height) {
      const h = num(c.v, 'horizontal');
      const v = num(c.v, 'vertical');
      if (h !== undefined && v !== undefined) {
        out.center = [Math.round(h * size.width), Math.round(v * size.height)];
      }
    }
    return out;
  },
  apply: (s, a, size) => {
    let out = s;
    if (given(a, 'amount')) out = { ...out, amount: sameKind(out.amount, Number(a.amount), 'i') };
    if (given(a, 'style') && radialBlur.read(s, size).style !== a.style) {
      out = { ...out, blurMethod: { t: 'e', e: 'blurMethod', v: String(a.style) } };
    }
    if (given(a, 'render_quality')) {
      out = { ...out, blurQuality: { t: 'e', e: 'blurQuality', v: String(a.render_quality) } };
    }
    if (given(a, 'center')) {
      const [x, y] = a.center as number[];
      const frac = (p: number, of: number) => Math.min(1, Math.max(0, p / of));
      const prev = s.center?.t === 'o' ? s.center : { t: 'o' as const, c: 'paint', v: {} };
      out = {
        ...out,
        center: {
          t: 'o',
          c: prev.c,
          v: {
            ...prev.v,
            horizontal: { t: 'd', v: frac(x, size.width) },
            vertical: { t: 'd', v: frac(y, size.height) },
          },
        },
      };
    }
    return out;
  },
};

const offset: FilterCodec = {
  type: 'offset',
  fields: ['shift_px'],
  read: (s) => {
    const h = num(s, 'horizontal');
    const v = num(s, 'vertical');
    return h !== undefined && v !== undefined ? { shift_px: [h, v] } : {};
  },
  apply: (s, a) => {
    if (!given(a, 'shift_px')) return s;
    const [x, y] = a.shift_px as number[];
    return {
      ...s,
      horizontal: sameKind(s.horizontal, x, 'i'),
      vertical: sameKind(s.vertical, y, 'i'),
    };
  },
};

const displaceSliders = sliders(
  'displace',
  undefined,
  ['horizontal_scale', 'horizontalScale', 'i'],
  ['vertical_scale', 'verticalScale', 'i']
);

const displace: FilterCodec = {
  type: 'displace',
  fields: ['file_path', 'horizontal_scale', 'vertical_scale'],
  read: (s) => {
    const out = displaceSliders.read(s, NO_SIZE);
    for (const k of ['displacementMap', '#DspF']) {
      const v = s[k];
      if (v?.t === 'p') out.file_path = v.v;
    }
    return out;
  },
  apply: (s, a) => {
    let out = displaceSliders.apply(s, a, NO_SIZE);
    if (given(a, 'file_path')) {
      const key = Object.keys(s).find((k) => s[k]?.t === 'p') ?? 'displacementMap';
      out = { ...out, [key]: { t: 'p', v: String(a.file_path) } };
    }
    return out;
  },
};

/** The vignette is a Camera Raw filter; its post-crop amount runs the other way. */
const vignette = sliders('vignette', undefined, ['amount', '#PCVA', 'i', -1]);

const SHAPE = same('preserve_shape', 'preserveShape', 'preserveShape', 'roundness', 'squareness');

/** Color halftone's four screen angles are one array in add_effect. */
const HALFTONE_KEYS = ['angle1', 'angle2', 'angle3', 'angle4'];
const halftoneRadius = sliders('pixelate', 'color_halftone', ['cell_size_px', 'radius', 'i']);
const halftone: FilterCodec = {
  ...halftoneRadius,
  fields: [...halftoneRadius.fields, 'screen_angles_degrees'],
  read: (s, size) => {
    const out = halftoneRadius.read(s, size);
    const angles = HALFTONE_KEYS.map((k) => num(s, k));
    if (angles.every((v) => v !== undefined)) out.screen_angles_degrees = angles;
    return out;
  },
  apply: (s, a, size) => {
    let out = halftoneRadius.apply(s, a, size);
    if (given(a, 'screen_angles_degrees')) {
      const angles = a.screen_angles_degrees as number[];
      HALFTONE_KEYS.forEach((k, i) => {
        out = { ...out, [k]: sameKind(out[k], angles[i], 'i') };
      });
    }
    return out;
  },
};

/** By Photoshop's class for the filter's settings. */
export const PS_FILTER_CODECS: Record<string, FilterCodec> = {
  gaussianBlur: sliders('gaussian_blur', undefined, ['radius_px', 'radius']),
  motionBlur: sliders(
    'motion_blur',
    undefined,
    ['length_px', 'distance'],
    ['angle_degrees', 'angle', 'i']
  ),
  radialBlur,
  surfaceBlur: sliders(
    'surface_blur',
    undefined,
    ['radius_px', 'radius'],
    ['threshold', 'threshold', 'i']
  ),
  boxblur: sliders('box_blur', undefined, ['radius_px', 'radius']),
  unsharpMask: sliders(
    'sharpen',
    undefined,
    ['amount', 'amount'],
    ['radius_px', 'radius'],
    ['threshold', 'threshold', 'i']
  ),
  smartSharpen,
  highPass: sliders('high_pass', undefined, ['radius_px', 'radius']),
  addNoise,
  denoise: reduceNoise,
  median: sliders('median', undefined, ['radius_px', 'radius']),
  dustAndScratches: sliders(
    'dust_and_scratches',
    undefined,
    ['radius_px', 'radius', 'i'],
    ['threshold', 'threshold', 'i']
  ),
  colorHalftone: halftone,
  mosaic: sliders('pixelate', 'mosaic', ['cell_size_px', 'cellSize']),
  crystallize: sliders('pixelate', 'crystallize', ['cell_size_px', 'cellSize', 'i']),
  pointillize: sliders('pixelate', 'pointillize', ['cell_size_px', 'cellSize', 'i']),
  twirl: sliders('distort', 'twirl', ['angle_degrees', 'angle', 'i']),
  ripple: withEnums(sliders('distort', 'ripple', ['amount', 'amount', 'i']), {
    field: 'ripple_size',
    key: 'rippleSize',
    enumType: 'rippleSize',
    read: (v) => ({ small: 'small', mediumQuality: 'medium', large: 'large' })[v],
    write: (v) => (v === 'medium' ? 'mediumQuality' : v),
  }),
  polar: withEnums(fixed('distort', 'polar'), {
    field: 'polar_conversion',
    key: 'convert',
    enumType: 'convert',
    read: (v) => ({ rectToPolar: 'rect_to_polar', polarToRect: 'polar_to_rect' })[v],
    write: (v) => (v === 'rect_to_polar' ? 'rectToPolar' : 'polarToRect'),
  }),
  wave: withEnums(
    sliders(
      'distort',
      'wave',
      ['wave_generators', 'numberOfGenerators', 'i'],
      ['wavelength_min', 'wavelengthMin', 'i'],
      ['wavelength_max', 'wavelengthMax', 'i'],
      ['amplitude_min', 'amplitudeMin', 'i'],
      ['amplitude_max', 'amplitudeMax', 'i'],
      ['horizontal_scale', 'scaleHorizontal', 'i'],
      ['vertical_scale', 'scaleVertical', 'i'],
      ['seed', 'randomSeed', 'i']
    ),
    {
      field: 'undefined_areas',
      key: 'undefinedArea',
      enumType: 'undefinedArea',
      read: (v) => ({ repeatEdgePixels: 'repeat_edge', wrapAround: 'wrap_around' })[v],
      write: (v) => (v === 'repeat_edge' ? 'repeatEdgePixels' : 'wrapAround'),
    }
  ),
  pinch: sliders('distort', 'pinch', ['amount', 'amount', 'i']),
  spherize: sliders('distort', 'spherize', ['amount', 'amount', 'i']),
  zigZag: sliders(
    'distort',
    'zigzag',
    ['amount', 'amount', 'i'],
    ['ridges', 'numberOfRipples', 'i']
  ),
  emboss: sliders(
    'stylize',
    'emboss',
    ['angle_degrees', 'angle', 'i'],
    ['amount', 'amount', 'i'],
    ['relief_height_px', 'height', 'i']
  ),
  wind: withEnums(
    fixed('stylize', 'wind'),
    same('wind_method', 'windMethod', 'windMethod', 'wind', 'blast', 'stagger'),
    same('wind_direction', 'direction', 'direction', 'left', 'right')
  ),
  traceContour: withEnums(
    sliders('stylize', 'trace_contour', ['contour_level', 'level', 'i']),
    same('contour_edge', 'edge', 'contourEdge', 'lower', 'upper')
  ),
  tiles: sliders(
    'stylize',
    'tiles',
    ['tile_offset_percent', 'tileOffset', 'i'],
    ['tile_count', 'tileNumber', 'i']
  ),
  '#Fbrs': sliders(
    'render',
    'fibers',
    ['variance', '#Vrnc', 'i'],
    ['fiber_strength', 'strengthPlugin', 'i'],
    ['seed', 'randomSeed', 'i']
  ),
  maximum: withEnums(sliders('maximum', undefined, ['radius_px', 'radius']), SHAPE),
  minimum: withEnums(sliders('minimum', undefined, ['radius_px', 'radius']), SHAPE),
  offset,
  displace,
  oilPaint: extend(
    sliders(
      'oil_paint',
      undefined,
      ['stylization', 'stylization'],
      ['cleanliness', 'cleanliness'],
      ['brush_scale', 'brushScale'],
      ['bristle_detail', 'microBrush'],
      ['light_direction_degrees', 'lightDirection', 'i'],
      ['shine', 'specularity']
    ),
    bools('oil_paint', undefined, ['lighting', 'lightingOn'])
  ),
  'Adobe Camera Raw Filter': vignette,
};

/** Filters without settings, by the char id of their event. */
export const PS_FIXED_FILTERS: Record<string, FilterCodec> = {
  Avrg: fixed('average'),
  Dspc: fixed('despeckle'),
  'Fct ': fixed('pixelate', 'facet'),
  Frgm: fixed('pixelate', 'fragment'),
  FndE: fixed('stylize', 'find_edges'),
  Slrz: fixed('stylize', 'solarize'),
  Clds: fixed('render', 'clouds'),
  DfrC: fixed('render', 'difference_clouds'),
};

/** What the filter scripts return. */
export type FilterRead =
  | { kind: 'none' }
  | { kind: 'ambiguous'; count: number }
  | { kind: 'not_smart'; layer: string }
  | { kind: 'no_filter'; layer: string; count: number }
  | {
      kind: 'filter';
      layer: string;
      count: number;
      /** The Smart Filter's entry: name, blendOptions, and its settings under `filter`. */
      entry: PsDesc;
      /** The char id of the filter's event, for the filters without settings. */
      fid: string;
      width: number;
      height: number;
    };

/** The filter's mapping, from its settings' class or, without settings, its event. */
export function filterCodec(got: Extract<FilterRead, { kind: 'filter' }>): FilterCodec | undefined {
  return codecForEntry(got.entry, got.fid);
}

/** The mapping for one Smart Filter entry; `fid` is the char id of its event. */
export function codecForEntry(entry: PsDesc, fid: string): FilterCodec | undefined {
  const f = entry.filter;
  if (f?.t === 'o') return PS_FILTER_CODECS[f.c];
  return PS_FIXED_FILTERS[fid];
}

/** Read Smart Filter `__fi` (1 = the first applied) on the selected layer. */
const READ_FILTER = `var __r=new ActionReference();__r.putEnumerated(charIDToTypeID('Lyr '),charIDToTypeID('Ordn'),charIDToTypeID('Trgt'));
var __l=executeActionGet(__r);var __ln=__l.getString(charIDToTypeID('Nm  '));
var __so=stringIDToTypeID('smartObject');
if(!__l.hasKey(__so))return {kind:'not_smart',layer:__ln};
var __sv=__l.getObjectValue(__so);var __fk=stringIDToTypeID('filterFX');
var __fl=__sv.hasKey(__fk)?__sv.getList(__fk):null;var __fc=__fl?__fl.count:0;
if(__fi<1||__fi>__fc)return {kind:'no_filter',layer:__ln,count:__fc};
var __fe=__fl.getObjectValue(__fi-1);var __fid='';
try{__fid=typeIDToCharID(__fe.getInteger(stringIDToTypeID('filterID')));}catch(__fx){}
return {kind:'filter',layer:__ln,count:__fc,entry:__dd(__fe),fid:__fid,
width:app.activeDocument.width.as('px'),height:app.activeDocument.height.as('px')};`;

/**
 * Find the layer (by name anywhere in the document, selected without showing it; or the selected
 * one) and read its Smart Filter `index`, in one script.
 */
export function pickFilterScript(layer: string | undefined, index: number): string {
  return `${DESC_LIB}
${layer === undefined ? '' : selectByNameScript(layer)}
var __fi=${Math.trunc(index)};
${READ_FILTER}`;
}

/**
 * Write Smart Filter `index` on the selected layer and read it back: its settings whole as class
 * `cls`, its blend options whole, or both. Each is its own write, as the core's tools do: a write
 * of the settings keeps the blend options (checked live), and the other way round.
 */
export function writeFilterScript(
  index: number,
  settings: { cls: string; v: PsDesc } | undefined,
  blend: PsDesc | undefined
): string {
  return `${DESC_LIB}
var __fi=${Math.trunc(index)};
function __fset(__w){var __s=new ActionDescriptor();var __t=new ActionReference();
__t.putIndex(stringIDToTypeID('filterFX'),__fi);__t.putEnumerated(charIDToTypeID('Lyr '),charIDToTypeID('Ordn'),charIDToTypeID('Trgt'));
__s.putReference(charIDToTypeID('null'),__t);__s.putObject(stringIDToTypeID('filterFX'),stringIDToTypeID('filterFX'),__w);
executeAction(charIDToTypeID('setd'),__s,DialogModes.NO);}
${
  settings
    ? `var __ws=new ActionDescriptor();__ws.putObject(charIDToTypeID('Fltr'),__id(${JSON.stringify(settings.cls)}),__bd(${JSON.stringify(settings.v)}));__fset(__ws);`
    : ''
}
${
  blend
    ? `var __wb=new ActionDescriptor();__wb.putObject(stringIDToTypeID('blendOptions'),stringIDToTypeID('blendOptions'),__bd(${JSON.stringify(blend)}));__fset(__wb);`
    : ''
}
${READ_FILTER}`;
}

/** The filter's opacity, 0-100, as its blend options hold it. */
export function filterOpacity(entry: PsDesc): number {
  const bo = entry.blendOptions;
  return (bo?.t === 'o' ? num(bo.v, 'opacity') : undefined) ?? 100;
}

/** The blend options with the opacity changed and the mode as it was. */
export function withOpacity(entry: PsDesc, opacity: number): PsDesc {
  const bo = entry.blendOptions;
  const v: PsDesc = bo?.t === 'o' ? bo.v : {};
  return {
    ...v,
    opacity: { t: 'u', u: 'percentUnit', v: opacity },
    ...(v.mode ? {} : { mode: { t: 'e', e: 'blendMode', v: 'normal' } }),
  };
}
