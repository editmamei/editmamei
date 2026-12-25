/**
 * Effects, their live filter stacks and baking, matching a layer to its scene and Camera Raw
 * development (family Editing); fills (Design). Each verb is written by hand in the new form
 * (define.ts).
 */
import { defineVerb } from '../../define.js';
import type { VerbSpec } from '../../types.js';
import { BLEND_MODE, COLOR, FILE_PATH, LAYER, OPACITY, POINT } from '../fields.js';

/** The variants of the effects that have several (radial_blur, pixelate, distort, stylize, render). */
export const EFFECT_STYLES: Record<string, readonly string[]> = {
  radial_blur: ['spin', 'zoom'],
  pixelate: ['color_halftone', 'mosaic', 'crystallize', 'pointillize', 'facet', 'fragment'],
  distort: ['twirl', 'ripple', 'polar', 'wave', 'pinch', 'spherize', 'zigzag'],
  stylize: ['emboss', 'find_edges', 'solarize', 'wind', 'trace_contour', 'tiles'],
  render: ['clouds', 'difference_clouds', 'fibers'],
};

const percent = (description: string) => ({
  type: 'number',
  minimum: 0,
  maximum: 100,
  description,
});

const slider = (description: string) => ({
  type: 'number',
  minimum: -100,
  maximum: 100,
  description,
});

export const addEffect = defineVerb({
  name: 'add_effect',
  guide: {},
  family: 'editing',
  title: 'Add an effect',
  what: 'Add one effect to a layer: a blur, sharpening, noise, a stylize, distort, pixelate or render filter, a vignette, or a one-shot tone fix. A selection confines it. Photoshop keeps it editable as a Smart Filter (smart); GIMP adds a live filter on the layer.',
  when: 'One type per call; edit re-tunes one. For tone and color use add_adjustment; manage_filters lists, hides or removes them.',
  opField: 'type',
  common: ['layer', 'smart', 'opacity', 'edit', 'on_copy', 'name'],
  editField: 'edit',
  // Camera Raw writes a darkening vignette as a negative amount; the AI often sends it that way.
  prepare: (op, a) =>
    op === 'vignette' && Number(a.amount) < 0 ? { ...a, amount: -Number(a.amount) } : a,
  ops: [
    {
      name: 'gaussian_blur',
      consistency: 'intent',
      summary: 'An even blur of radius_px.',
      fields: ['radius_px'],
      requires: ['radius_px'],
      example: { type: 'gaussian_blur', radius_px: 4 },
    },
    {
      name: 'motion_blur',
      consistency: 'intent',
      summary: 'Streaks length_px long along angle_degrees.',
      fields: ['length_px', 'angle_degrees'],
      requires: ['length_px'],
      example: { type: 'motion_blur', length_px: 30, angle_degrees: 0 },
    },
    {
      name: 'lens_blur',
      consistency: 'intent',
      summary: 'A soft-focus blur of radius_px.',
      fields: [
        'radius_px',
        'iris_shape',
        'iris_curvature',
        'iris_rotation_degrees',
        'specular_brightness',
        'specular_threshold',
        'amount',
        'distribution',
        'monochrome',
        'depth_source',
        'focal_distance',
        'invert_depth',
      ],
      requires: ['radius_px'],
      example: { type: 'lens_blur', radius_px: 12 },
    },
    {
      name: 'radial_blur',
      consistency: 'intent',
      summary: 'style spin or zoom around center, amount strong.',
      fields: ['amount', 'style', 'center', 'center_percent', 'render_quality'],
      example: { type: 'radial_blur', style: 'zoom', amount: 20 },
    },
    {
      name: 'surface_blur',
      consistency: 'intent',
      summary: 'Smooths texture, keeps edges.',
      fields: ['radius_px', 'threshold'],
      example: { type: 'surface_blur', radius_px: 4 },
    },
    {
      name: 'box_blur',
      consistency: 'intent',
      summary: 'A square-kernel blur of radius_px.',
      fields: ['radius_px'],
      requires: ['radius_px'],
      example: { type: 'box_blur', radius_px: 8 },
    },
    {
      name: 'average',
      consistency: 'exact',
      summary: 'Fills with the average color.',
      fields: [],
      example: { type: 'average' },
    },
    {
      name: 'sharpen',
      consistency: 'intent',
      summary: 'Unsharp mask: amount, radius_px, threshold.',
      fields: ['amount', 'radius_px', 'threshold'],
      requires: ['amount', 'radius_px'],
      example: { type: 'sharpen', amount: 80, radius_px: 1.5 },
    },
    {
      name: 'smart_sharpen',
      consistency: 'intent',
      summary: 'amount, radius_px; remove_blur, the blur to undo.',
      fields: [
        'amount',
        'radius_px',
        'remove_blur',
        'angle_degrees',
        'shadow_fade',
        'shadow_width',
        'shadow_radius_px',
        'highlight_fade',
        'highlight_width',
        'highlight_radius_px',
      ],
      example: { type: 'smart_sharpen', amount: 120, radius_px: 1 },
    },
    {
      name: 'high_pass',
      consistency: 'exact',
      summary: 'Detail finer than radius_px, over gray.',
      fields: ['radius_px'],
      requires: ['radius_px'],
      example: { type: 'high_pass', radius_px: 3 },
    },
    {
      name: 'add_noise',
      consistency: 'intent',
      summary: 'amount of noise; distribution, monochrome.',
      fields: ['amount', 'distribution', 'monochrome', 'alpha_noise', 'seed'],
      requires: ['amount'],
      example: { type: 'add_noise', amount: 3 },
    },
    {
      name: 'grain',
      consistency: 'intent',
      summary: 'Film grain, editable: amount, grain_size, roughness.',
      fields: ['amount', 'grain_size', 'roughness'],
      example: { type: 'grain', amount: 20 },
    },
    {
      name: 'noise_reduction',
      consistency: 'intent',
      summary: 'strength; preserve_details, color_noise.',
      fields: [
        'strength',
        'preserve_details',
        'color_noise',
        'sharpen_details',
        'remove_jpeg_artifact',
        'per_channel',
      ],
      example: { type: 'noise_reduction', strength: 6 },
    },
    {
      name: 'median',
      consistency: 'exact',
      summary: 'Median of radius_px around each pixel.',
      fields: ['radius_px'],
      requires: ['radius_px'],
      example: { type: 'median', radius_px: 2 },
    },
    {
      name: 'dust_and_scratches',
      consistency: 'exact',
      summary: 'Removes specks under radius_px beyond threshold.',
      fields: ['radius_px', 'threshold'],
      requires: ['radius_px'],
      example: { type: 'dust_and_scratches', radius_px: 2, threshold: 12 },
    },
    {
      name: 'despeckle',
      consistency: 'exact',
      summary: 'A light blur that keeps edges.',
      fields: [],
      example: { type: 'despeckle' },
    },
    {
      name: 'pixelate',
      consistency: 'intent',
      summary: 'style, with cell_size_px.',
      fields: ['style', 'cell_size_px', 'screen_angles_degrees'],
      requires: ['style'],
      example: { type: 'pixelate', style: 'mosaic', cell_size_px: 12 },
    },
    {
      name: 'distort',
      consistency: 'intent',
      summary: 'style; amount, or angle_degrees for twirl.',
      fields: [
        'style',
        'amount',
        'angle_degrees',
        'ripple_size',
        'undefined_areas',
        'polar_conversion',
        'ridges',
        'horizontal_scale',
        'vertical_scale',
        'seed',
        'wave_generators',
        'wavelength_min',
        'wavelength_max',
        'amplitude_min',
        'amplitude_max',
      ],
      requires: ['style'],
      example: { type: 'distort', style: 'twirl', angle_degrees: 60 },
    },
    {
      name: 'stylize',
      consistency: 'intent',
      summary: 'style; angle_degrees and amount for emboss.',
      fields: [
        'style',
        'angle_degrees',
        'amount',
        'wind_method',
        'wind_direction',
        'contour_edge',
        'tile_offset_percent',
        'relief_height_px',
        'contour_level',
        'tile_count',
      ],
      requires: ['style'],
      example: { type: 'stylize', style: 'find_edges' },
    },
    {
      name: 'render',
      consistency: 'intent',
      summary: 'style, from the foreground and background colors.',
      fields: ['style', 'variance', 'fiber_strength', 'seed'],
      requires: ['style'],
      example: { type: 'render', style: 'clouds' },
    },
    {
      name: 'maximum',
      consistency: 'exact',
      summary: 'Spreads light areas by radius_px.',
      fields: ['radius_px', 'preserve_shape'],
      requires: ['radius_px'],
      example: { type: 'maximum', radius_px: 2 },
    },
    {
      name: 'minimum',
      consistency: 'exact',
      summary: 'Spreads dark areas by radius_px.',
      fields: ['radius_px', 'preserve_shape'],
      requires: ['radius_px'],
      example: { type: 'minimum', radius_px: 2 },
    },
    {
      name: 'offset',
      consistency: 'exact',
      summary: 'Shifts by shift_px, wrapping the edges.',
      fields: ['shift_px'],
      requires: ['shift_px'],
      example: { type: 'offset', shift_px: [200, 0] },
    },
    {
      name: 'displace',
      consistency: 'exact',
      summary: 'Warps by the map at file_path.',
      fields: ['file_path', 'horizontal_scale', 'vertical_scale', 'map_fit', 'undefined_areas'],
      requires: ['file_path'],
      example: {
        type: 'displace',
        file_path: 'C:/Maps/ripple.psd',
        horizontal_scale: 10,
        vertical_scale: 10,
      },
    },
    {
      name: 'oil_paint',
      consistency: 'intent',
      summary: 'Brush strokes: stylization, cleanliness.',
      fields: [
        'stylization',
        'cleanliness',
        'brush_scale',
        'bristle_detail',
        'light_direction_degrees',
        'shine',
        'lighting',
      ],
      example: { type: 'oil_paint', stylization: 4 },
    },
    {
      name: 'vignette',
      consistency: 'intent',
      summary:
        'Darkens the corners by amount, 0-100. A negative amount, as Camera Raw writes it, darkens the same.',
      fields: ['amount', 'feather', 'midpoint', 'center_percent'],
      example: { type: 'vignette', amount: 30 },
    },
    {
      name: 'shadows_highlights',
      consistency: 'intent',
      summary: 'Lifts shadows, recovers highlights.',
      fields: [
        'shadows',
        'highlights',
        'radius_px',
        'shadow_width',
        'highlight_width',
        'shadow_radius_px',
        'highlight_radius_px',
        'color_correction',
        'highlight_color_correction',
        'midtone_contrast',
        'black_clip_percent',
        'white_clip_percent',
        'white_point_shift',
      ],
      example: { type: 'shadows_highlights', shadows: 35, highlights: 10 },
    },
    {
      name: 'color_lookup',
      consistency: 'exact',
      summary: 'Bakes a .cube or .3dl LUT in.',
      fields: ['lut'],
      requires: ['lut'],
      example: { type: 'color_lookup', lut: 'Moonlight.3DL' },
    },
    {
      name: 'equalize',
      consistency: 'exact',
      summary: 'Spreads the tones evenly.',
      fields: [],
      example: { type: 'equalize' },
    },
  ],
  input: {
    type: 'object',
    properties: {
      type: { type: 'string', description: 'The effect. One per call.' },
      layer: {
        ...LAYER,
        description:
          'The layer it applies to, by name. Default: the selected layer; when that is an adjustment layer, Photoshop uses the photo layer below it.',
      },
      edit: {
        type: 'string',
        minLength: 1,
        description:
          "Re-tune an effect added earlier instead of adding one: its filter_id from manage_filters list (Photoshop: on layer; grain there is a layer, so its name). type, and style where it has one, must be its own; radial_blur may switch spin and zoom. Fields left out keep their values. Baked effects can't be re-tuned.",
      },
      smart: {
        type: 'boolean',
        description:
          'Photoshop and PhotoCraft. true (the default) keeps it editable as a Smart Filter, making the layer a Smart Object first if it is not one. false bakes it into the pixels. In Photoshop shadows_highlights, equalize and lens_blur are always baked, grain and vignette always editable; in PhotoCraft only equalize is always baked. GIMP effects are always live filters.',
      },
      opacity: {
        ...OPACITY,
        description:
          'How strongly it shows, 0-100 percent. Default 100. Photoshop and PhotoCraft, on an editable effect.',
      },
      radius_px: {
        type: 'number',
        minimum: 0,
        maximum: 1000,
        description:
          'Radius in pixels. Each effect keeps its own range: gaussian_blur and sharpen up to 250, lens_blur up to 100; GIMP takes surface_blur from 1 to 6.',
      },
      length_px: {
        type: 'number',
        minimum: 1,
        maximum: 999,
        description: 'Streak length in pixels.',
      },
      angle_degrees: {
        type: 'number',
        minimum: -999,
        maximum: 999,
        description:
          'Degrees, counterclockwise from horizontal: motion_blur and emboss -360 to 360, twirl -999 to 999 (positive turns clockwise). Default 0.',
      },
      amount: {
        type: 'number',
        minimum: -999,
        maximum: 999,
        description:
          'Strength. Percent for sharpen and smart_sharpen (1-500), add_noise (0.1-400), lens_blur noise (0-100) and emboss; 0-100 for radial_blur, grain and vignette; -999 to 999 for ripple, -100 to 100 for pinch, spherize and zigzag.',
      },
      threshold: {
        type: 'integer',
        minimum: 0,
        maximum: 255,
        description: 'Levels, 0-255: differences smaller than this count as texture.',
      },
      style: {
        type: 'string',
        enum: [...new Set(Object.values(EFFECT_STYLES).flat())],
        description:
          'The variant. radial_blur: spin, zoom. pixelate: color_halftone, mosaic, crystallize, pointillize, facet, fragment. distort: twirl, ripple, polar, wave, pinch, spherize, zigzag. stylize: emboss, find_edges, solarize, wind, trace_contour, tiles. render: clouds, difference_clouds, fibers.',
      },
      cell_size_px: {
        type: 'integer',
        minimum: 2,
        maximum: 300,
        description:
          'Cell size in pixels: 2-300 for mosaic, 3-300 for crystallize and pointillize, the dot radius (4-127) for color_halftone.',
      },
      center: {
        ...POINT,
        description: 'The center, [x, y] in document pixels. Default the middle.',
      },
      strength: {
        type: 'number',
        minimum: 1,
        maximum: 10,
        description: 'How much noise to remove, 1-10. Default 5.',
      },
      preserve_details: percent('Detail kept, 0-100 percent. Default 50.'),
      color_noise: percent('Color speckle removed, 0-100 percent. Default 45.'),
      remove_blur: {
        type: 'string',
        enum: ['gaussian', 'lens', 'motion'],
        description: 'The blur to undo. Default lens.',
      },
      distribution: {
        type: 'string',
        enum: ['uniform', 'gaussian'],
        description: 'How noise values spread. Default uniform.',
      },
      monochrome: {
        type: 'boolean',
        description: 'Gray noise only. Default true for add_noise in PhotoCraft, else false.',
      },
      shift_px: {
        ...POINT,
        description: 'How far to shift, [x, y] in pixels: positive moves right and down.',
      },
      file_path: {
        ...FILE_PATH,
        description:
          'The displacement map, a .psd: gray leaves pixels, lighter and darker push them.',
      },
      horizontal_scale: {
        type: 'number',
        minimum: -999,
        maximum: 999,
        description:
          'displace: horizontal push in percent, -999 to 999, default 10. wave: horizontal scale, 1-100, default 100.',
      },
      vertical_scale: {
        type: 'number',
        minimum: -999,
        maximum: 999,
        description: 'Vertical push in percent, -999 to 999. Default 10.',
      },
      lut: {
        type: 'string',
        description:
          'color_lookup: a .cube or .3dl LUT, by the name Photoshop lists (such as "TealOrangePlusContrast.3DL") or an absolute path. .look files are refused.',
      },
      name: {
        type: 'string',
        description:
          'GIMP: the live filter\u2019s name in manage_filters list, made unique. Photoshop and PhotoCraft name their Smart Filters themselves.',
      },
      iris_curvature: percent(
        'lens_blur, Photoshop: how round the iris blades are, 0 polygonal to 100 circular. Default 0.'
      ),
      iris_rotation_degrees: {
        type: 'number',
        minimum: 0,
        maximum: 360,
        description: 'lens_blur, Photoshop: turns the iris blades, 0-360. Default 0.',
      },
      specular_brightness: {
        type: 'number',
        minimum: 0,
        maximum: 255,
        description:
          'lens_blur: boosts bright out-of-focus highlights, 0-255. Default 0 (none). GIMP takes it as its highlight boost.',
      },
      specular_threshold: {
        type: 'number',
        minimum: 0,
        maximum: 255,
        description:
          'lens_blur, Photoshop: the brightness above which a pixel counts as a highlight, 0-255. Default 255 (none).',
      },
      focal_distance: {
        type: 'number',
        minimum: 0,
        maximum: 255,
        description:
          'lens_blur, Photoshop: the depth that stays sharp, 0-255, with depth_source other than none. Default 0.',
      },
      invert_depth: {
        type: 'boolean',
        description: 'lens_blur, Photoshop: flip the depth map. Default false.',
      },
      shadow_fade: percent(
        'smart_sharpen, Photoshop: how much sharpening fades in shadows, 0-100. Default 0.'
      ),
      highlight_fade: percent(
        'smart_sharpen, Photoshop: how much sharpening fades in highlights, 0-100. Default 0.'
      ),
      sharpen_details: percent(
        'noise_reduction, Photoshop: sharpening after the reduction, 0-100. Default 25.'
      ),
      remove_jpeg_artifact: {
        type: 'boolean',
        description: 'noise_reduction, Photoshop: remove JPEG block artifacts. Default false.',
      },
      per_channel: {
        type: 'boolean',
        description:
          'noise_reduction, Photoshop: reduce each color channel on its own. Default false.',
      },
      ridges: {
        type: 'integer',
        minimum: 0,
        maximum: 20,
        description: 'zigzag: how many concentric ridges, 0-20. Default 5.',
      },
      seed: {
        type: 'integer',
        minimum: 0,
        maximum: 4294967295,
        description:
          'The random pattern: the same seed gives the same result. wave and fibers default 12345; add_noise, GIMP, default 0. Not for Photoshop add_noise.',
      },
      variance: {
        type: 'integer',
        minimum: 1,
        maximum: 64,
        description: 'fibers: color variance and streak length, 1-64. Default 16.',
      },
      fiber_strength: {
        type: 'integer',
        minimum: 1,
        maximum: 64,
        description: 'fibers: how defined the fibers are, 1-64. Default 4.',
      },
      brush_scale: {
        type: 'number',
        minimum: 0.1,
        maximum: 2,
        description: 'oil_paint: brush size, 0.1-2. Default 0.8.',
      },
      bristle_detail: {
        type: 'number',
        minimum: 0,
        maximum: 10,
        description: 'oil_paint: bristle detail, 0-10. Default 10.',
      },
      light_direction_degrees: {
        type: 'integer',
        minimum: -180,
        maximum: 180,
        description: 'oil_paint: the lighting angle, -180 to 180. Default -60.',
      },
      shine: {
        type: 'number',
        minimum: 0,
        maximum: 10,
        description: 'oil_paint: how much the strokes shine, 0-10. Default 1.3.',
      },
      lighting: {
        type: 'boolean',
        description: 'oil_paint: apply the lighting relief. Default true.',
      },
      alpha_noise: percent(
        'add_noise, GIMP: noise added to the alpha channel too, 0-100. Default 0.'
      ),
      feather: percent('vignette: how gradual the edge is, 0 hard to 100. Default 50.'),
      midpoint: percent('vignette: how far out the darkening starts, 0-100. Default 50.'),
      iris_shape: {
        type: 'string',
        enum: ['triangle', 'square', 'pentagon', 'hexagon', 'heptagon', 'octagon'],
        description:
          'lens_blur: the aperture, which shapes out-of-focus highlights; fewer blades look more polygonal. Default hexagon.',
      },
      depth_source: {
        type: 'string',
        enum: ['none', 'transparency', 'layer_mask'],
        description:
          "lens_blur: what says how far each part is, so the blur varies with depth. none blurs evenly; transparency uses the layer's own transparency, layer_mask its mask. Default none.",
      },
      center_percent: {
        ...POINT,
        description:
          'radial_blur, and vignette in GIMP: the center as [x, y] percent of the width and height, 0-100. Default [50, 50]. Not with center.',
      },
      wave_generators: {
        type: 'integer',
        minimum: 1,
        maximum: 999,
        description: 'wave: how many waves are mixed. Default 5.',
      },
      wavelength_min: {
        type: 'integer',
        minimum: 1,
        maximum: 998,
        description: 'wave: the shortest wavelength, not above wavelength_max. Default 10.',
      },
      wavelength_max: {
        type: 'integer',
        minimum: 1,
        maximum: 999,
        description: 'wave: the longest wavelength. Default 120.',
      },
      amplitude_min: {
        type: 'integer',
        minimum: 1,
        maximum: 998,
        description: 'wave: the smallest wave height, not above amplitude_max. Default 5.',
      },
      amplitude_max: {
        type: 'integer',
        minimum: 1,
        maximum: 999,
        description: 'wave: the largest wave height. Default 35.',
      },
      polar_conversion: {
        type: 'string',
        enum: ['rect_to_polar', 'polar_to_rect'],
        description:
          'polar: rect_to_polar wraps the image into a circle, polar_to_rect unwraps it. Default rect_to_polar.',
      },
      wind_method: {
        type: 'string',
        enum: ['wind', 'blast', 'stagger'],
        description: 'wind: the streak style, from fine to heavy. Default wind.',
      },
      wind_direction: {
        type: 'string',
        enum: ['left', 'right'],
        description: 'wind: which way the streaks run. Default left.',
      },
      screen_angles_degrees: {
        type: 'array',
        description:
          'color_halftone: the screen angle of each of the four channels, in degrees, -360 to 360. Default [108, 162, 90, 45].',
        items: { type: 'integer', minimum: -360, maximum: 360 },
        minItems: 4,
        maxItems: 4,
      },
      relief_height_px: {
        type: 'integer',
        minimum: 1,
        maximum: 100,
        description: 'emboss: the height of the relief in pixels. Default 3.',
      },
      contour_level: {
        type: 'integer',
        minimum: 0,
        maximum: 255,
        description: 'trace_contour: the brightness the contour follows, 0-255. Default 128.',
      },
      tile_count: {
        type: 'integer',
        minimum: 1,
        maximum: 99,
        description: 'tiles: how many tiles across, 1-99. Default 10.',
      },
      contour_edge: {
        type: 'string',
        enum: ['lower', 'upper'],
        description: 'trace_contour: trace the lower or upper edge of the level. Default lower.',
      },
      tile_offset_percent: {
        type: 'integer',
        minimum: 1,
        maximum: 99,
        description: 'tiles: the most a tile may shift, 1-99 percent. Default 10.',
      },
      on_copy: {
        type: 'boolean',
        description:
          'Photoshop and PhotoCraft. true applies it to a duplicate of the layer and leaves the original as it is; the copy is baked, so not with smart true, opacity or edit. Default false.',
      },
      render_quality: {
        type: 'string',
        enum: ['draft', 'good', 'best'],
        description: 'radial_blur: how smooth it renders; best is slowest. Default good.',
      },
      ripple_size: {
        type: 'string',
        enum: ['small', 'medium', 'large'],
        description: 'ripple: the wavelength of the ripples. Default medium.',
      },
      undefined_areas: {
        type: 'string',
        enum: ['repeat_edge', 'wrap_around'],
        description:
          'wave and displace: what fills the areas pushed outside the layer. Default repeat_edge.',
      },
      preserve_shape: {
        type: 'string',
        enum: ['roundness', 'squareness'],
        description: 'maximum and minimum: the shape the spread keeps. Default roundness.',
      },
      map_fit: {
        type: 'string',
        enum: ['stretch_to_fit', 'tile'],
        description:
          'displace: stretch the map to the layer, or repeat it. Default stretch_to_fit.',
      },
      stylization: {
        type: 'number',
        minimum: 0.1,
        maximum: 10,
        description: 'Stroke stylization, 0.1-10. Default 4.',
      },
      cleanliness: {
        type: 'number',
        minimum: 0,
        maximum: 10,
        description: 'Stroke smoothness, 0-10. Default 2.3.',
      },
      shadows: percent('Shadow lift, 0-100. Default 35.'),
      highlights: percent('Highlight recovery, 0-100. Default 0.'),
      shadow_width: percent(
        'shadows_highlights: how far into the midtones shadows reach, 0-100. Default 50. GIMP has one width for both: give both the same.'
      ),
      highlight_width: percent(
        'shadows_highlights: how far into the midtones highlights reach, 0-100. Default 50.'
      ),
      shadow_radius_px: {
        type: 'number',
        minimum: 0,
        maximum: 2500,
        description:
          'shadows_highlights: the shadows\u2019 own radius in pixels, over radius_px. Default 30. GIMP has one radius: give both the same.',
      },
      highlight_radius_px: {
        type: 'number',
        minimum: 0,
        maximum: 2500,
        description:
          'shadows_highlights: the highlights\u2019 own radius in pixels, over radius_px.',
      },
      color_correction: slider(
        'shadows_highlights: color kept in the lifted shadows, -100 to 100. Default 20.'
      ),
      highlight_color_correction: slider(
        'shadows_highlights, GIMP: color kept in the recovered highlights, -100 to 100. Default 0.'
      ),
      midtone_contrast: slider('shadows_highlights, Photoshop: midtone contrast. Default 0.'),
      black_clip_percent: {
        type: 'number',
        minimum: 0,
        maximum: 50,
        description:
          'shadows_highlights, Photoshop: how much of the darkest pixels to clip to black, percent. Default 0.01.',
      },
      white_clip_percent: {
        type: 'number',
        minimum: 0,
        maximum: 50,
        description:
          'shadows_highlights, Photoshop: how much of the brightest pixels to clip to white, percent. Default 0.01.',
      },
      white_point_shift: {
        type: 'number',
        minimum: -10,
        maximum: 10,
        description:
          'shadows_highlights, GIMP: shifts the white point; positive brightens the top end. Default 0.',
      },
      grain_size: percent('Grain size, 0-100. Default 25.'),
      roughness: percent('How clumpy the grain is, 0-100. Default 50.'),
    },
  },
  scope: 'document',
  activity: 'mutate',
  replaces: ['ps_filter', 'gimp_add_effect', 'ps_apply_adjustment'],
});

export const manageFilters = defineVerb({
  name: 'manage_filters',
  family: 'editing',
  title: 'Live filters',
  what: 'List, show, hide or remove the editable effects on a layer: Photoshop Smart Filters, GIMP live filters (adjustments and effects).',
  when: 'list first: each filter comes with the filter_id the other ops take.',
  opField: 'op',
  common: ['layer'],
  ops: [
    {
      name: 'list',
      consistency: 'n/a',
      summary:
        'Each filter with its filter_id, name and whether it shows; filter_id for one. Read-only.',
      fields: ['filter_id'],
      example: { op: 'list' },
    },
    {
      name: 'show',
      consistency: 'n/a',
      summary: 'Turn filter_id back on.',
      fields: ['filter_id'],
      requires: ['filter_id'],
      example: { op: 'show', filter_id: 1 },
    },
    {
      name: 'hide',
      consistency: 'n/a',
      summary: 'Turn filter_id off, keeping its settings.',
      fields: ['filter_id'],
      requires: ['filter_id'],
      example: { op: 'hide', filter_id: 1 },
    },
    {
      name: 'remove',
      consistency: 'n/a',
      summary: 'Delete filter_id, or every one in filter_ids.',
      fields: ['filter_id', 'filter_ids'],
      example: { op: 'remove', filter_id: 1 },
    },
    {
      name: 'set_blend',
      consistency: 'n/a',
      summary: 'Set the opacity and blend_mode of filter_id (Photoshop).',
      fields: ['filter_id', 'opacity', 'blend_mode'],
      requires: ['filter_id'],
      example: { op: 'set_blend', filter_id: 1, opacity: 60 },
    },
  ],
  input: {
    type: 'object',
    properties: {
      op: { type: 'string', description: 'What to do. One per call.' },
      layer: {
        ...LAYER,
        description:
          'Photoshop and PhotoCraft: the Smart Object whose filters these are. Default: the selected layer. GIMP: list only, to show one layer; its filter ids are unique in the document.',
      },
      filter_id: {
        type: 'integer',
        minimum: 1,
        maximum: 2147483647,
        description:
          'The filter, as list gives it. In Photoshop and PhotoCraft it counts from 1 at the bottom of the layer\u2019s Smart Filters, so it shifts when one below is removed.',
      },
      filter_ids: {
        type: 'array',
        description: 'remove: several filters at once, as list gives them, instead of filter_id.',
        minItems: 1,
        maxItems: 100,
        items: { type: 'integer', minimum: 1, maximum: 2147483647 },
      },
      opacity: { ...OPACITY, description: 'The filter\u2019s opacity, 0-100 percent.' },
      blend_mode: {
        ...BLEND_MODE,
        description: 'How the filtered result blends with the layer under it.',
      },
    },
  },
  scope: 'document',
  activity: 'mutate',
  replaces: ['gimp_filter'],
});

export const bake = defineVerb({
  name: 'bake',
  family: 'editing',
  title: 'Bake',
  what: 'Turn a layer\u2019s live effects into plain pixels.',
  when: 'Use it when a later step needs real pixels. It can\u2019t be taken back in GIMP: history op=checkpoint first.',
  opField: 'op',
  common: ['layer'],
  ops: [
    {
      name: 'in_place',
      consistency: 'n/a',
      summary:
        'Into the layer itself: its live filters (GIMP; a text layer stays text), or its Smart Filters and Smart Object (Photoshop and PhotoCraft, which rasterize it). all bakes every layer that has filters (GIMP, PhotoCraft).',
      fields: ['all'],
      example: { op: 'in_place', layer: 'Background' },
    },
    {
      name: 'new_layer',
      consistency: 'n/a',
      summary:
        'Photoshop and PhotoCraft: a new pixel layer with the whole look of layer, its Smart Filters, clipped adjustments and styles; the original stays.',
      fields: [],
      example: { op: 'new_layer', layer: 'Portrait' },
    },
  ],
  input: {
    type: 'object',
    properties: {
      op: { type: 'string', description: 'Where the pixels go. One per call.' },
      layer: { ...LAYER, description: 'The layer to bake, by name. Default: the selected layer.' },
      all: {
        type: 'boolean',
        description: 'Every layer with live filters, instead of layer. Default false.',
      },
    },
  },
  scope: 'document',
  destructive: true,
  activity: 'mutate',
  replaces: ['gimp_bake', 'ps_bake_layer'],
});

export const fill = defineVerb({
  name: 'fill',
  guide: {},
  family: 'design',
  title: 'Fill',
  what: 'Paint a color into a layer\u2019s pixels, or add an editable color or gradient fill layer. A selection confines it: the pixels inside it, or the fill layer\u2019s mask.',
  when: 'Use color_layer or gradient_layer to keep it editable; color changes a pixel layer’s pixels.',
  opField: 'op',
  common: ['layer'],
  ops: [
    {
      name: 'color',
      consistency: 'exact',
      summary:
        'Recolor a color fill or shape layer in place, or paint a pixel layer (in the selection).',
      fields: ['color'],
      requires: ['color'],
      example: { op: 'color', color: '#ffffff' },
    },
    {
      name: 'color_layer',
      consistency: 'exact',
      summary:
        'A new solid color fill layer above layer; name, blend_mode, opacity. The selection becomes its mask; mask_from_selection false leaves it off, invert_mask masks the rest.',
      fields: [
        'color',
        'name',
        'blend_mode',
        'opacity',
        'group',
        'mask_from_selection',
        'invert_mask',
      ],
      requires: ['color'],
      example: { op: 'color_layer', color: '#1d2a44', blend_mode: 'soft_light', opacity: 40 },
    },
    {
      name: 'gradient_layer',
      consistency: 'intent',
      summary:
        'A new gradient fill layer above layer: stops, angle_degrees, style; name, blend_mode, opacity.',
      fields: [
        'stops',
        'angle_degrees',
        'style',
        'scale_percent',
        'reverse',
        'dither',
        'offset_percent',
        'opacity_stops',
        'start',
        'end',
        'center',
        'radius_px',
        'name',
        'blend_mode',
        'opacity',
        'group',
        'mask_from_selection',
        'invert_mask',
      ],
      requires: ['stops'],
      example: {
        op: 'gradient_layer',
        stops: [
          { color: '#1d2a44', at: 0 },
          { color: '#1d2a44', at: 100, opacity: 0 },
        ],
        angle_degrees: -90,
      },
    },
  ],
  input: {
    type: 'object',
    properties: {
      op: { type: 'string', description: 'What to fill. One per call.' },
      layer: {
        ...LAYER,
        description:
          'color: the layer to paint. Otherwise the new layer goes above it. Default: the selected layer.',
      },
      color: COLOR,
      name: { type: 'string', description: 'A name for the new layer.' },
      blend_mode: BLEND_MODE,
      opacity: { ...OPACITY, description: 'The new layer\u2019s opacity, 0-100 percent.' },
      stops: {
        type: 'array',
        description:
          'Two to eight {color, at, opacity}: at from 0 (the start) to 100 (the end), rising; opacity 0-100, default 100.',
        minItems: 2,
        maxItems: 8,
        items: {
          type: 'object',
          properties: {
            color: COLOR,
            at: { type: 'number', minimum: 0, maximum: 100, description: 'Where, 0-100.' },
            opacity: {
              type: 'number',
              minimum: 0,
              maximum: 100,
              description: 'Opacity there, 0-100. Default 100.',
            },
          },
          required: ['color', 'at'],
        },
      },
      angle_degrees: {
        type: 'number',
        minimum: -180,
        maximum: 180,
        description:
          'The direction from the first stop to the last, in degrees: 90 (the default) runs bottom to top, 0 left to right, -90 top to bottom.',
      },
      group: {
        type: 'string',
        description:
          'Put the new layer inside this group, by name, at its top. Default: where layer is.',
      },
      mask_from_selection: {
        type: 'boolean',
        description:
          'Confine a new fill layer to the selection, as its mask (default true). false fills the whole layer.',
      },
      invert_mask: {
        type: 'boolean',
        description:
          'Invert the selection mask, so a selected sky leaves the sky alone and fills the rest. Needs a selection. Default false.',
      },
      start: {
        ...POINT,
        description:
          'GIMP and PhotoCraft, linear: where the first stop sits, [x, y] in image pixels. With end; not with angle_degrees, scale_percent or offset_percent.',
      },
      end: {
        ...POINT,
        description:
          'GIMP and PhotoCraft, linear: where the last stop sits, [x, y] in image pixels. With start.',
      },
      center: {
        ...POINT,
        description:
          'GIMP and PhotoCraft, radial: where the first stop sits, [x, y] in image pixels. Default the image center (GIMP; PhotoCraft takes it with radius_px).',
      },
      radius_px: {
        type: 'number',
        minimum: 1,
        maximum: 100000,
        description:
          'GIMP and PhotoCraft, radial: the distance in pixels at which the last stop is reached. Default half the image diagonal (GIMP; PhotoCraft takes it with center).',
      },
      style: {
        type: 'string',
        enum: ['linear', 'radial', 'angle', 'reflected', 'diamond'],
        description:
          'linear (default) or radial, from the middle out; angle, reflected and diamond are Photoshop\u2019s.',
      },
      scale_percent: {
        type: 'number',
        minimum: 10,
        maximum: 150,
        description: 'How far the ramp stretches, 10-150 percent of the image span. Default 100.',
      },
      reverse: { type: 'boolean', description: 'Run the stops the other way. Default false.' },
      dither: {
        type: 'boolean',
        description: 'Photoshop and PhotoCraft. Dither to reduce banding. Default true.',
      },
      offset_percent: {
        ...POINT,
        description:
          'Move the gradient’s center by [x, y] percent of the image, positive right and down, -100 to 100. Default [0, 0].',
      },
      opacity_stops: {
        type: 'array',
        description:
          'Photoshop and PhotoCraft. Opacity along the ramp on its own positions, instead of opacity on each stop: {at, opacity}, at 0-100 and rising, opacity 0-100. Not with stop opacity.',
        minItems: 2,
        maxItems: 8,
        items: {
          type: 'object',
          properties: {
            at: { type: 'number', minimum: 0, maximum: 100, description: 'Where, 0-100.' },
            opacity: { type: 'number', minimum: 0, maximum: 100, description: 'Opacity there.' },
          },
          required: ['at', 'opacity'],
        },
      },
    },
  },
  scope: 'document',
  activity: 'mutate',
  replaces: ['ps_fill_layer', 'ps_add_fill_layer', 'gimp_fill'],
});

export const matchLayer = defineVerb({
  name: 'match_layer',
  family: 'editing',
  title: 'Match a layer to its scene',
  what: 'Pull a pasted layer\u2019s color and tone toward the pixels around or below it, with editable curves (GIMP: curves filters; PhotoCraft: a Curves layer clipped to it). Calling it again replaces the earlier match.',
  when: 'Use it after placing, cutting out and moving the layer. GIMP and PhotoCraft.',
  ops: [
    {
      name: 'default',
      consistency: 'intent',
      summary:
        'layer is the pasted layer; reference says what it is matched to, match what moves, strength how far.',
      fields: [
        'layer',
        'reference',
        'match',
        'strength',
        'surround_px',
        'edge_contract_px',
        'edge_feather_px',
      ],
      example: { layer: 'Pasted person', reference: 'surround', strength: 70 },
    },
  ],
  input: {
    type: 'object',
    properties: {
      layer: { ...LAYER, description: 'The pasted layer, by name. Default: the selected layer.' },
      reference: {
        type: 'string',
        enum: ['surround', 'below'],
        description:
          'surround (default): a ring of the picture just outside the layer\u2019s edge. below: everything under the layer\u2019s box.',
      },
      match: {
        type: 'string',
        enum: ['both', 'color', 'tone'],
        description:
          'both (default) and color move each color channel; tone moves brightness and contrast only.',
      },
      strength: percent('How far to move toward the reference, 0-100 percent. Default 70.'),
      surround_px: {
        type: 'integer',
        minimum: 1,
        maximum: 400,
        description:
          'surround ring width in pixels, 1-400. Default about 12% of the layer\u2019s long side.',
      },
      edge_contract_px: {
        type: 'integer',
        minimum: 0,
        maximum: 20,
        description: 'Pull the layer\u2019s edge in by this many pixels, 0-20, to hide a fringe.',
      },
      edge_feather_px: {
        type: 'integer',
        minimum: 0,
        maximum: 50,
        description: 'Soften the layer\u2019s edge by this many pixels, 0-50.',
      },
    },
  },
  scope: 'document',
  activity: 'mutate',
  replaces: ['gimp_match_layer'],
});

const CRS_CURVE = {
  type: 'array',
  description: '[input, output] pairs, 0-255, input rising.',
  minItems: 2,
  items: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'number' } },
} as const;

const HSL_COLORS = ['red', 'orange', 'yellow', 'green', 'aqua', 'blue', 'purple', 'magenta'];

const perColor = (what: string) => ({
  type: 'object',
  description: `${what} of each color, -100 to 100.`,
  properties: Object.fromEntries(HSL_COLORS.map((c) => [c, slider(`${c}, -100 to 100.`)])),
  additionalProperties: false,
});

/** The develop settings, the same names whether they go to a raw file or an open layer. */
const DEVELOP_SHARED = [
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
  'sharpening',
  'noise_reduction',
  'color_grade',
  'hsl',
  'grain',
  'vignette',
  'lens',
] as const;

export const DEVELOP_FILE_ONLY = [
  'saturation',
  'white_balance',
  'temperature_kelvin',
  'auto_tone',
  'upright',
  'lens_profile',
  'preset',
  'shadow_tint',
  'perspective',
  'crop',
  'black_and_white',
  'camera_profile',
  'tone_curve',
] as const;

export const develop = defineVerb({
  name: 'develop',
  guide: {
    ops: {
      adjust_file: { notes: ['The file’s old sidecar is backed up before the merge.'] },
      list_presets: { notes: ['Each comes back by the name `preset` takes.'] },
    },
  },
  family: 'editing',
  title: 'Develop with Camera Raw or a raw developer',
  what: 'Camera Raw in Photoshop and PhotoCraft, the whole look in one editable call: white balance, exposure, highlights, shadows, whites, blacks, texture, clarity, dehaze, vibrance, HSL per color, color grading, sharpening, noise reduction, grain, vignette. adjust_layer works on any photo, a JPEG too. The *_file ops set a raw file’s own sidecar. open_raw develops a raw into a new document in any editor with the best raw developer here⟦desktop| (Camera Raw, darktable, RawTherapee or the built-in one) and names it⟧.',
  when: 'Prefer it to a stack of separate adjustments for global tone and color: one call holds the look and stays editable. Settings left out keep their values.',
  opField: 'op',
  ops: [
    {
      name: 'adjust_layer',
      consistency: 'intent',
      summary:
        'Set settings on layer\u2019s Camera Raw filter, adding one (and making layer a Smart Object) if it has none.',
      fields: ['layer', 'temperature_shift', 'parametric_curve', ...DEVELOP_SHARED],
      example: {
        op: 'adjust_layer',
        temperature_shift: 15,
        highlights: -30,
        clarity: 15,
        vibrance: 20,
      },
    },
    {
      name: 'read_layer',
      consistency: 'n/a',
      summary: 'The settings of the Camera Raw filter on layer. Read-only.',
      fields: ['layer'],
      example: { op: 'read_layer' },
    },
    {
      name: 'read_file',
      consistency: 'n/a',
      scope: 'none',
      summary: 'The settings on the raw file at file_path. Read-only.',
      fields: ['file_path'],
      requires: ['file_path'],
      example: { op: 'read_file', file_path: 'C:/Raw/harbor.NEF' },
    },
    {
      name: 'adjust_file',
      consistency: 'intent',
      scope: 'none',
      summary:
        'Merge settings into the raw file at file_path, then open it unless open_after is false. A raw open_photo opened that is still open gets a newly developed raw layer in place of its old one (changes made in Camera Raw’s own dialog on that layer are not kept).',
      fields: [
        'file_path',
        'open_after',
        'bit_depth',
        'reopen',
        ...DEVELOP_FILE_ONLY,
        ...DEVELOP_SHARED,
      ],
      requires: ['file_path'],
      example: {
        op: 'adjust_file',
        file_path: 'C:/Raw/harbor.NEF',
        upright: 'auto',
        exposure: 0.3,
        highlights: -40,
      },
    },
    {
      name: 'open_raw',
      consistency: 'intent',
      scope: 'opens',
      summary:
        'Develop the raw file at file_path into a new document⟦desktop| in an editor. The developer: the one named, else Camera Raw in Photoshop, else the one whose own edits sit beside the photo, then darktable, RawTherapee and the built-in LibRaw. A developer that can’t take a setting given is passed over. The result names the developer and the others installed: tell the user which ran⟧.',
      fields: [
        'file_path',
        'developer',
        'white_balance',
        'exposure',
        'highlight_recovery',
        'lens_profile',
        'use_sidecar',
        'bit_depth',
      ],
      requires: ['file_path'],
      example: { op: 'open_raw', file_path: '⟦desktop|C:/Raw/⟧harbor.NEF', exposure: 0.5 },
    },
    {
      name: 'list_presets',
      consistency: 'n/a',
      scope: 'none',
      summary: 'The user\u2019s Camera Raw presets. Read-only.',
      fields: [],
      example: { op: 'list_presets' },
    },
  ],
  input: {
    type: 'object',
    properties: {
      op: { type: 'string', description: 'What to do. One per call.' },
      file_path: {
        ...FILE_PATH,
        description: 'The raw file (CR2, NEF, ARW, DNG and the like; not HEIC).',
      },
      layer: {
        ...LAYER,
        description:
          'The layer, by name. Default: the selected layer; when that is an adjustment layer, adjust_layer in Photoshop uses the photo layer below it.',
      },
      open_after: { type: 'boolean', description: 'Open the file afterwards. Default true.' },
      developer: {
        type: 'string',
        enum: ['auto', 'camera_raw', 'darktable', 'rawtherapee', 'libraw'],
        description:
          'open_raw: ⟦desktop|the raw developer. Default auto. camera_raw is Photoshop only; darktable and RawTherapee are the user’s own installs; libraw is built in.⟧',
      },
      highlight_recovery: {
        type: 'string',
        enum: ['clip', 'blend', 'rebuild'],
        description:
          '⟦desktop|open_raw, RawTherapee and LibRaw: blown highlights clipped, blended (default) or rebuilt.⟧',
      },
      use_sidecar: {
        type: 'boolean',
        description:
          'open_raw: ⟦desktop|apply the developer’s own edits beside the photo (darktable .xmp, RawTherapee .pp3), read, never written. Default true when there are some.⟧',
      },
      bit_depth: {
        type: 'integer',
        enum: [8, 16],
        description: 'Bits per channel to open at. Default the file\u2019s own setting.',
      },
      reopen: {
        type: 'boolean',
        description:
          'If the file is open already, close it first, losing its unsaved edits. Default false: refused.',
      },
      preset: {
        type: 'string',
        description:
          'A Camera Raw preset to start from, by its list_presets name; the other settings go over it.',
      },
      auto_tone: { type: 'boolean', description: 'Camera Raw\u2019s own Auto for the tone.' },
      white_balance: {
        type: 'string',
        enum: [
          'as_shot',
          'auto',
          'daylight',
          'cloudy',
          'shade',
          'tungsten',
          'fluorescent',
          'flash',
        ],
        description:
          'A white balance preset. Use temperature_kelvin for your own. open_raw with a developer other than Camera Raw: as_shot or auto.',
      },
      temperature_kelvin: {
        type: 'number',
        minimum: 2000,
        maximum: 50000,
        description: 'White balance in kelvin, 2000-50000: the light it was shot under.',
      },
      temperature_shift: slider('White balance shift, -100 (cooler) to 100 (warmer).'),
      tint: slider('-100 (green) to 100 (magenta).'),
      exposure: {
        type: 'number',
        minimum: -5,
        maximum: 5,
        description:
          'Stops, -5 to 5.⟦desktop| open_raw with RawTherapee or LibRaw: -2 to 3; darktable takes none.⟧',
      },
      contrast: slider('-100 to 100.'),
      highlights: slider('-100 to 100: negative recovers bright areas.'),
      shadows: slider('-100 to 100: positive lifts dark areas.'),
      whites: slider('-100 to 100.'),
      blacks: slider('-100 to 100.'),
      texture: slider('Fine detail, -100 to 100.'),
      clarity: slider('Midtone local contrast, -100 to 100.'),
      dehaze: slider('-100 to 100.'),
      vibrance: slider('-100 to 100.'),
      saturation: slider('-100 to 100.'),
      upright: {
        type: 'string',
        enum: ['off', 'auto', 'level', 'vertical', 'full', 'guided'],
        description:
          'Perspective correction: auto balances it, level straightens the horizon, vertical also fixes converging lines, full does both ways, guided uses guides drawn in Camera Raw.',
      },
      shadow_tint: slider('Tint of the shadows, -100 (green) to 100 (magenta). Raw file only.'),
      perspective: {
        type: 'object',
        description:
          'Manual perspective, a raw file only: {vertical, horizontal, aspect, offset_x, offset_y} each -100 to 100, rotate_degrees -10 to 10, scale 50-150 percent.',
        properties: {
          vertical: slider('Vertical perspective, -100 to 100.'),
          horizontal: slider('Horizontal perspective, -100 to 100.'),
          rotate_degrees: {
            type: 'number',
            minimum: -10,
            maximum: 10,
            description: 'Rotation in degrees, -10 to 10; more is discarded by Camera Raw.',
          },
          scale: {
            type: 'number',
            minimum: 50,
            maximum: 150,
            description: 'Scale in percent, 50-150.',
          },
          aspect: slider('Aspect, -100 to 100.'),
          offset_x: slider('Horizontal offset, -100 to 100.'),
          offset_y: slider('Vertical offset, -100 to 100.'),
        },
        additionalProperties: false,
      },
      crop: {
        type: 'object',
        description:
          'The crop box, a raw file only: left, top, right and bottom as 0-1 fractions of the frame, angle_degrees -45 to 45; enabled false switches the crop off. Changes the opened document\u2019s size.',
        properties: {
          left: { type: 'number', minimum: 0, maximum: 1, description: '0-1.' },
          top: { type: 'number', minimum: 0, maximum: 1, description: '0-1.' },
          right: { type: 'number', minimum: 0, maximum: 1, description: '0-1.' },
          bottom: { type: 'number', minimum: 0, maximum: 1, description: '0-1.' },
          angle_degrees: {
            type: 'number',
            minimum: -45,
            maximum: 45,
            description: 'Straighten angle, -45 to 45.',
          },
          enabled: {
            type: 'boolean',
            description: 'On whenever an edge is given; false switches the crop off.',
          },
        },
        additionalProperties: false,
      },
      lens: {
        type: 'object',
        description:
          'Lens fixes. A raw file: {distortion -100 to 100, defringe_purple and defringe_green 0-20}. A layer in Photoshop: {vignette_amount -100 to 100, vignette_midpoint 0-100, defringe_purple and defringe_green 0-20, defringe_purple_hue_low, defringe_purple_hue_high, defringe_green_hue_low, defringe_green_hue_high 0-100}. PhotoCraft has none.',
        properties: {
          distortion: slider('Manual distortion, -100 to 100. Raw file only.'),
          vignette_amount: slider('Lens vignette correction, -100 to 100. Layer only.'),
          vignette_midpoint: percent('Lens vignette midpoint, 0-100. Layer only.'),
          defringe_purple: {
            type: 'number',
            minimum: 0,
            maximum: 20,
            description: 'Purple fringe removed, 0-20.',
          },
          defringe_green: {
            type: 'number',
            minimum: 0,
            maximum: 20,
            description: 'Green fringe removed, 0-20.',
          },
          defringe_purple_hue_low: percent('Purple range start, 0-100. Layer only.'),
          defringe_purple_hue_high: percent('Purple range end, 0-100. Layer only.'),
          defringe_green_hue_low: percent('Green range start, 0-100. Layer only.'),
          defringe_green_hue_high: percent('Green range end, 0-100. Layer only.'),
        },
        additionalProperties: false,
      },
      black_and_white: {
        type: 'boolean',
        description: 'Convert to black and white. Raw file only.',
      },
      camera_profile: {
        type: 'string',
        minLength: 1,
        description:
          'The camera profile, by name: "Adobe Standard", "Camera Landscape". Creative Looks are not found by name. Raw file only.',
      },
      tone_curve: {
        type: 'object',
        description:
          'Tone curves of a raw file, each a list of [input, output] pairs 0-255 by input: rgb for all channels, red, green, blue.',
        properties: {
          rgb: CRS_CURVE,
          red: CRS_CURVE,
          green: CRS_CURVE,
          blue: CRS_CURVE,
        },
        additionalProperties: false,
      },
      parametric_curve: {
        type: 'object',
        description:
          'The parametric tone curve of a layer: {highlights, lights, darks, shadows}, each -100 to 100.',
        properties: {
          highlights: slider('-100 to 100.'),
          lights: slider('-100 to 100.'),
          darks: slider('-100 to 100.'),
          shadows: slider('-100 to 100.'),
        },
        additionalProperties: false,
      },
      lens_profile: {
        type: 'boolean',
        description:
          'Correct the lens’s distortion and vignetting by its profile.⟦desktop| open_raw: Camera Raw and RawTherapee.⟧',
      },
      sharpening: {
        type: 'object',
        description: '{amount 0-150, radius_px 0.5-3, detail 0-100, masking 0-100}.',
        properties: {
          amount: { type: 'number', minimum: 0, maximum: 150, description: '0-150.' },
          radius_px: { type: 'number', minimum: 0.5, maximum: 3, description: '0.5-3 px.' },
          detail: percent('0-100.'),
          masking: percent('Edges only as it rises, 0-100.'),
        },
        additionalProperties: false,
      },
      noise_reduction: {
        type: 'object',
        description: '{luminance, color}, each 0-100.',
        properties: {
          luminance: percent('Grain removed, 0-100.'),
          luminance_detail: percent('Luminance detail kept, 0-100. Layer only.'),
          luminance_contrast: percent('Luminance contrast kept, 0-100. A layer in Photoshop only.'),
          color: percent('Color speckle removed, 0-100.'),
          color_detail: percent('Color detail kept, 0-100. Layer only.'),
          color_smoothness: percent('Color smoothness, 0-100. A layer in Photoshop only.'),
        },
        additionalProperties: false,
      },
      color_grade: {
        type: 'object',
        description:
          'Split toning: {shadow_hue, highlight_hue} 0-360 degrees, {shadow_saturation, highlight_saturation} 0-100, balance -100 to 100.',
        properties: {
          shadow_hue: { type: 'number', minimum: 0, maximum: 360, description: '0-360 degrees.' },
          shadow_saturation: percent('0-100.'),
          highlight_hue: {
            type: 'number',
            minimum: 0,
            maximum: 360,
            description: '0-360 degrees.',
          },
          highlight_saturation: percent('0-100.'),
          balance: slider('-100 (shadows) to 100 (highlights).'),
          blending: percent('How far the two tones blend, 0-100. Layer only.'),
          global_hue: {
            type: 'number',
            minimum: 0,
            maximum: 360,
            description: 'A tint over everything, 0-360 degrees. Layer only.',
          },
          global_saturation: percent('Saturation of that tint, 0-100. Layer only.'),
          global_luminance: slider('Luminance of that tint, -100 to 100. Layer only.'),
        },
        additionalProperties: false,
      },
      hsl: {
        type: 'object',
        description: '{hue, saturation, luminance}, each per color.',
        properties: {
          hue: perColor('Hue shift'),
          saturation: perColor('Saturation'),
          luminance: perColor('Luminance'),
        },
        additionalProperties: false,
      },
      grain: {
        type: 'object',
        description: '{amount, size}, each 0-100.',
        properties: {
          amount: percent('0-100.'),
          size: percent('0-100.'),
          frequency: percent('How rough the grain is, 0-100. Layer only.'),
        },
        additionalProperties: false,
      },
      vignette: {
        type: 'object',
        description: '{amount -100 (dark) to 100 (light), midpoint 0-100 (layer only)}.',
        properties: {
          amount: slider('-100 (darker corners) to 100 (lighter).'),
          midpoint: percent('How far in it reaches, 0-100.'),
          feather: percent('How soft its edge is, 0-100. Layer only.'),
          roundness: slider('-100 (square) to 100 (round). Layer only.'),
        },
        additionalProperties: false,
      },
    },
  },
  scope: 'document',
  activity: 'mutate',
  replaces: ['ps_develop_raw', 'ps_apply_camera_raw'],
});

export const ADJUST_FAMILY_VERBS: VerbSpec[] = [
  addEffect,
  manageFilters,
  bake,
  fill,
  matchLayer,
  develop,
];
