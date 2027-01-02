/**
 * add_effect's types in PhotoCraft's filter commands, both ways: a call's fields as a command's
 * parameters, and a Smart Filter's stored parameters back in add_effect's terms (manage_filters
 * list, and re-tuning). PhotoCraft's filters are Photoshop's, so most fields carry over as they
 * are; a field a PhotoCraft filter has no control for is refused by name.
 */
import { developRead } from './photocraft-develop.js';
import { VIGNETTE_DEFAULTS, vignetteFor, vignetteFrom } from './photocraft-vignette.js';
import { VerbError } from '../../types.js';
import { requireLocalPath } from '../../../utils/local-path.js';

type Args = Record<string, unknown>;
type Params = Record<string, unknown>;

export interface Size {
  width: number;
  height: number;
}

interface Field {
  field: string;
  /** The parameters the field's value sets. */
  to: (v: unknown, size: Size) => Params;
  /** The field's value from stored parameters, if they hold it. */
  from: (p: Params, size: Size) => unknown;
}

export interface Codec {
  type: string;
  style?: string;
  command: string;
  fields: Field[];
  /** It changes pixels only: no Smart Filter form. */
  bakeOnly?: boolean;
}

const num = (field: string, param: string, scale = 1): Field => ({
  field,
  to: (v) => ({ [param]: Number(v) * scale }),
  from: (p) => (typeof p[param] === 'number' ? (p[param] as number) / scale : undefined),
});

const same = (field: string, param: string): Field => ({
  field,
  to: (v) => ({ [param]: v }),
  from: (p) => p[param],
});

/** A choice whose names differ: verb name → PhotoCraft name. */
const choice = (field: string, param: string, names: Record<string, string>): Field => ({
  field,
  to: (v) => ({ [param]: names[String(v)] ?? v }),
  from: (p) => Object.entries(names).find(([, n]) => n === p[param])?.[0] ?? p[param],
});

const UNDEFINED_AREAS = { repeat_edge: 'repeat', wrap_around: 'wrap' };

/** A point as [x, y] fractions of the canvas, PhotoCraft's centerX and centerY. */
const centerPx: Field = {
  field: 'center',
  to: (v, size) => {
    const [x, y] = v as number[];
    return { centerX: x! / size.width, centerY: y! / size.height };
  },
  from: (p, size) =>
    typeof p.centerX === 'number' && typeof p.centerY === 'number'
      ? [Math.round(p.centerX * size.width), Math.round(p.centerY * size.height)]
      : undefined,
};

const centerPercent: Field = {
  field: 'center_percent',
  to: (v) => {
    const [x, y] = v as number[];
    return { centerX: x! / 100, centerY: y! / 100 };
  },
  from: (p) =>
    typeof p.centerX === 'number' && typeof p.centerY === 'number'
      ? [p.centerX * 100, p.centerY * 100]
      : undefined,
};

const c = (type: string, command: string, ...fields: Field[]): Codec => ({
  type,
  command,
  fields,
});
const styled = (type: string, style: string, command: string, ...fields: Field[]): Codec => ({
  type,
  style,
  command,
  fields,
});

const radius = num('radius_px', 'radius');
const seed = same('seed', 'seed');

/** PhotoCraft's own Color Lookup looks, by the names a call may give them. */
export const PC_LUTS: Record<string, string> = {
  none: 'none',
  warm: 'warm',
  cool: 'cool',
  teal_orange: 'tealOrange',
  bleach_bypass: 'bleachBypass',
  faded_film: 'fadedFilm',
  day_for_night: 'dayForNight',
  mono_contrast: 'monoContrast',
  cross_process: 'crossProcess',
};

const lut: Field = {
  field: 'lut',
  to: (v) => {
    const s = String(v);
    const key = s.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();
    if (PC_LUTS[key]) return { lut: PC_LUTS[key] };
    if (/\.look$/i.test(s)) {
      throw new VerbError('.look files are refused: give a .cube or .3dl file.', 'bad_input', {
        fields: ['lut'],
      });
    }
    // A file (named with its folder) goes through the engine's local-path rule, as every
    // PhotoCraft path does; a bare name is a look name, refused below with the looks listed.
    if (/\.(cube|3dl)$/i.test(s) && /[\\/]/.test(s)) return { file: requireLocalPath('lut', s) };
    throw new VerbError(
      `PhotoCraft takes a .cube or .3dl file by its absolute path, or one of its own looks: ${Object.keys(PC_LUTS).join(', ')}.`,
      'bad_input',
      { fields: ['lut'] }
    );
  },
  from: (p) =>
    typeof p.file === 'string' ? p.file : Object.entries(PC_LUTS).find(([, n]) => n === p.lut)?.[0],
};

export const CODECS: Codec[] = [
  c('gaussian_blur', 'filter.blur.gaussianBlur', radius),
  c(
    'motion_blur',
    'filter.blur.motionBlur',
    num('length_px', 'distance'),
    num('angle_degrees', 'angle')
  ),
  c(
    'lens_blur',
    'filter.blur.lensBlur',
    radius,
    same('iris_shape', 'shape'),
    num('iris_curvature', 'bladeCurvature'),
    num('iris_rotation_degrees', 'rotation'),
    num('specular_brightness', 'brightness'),
    num('specular_threshold', 'threshold'),
    num('amount', 'noise'),
    same('distribution', 'distribution'),
    same('monochrome', 'monochromatic'),
    choice('depth_source', 'depthMap', { layer_mask: 'layerMask' }),
    num('focal_distance', 'focalDistance'),
    same('invert_depth', 'invert')
  ),
  c(
    'radial_blur',
    'filter.blur.radialBlur',
    num('amount', 'amount'),
    same('style', 'method'),
    same('render_quality', 'quality'),
    centerPx,
    centerPercent
  ),
  c('surface_blur', 'filter.blur.surfaceBlur', radius, num('threshold', 'threshold')),
  c('box_blur', 'filter.blur.boxBlur', radius),
  c('average', 'filter.blur.average'),
  c(
    'sharpen',
    'filter.sharpen.unsharpMask',
    num('amount', 'amount'),
    radius,
    num('threshold', 'threshold')
  ),
  c('smart_sharpen', 'filter.sharpen.smartSharpen', num('amount', 'amount'), radius),
  c('high_pass', 'filter.other.highPass', radius),
  c(
    'add_noise',
    'filter.noise.addNoise',
    num('amount', 'amount'),
    same('distribution', 'distribution'),
    same('monochrome', 'monochromatic'),
    seed
  ),
  c(
    'grain',
    'filter.cameraRaw',
    num('amount', 'grainAmount'),
    num('grain_size', 'grainSize'),
    num('roughness', 'grainRoughness')
  ),
  c(
    'noise_reduction',
    'filter.noise.reduceNoise',
    num('strength', 'strength'),
    num('preserve_details', 'preserveDetails'),
    num('color_noise', 'reduceColorNoise'),
    num('sharpen_details', 'sharpenDetails'),
    same('remove_jpeg_artifact', 'removeJpegArtifact')
  ),
  c('median', 'filter.noise.median', radius),
  c('dust_and_scratches', 'filter.noise.dustAndScratches', radius, num('threshold', 'threshold')),
  c('despeckle', 'filter.noise.despeckle'),
  styled('pixelate', 'mosaic', 'filter.pixelate.mosaic', num('cell_size_px', 'cellSize')),
  styled('pixelate', 'crystallize', 'filter.pixelate.crystallize', num('cell_size_px', 'cellSize')),
  styled('pixelate', 'pointillize', 'filter.pixelate.pointillize', num('cell_size_px', 'cellSize')),
  styled(
    'pixelate',
    'color_halftone',
    'filter.pixelate.colorHalftone',
    num('cell_size_px', 'maxRadius'),
    {
      field: 'screen_angles_degrees',
      to: (v) => {
        const a = v as number[];
        return Object.fromEntries(a.slice(0, 4).map((d, i) => [`channel${i + 1}`, d]));
      },
      from: (p) =>
        [1, 2, 3, 4].every((i) => typeof p[`channel${i}`] === 'number')
          ? [1, 2, 3, 4].map((i) => p[`channel${i}`])
          : undefined,
    }
  ),
  styled('pixelate', 'facet', 'filter.pixelate.facet'),
  styled('pixelate', 'fragment', 'filter.pixelate.fragment'),
  styled('distort', 'twirl', 'filter.distort.twirl', num('angle_degrees', 'angle')),
  styled(
    'distort',
    'ripple',
    'filter.distort.ripple',
    num('amount', 'amount'),
    same('ripple_size', 'size')
  ),
  styled(
    'distort',
    'polar',
    'filter.distort.polarCoordinates',
    choice('polar_conversion', 'mode', {
      rect_to_polar: 'rectangularToPolar',
      polar_to_rect: 'polarToRectangular',
    })
  ),
  styled(
    'distort',
    'wave',
    'filter.distort.wave',
    num('wave_generators', 'generators'),
    num('wavelength_min', 'wavelengthMin'),
    num('wavelength_max', 'wavelengthMax'),
    num('amplitude_min', 'amplitudeMin'),
    num('amplitude_max', 'amplitudeMax'),
    choice('undefined_areas', 'undefinedAreas', UNDEFINED_AREAS),
    seed
  ),
  styled('distort', 'pinch', 'filter.distort.pinch', num('amount', 'amount')),
  styled('distort', 'spherize', 'filter.distort.spherize', num('amount', 'amount')),
  styled(
    'distort',
    'zigzag',
    'filter.distort.zigZag',
    num('amount', 'amount'),
    num('ridges', 'ridges')
  ),
  styled(
    'stylize',
    'emboss',
    'filter.stylize.emboss',
    num('angle_degrees', 'angle'),
    num('relief_height_px', 'height'),
    num('amount', 'amount')
  ),
  styled('stylize', 'find_edges', 'filter.stylize.findEdges'),
  styled('stylize', 'solarize', 'filter.stylize.solarize'),
  styled(
    'stylize',
    'wind',
    'filter.stylize.wind',
    same('wind_method', 'method'),
    // The streaks run the other way from where the wind comes.
    choice('wind_direction', 'direction', { left: 'fromRight', right: 'fromLeft' })
  ),
  styled(
    'stylize',
    'trace_contour',
    'filter.stylize.traceContour',
    num('contour_level', 'level'),
    same('contour_edge', 'edge')
  ),
  styled(
    'stylize',
    'tiles',
    'filter.stylize.tiles',
    num('tile_count', 'count'),
    num('tile_offset_percent', 'maxOffset')
  ),
  styled('render', 'clouds', 'filter.render.clouds', seed),
  styled('render', 'difference_clouds', 'filter.render.differenceClouds', seed),
  styled(
    'render',
    'fibers',
    'filter.render.fibers',
    num('variance', 'variance'),
    num('fiber_strength', 'strength'),
    seed
  ),
  c('maximum', 'filter.other.maximum', radius, same('preserve_shape', 'preserve')),
  c('minimum', 'filter.other.minimum', radius, same('preserve_shape', 'preserve')),
  c('offset', 'filter.other.offset', {
    field: 'shift_px',
    to: (v) => {
      const [x, y] = v as number[];
      return { horizontal: x, vertical: y };
    },
    from: (p) =>
      typeof p.horizontal === 'number' ? [p.horizontal, Number(p.vertical ?? 0)] : undefined,
  }),
  c(
    'displace',
    'filter.distort.displace',
    {
      field: 'file_path',
      to: (v) => ({ mapPath: requireLocalPath('file_path', v) }),
      from: (p) => p.mapPath,
    },
    num('horizontal_scale', 'horizontal'),
    num('vertical_scale', 'vertical'),
    choice('map_fit', 'fit', { stretch_to_fit: 'stretch', tile: 'tile' }),
    choice('undefined_areas', 'undefinedAreas', UNDEFINED_AREAS)
  ),
  c(
    'oil_paint',
    'filter.stylize.oilPaint',
    num('stylization', 'stylization'),
    num('cleanliness', 'cleanliness'),
    num('brush_scale', 'scale'),
    num('bristle_detail', 'bristleDetail'),
    num('light_direction_degrees', 'angle'),
    num('shine', 'shine'),
    same('lighting', 'lighting')
  ),
  // Its three settings only convert together: paramsOf and readFilter do (photocraft-vignette.ts).
  c('vignette', 'filter.cameraRaw', num('amount', ''), num('feather', ''), num('midpoint', '')),
  c(
    'shadows_highlights',
    'image.adjustments.shadowsHighlights',
    num('shadows', 'shadowAmount'),
    num('highlights', 'highlightAmount'),
    num('shadow_width', 'shadowTone'),
    num('highlight_width', 'highlightTone'),
    {
      field: 'radius_px',
      to: (v) => ({ shadowRadius: Number(v), highlightRadius: Number(v) }),
      from: () => undefined,
    },
    num('shadow_radius_px', 'shadowRadius'),
    num('highlight_radius_px', 'highlightRadius'),
    num('color_correction', 'color'),
    num('midtone_contrast', 'midtone'),
    num('black_clip_percent', 'blackClip'),
    num('white_clip_percent', 'whiteClip')
  ),
  c('color_lookup', 'image.adjustments.colorLookup', lut),
  { ...c('equalize', 'image.adjustments.equalize'), bakeOnly: true },
];

/** Said when a call names an effect: PhotoCraft gives its Smart Filters their names. */
export const UNNAMED =
  'PhotoCraft names its Smart Filters itself, so the name was not kept: use filter_id.';

/** The fields every add_effect call may give, whatever its type. */
const COMMON = new Set(['type', 'layer', 'smart', 'opacity', 'edit', 'on_copy', 'name', 'style']);

export function codecFor(type: string, style?: unknown): Codec {
  const all = CODECS.filter((k) => k.type === type);
  // One command for both, so nothing below would notice another word.
  if (type === 'radial_blur' && style !== undefined && style !== 'spin' && style !== 'zoom') {
    throw new VerbError('radial_blur in PhotoCraft takes style spin, zoom.', 'bad_input', {
      fields: ['style'],
    });
  }
  if (!all.length) {
    throw new VerbError(`PhotoCraft has no ${type} here.`, 'unsupported_op', {
      editor: 'photocraft',
    });
  }
  if (all.length === 1 && all[0]!.style === undefined) return all[0]!;
  const k = all.find((x) => x.style === style);
  if (!k) {
    throw new VerbError(
      `${type} in PhotoCraft takes style ${all.map((x) => x.style).join(', ')}.`,
      'bad_input',
      { fields: ['style'] }
    );
  }
  return k;
}

/** Whether Camera Raw's vignette lightens: it darkens with a negative amount. */
const lightens = (p: Params | undefined) => Number(p?.vignetteAmount) > 0;

/** Camera Raw's vignette in the verb's terms: one that lightens has an amount below 0, as in Photoshop. */
const vignetteRead = (p: Params) => {
  const v = vignetteFrom({
    ...(p.vignetteAmount !== undefined ? { amount: Math.abs(Number(p.vignetteAmount)) } : {}),
    ...(p.vignetteMidpoint !== undefined ? { midpoint: Number(p.vignetteMidpoint) } : {}),
    ...(p.vignetteFeather !== undefined ? { feather: Number(p.vignetteFeather) } : {}),
  });
  return lightens(p) ? { ...v, amount: -v.amount } : v;
};

function vignetteParams(a: Args, now?: Params): Params {
  const given = (['amount', 'midpoint', 'feather'] as const).filter((f) => a[f] !== undefined);
  if (now && !given.length) return {};
  const v = vignetteFor({
    ...(now ? vignetteRead(now) : VIGNETTE_DEFAULTS),
    ...Object.fromEntries(given.map((f) => [f, Number(a[f])])),
  });
  return {
    // The table is for one that darkens, which is all an amount in the call can ask for.
    vignetteAmount: lightens(now) && a.amount === undefined ? now!.vignetteAmount : -v.amount,
    vignetteMidpoint: v.midpoint,
    vignetteFeather: v.feather,
  };
}

/**
 * The parameters for the fields a call gives; a field the filter has no control for is refused.
 * `now` is what the filter has, for a re-tune.
 */
export function paramsOf(k: Codec, a: Args, size: Size, now?: Params): Params {
  const known = new Set(k.fields.map((f) => f.field));
  const extra = Object.keys(a).filter((f) => a[f] !== undefined && !COMMON.has(f) && !known.has(f));
  if (extra.length) {
    const what = k.style ? `${k.type} ${k.style}` : k.type;
    throw new VerbError(
      `PhotoCraft's ${what} has no control for ${extra.join(', ')}${known.size ? ` (it takes ${[...known].join(', ')})` : ''}: leave ${extra.length > 1 ? 'them' : 'it'} out.`,
      'unsupported_field',
      { editor: 'photocraft', fields: extra }
    );
  }
  if (k.type === 'vignette') return vignetteParams(a, now);
  // Gray unless told otherwise, as GIMP's.
  if (k.type === 'add_noise' && !now) a = { ...a, monochrome: a.monochrome ?? true };
  let out: Params = {};
  for (const f of k.fields)
    if (a[f.field] !== undefined) out = { ...out, ...f.to(a[f.field], size) };
  // radius_px sets both of shadows_highlights' radii; a radius of its own wins.
  if (k.type === 'shadows_highlights') {
    if (a.shadow_radius_px !== undefined) out.shadowRadius = Number(a.shadow_radius_px);
    if (a.highlight_radius_px !== undefined) out.highlightRadius = Number(a.highlight_radius_px);
  }
  return out;
}

/** The Camera Raw settings each single-purpose filter holds, and nothing else. */
const CAMERA_RAW_ONLY: Record<string, string[]> = {
  clarity: ['clarity', 'dehaze'],
  grain: ['grainAmount', 'grainSize', 'grainRoughness', 'seed'],
  vignette: ['vignetteAmount', 'vignetteFeather', 'vignetteMidpoint', 'vignetteRoundness'],
};

/** What a stored Smart Filter is, in add_effect's terms, with its settings. */
export function readFilter(
  command: string,
  params: Params,
  size: Size
): { type: string; style?: string; settings: Args } | undefined {
  // Relight's light is relight's own; its settings read back in PhotoCraft's terms.
  if (command === 'filter.render.relight') return { type: 'relight', settings: { ...params } };
  const all = CODECS.filter((k) => k.command === command);
  let k: (typeof all)[number] | undefined = all[0];
  if (command === 'filter.cameraRaw') {
    // Camera Raw holds clarity (add_adjustment), grain and the vignette (add_effect), and
    // develop's whole look: the settings it has say which.
    const keys = Object.keys(params).filter((x) => x !== 'encodingGamma');
    const one = Object.entries(CAMERA_RAW_ONLY).find(
      ([, own]) => keys.length > 0 && keys.every((x) => own.includes(x))
    )?.[0];
    if (one === undefined) return { type: 'develop', settings: developRead(params) };
    if (one === 'clarity') {
      const settings: Args = {};
      if (params.clarity !== undefined) settings.clarity = params.clarity;
      if (params.dehaze !== undefined) settings.dehaze = params.dehaze;
      return { type: 'clarity', settings };
    }
    k = all.find((x) => x.type === one);
  }
  if (!k) return undefined;
  if (k.type === 'vignette') return { type: k.type, settings: vignetteRead(params) };
  const settings: Args = {};
  for (const f of k.fields) {
    const v = f.from(params, size);
    if (v !== undefined && !(f.field in settings) && f.field !== 'style') settings[f.field] = v;
  }
  if (k.type === 'radial_blur' && params.method !== undefined) {
    return { type: k.type, style: String(params.method), settings };
  }
  return { type: k.type, ...(k.style ? { style: k.style } : {}), settings };
}
