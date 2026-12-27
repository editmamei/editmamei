/** Other names an AI gives a field, an op or a color, and what each one means. */

/** A field no verb has, and the fields it can mean: the first the op takes and the call lacks. */
export const FIELD_NAMES: Readonly<Record<string, readonly string[]>> = {
  amount_percent: ['amount'],
  angle: ['angle_degrees'],
  aspect_ratio: ['aspect'],
  area: ['region'],
  blend: ['blend_mode'],
  blur_radius: ['radius_px'],
  bounds: ['region'],
  box: ['region'],
  coordinates: ['at', 'to', 'point'],
  colour: ['color'],
  content: ['text'],
  cut_out: ['label'],
  degrees: ['angle_degrees'],
  distance: ['distance_px'],
  doc_id: ['document'],
  document_id: ['document'],
  feather: ['feather_px'],
  file: ['file_path'],
  filename: ['file_path'],
  fill_color: ['fill', 'color'],
  from_photo: ['from_document'],
  font_family: ['font'],
  font_name: ['font'],
  font_size: ['size_px'],
  fontsize: ['size_px'],
  hex: ['color'],
  image: ['document'],
  image_id: ['document'],
  intensity: ['amount', 'strength'],
  layer_id: ['layer'],
  layer_name: ['layer'],
  layer_names: ['layers'],
  length: ['length_px'],
  long_edge: ['long_edge_px'],
  max_dimension: ['long_edge_px'],
  max_size: ['long_edge_px', 'max_px'],
  message: ['text'],
  mode: ['blend_mode'],
  new_name: ['name'],
  object: ['label'],
  output_path: ['file_path'],
  path: ['file_path'],
  percent: ['scale_percent', 'opacity'],
  photo: ['document', 'file_path'],
  placement: ['at'],
  position: ['at', 'to'],
  radius: ['radius_px', 'size_px'],
  rect: ['region'],
  rectangle: ['region'],
  rotation: ['angle_degrees'],
  // 1.5 may be a factor, so nameFields reads it as percent only where it can't be one.
  scale: ['percent', 'scale_percent'],
  size: ['size_px', 'px'],
  source: ['file_path'],
  source_document: ['from_document'],
  source_photo: ['from_document'],
  strength: ['amount'],
  subject: ['label'],
  string: ['text'],
  stroke_color: ['stroke'],
  stroke_width: ['stroke_px'],
  url: ['file_path'],
  xy: ['at', 'to', 'point'],
};

const RADIUS = { amount: 'radius_px', intensity: 'radius_px', strength: 'radius_px' };

/** Names that mean a field in one op only, by "verb op". */
export const OWN_NAMES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'add_effect box_blur': RADIUS,
  'add_effect gaussian_blur': RADIUS,
  'add_effect high_pass': RADIUS,
  'add_effect maximum': RADIUS,
  'add_effect median': RADIUS,
  'add_effect minimum': RADIUS,
  'add_effect surface_blur': RADIUS,
  'new_canvas default': { background: 'fill', color: 'fill' },
  'shape ellipse': { color: 'fill' },
  'shape rectangle': { color: 'fill' },
};

/** Fields that hold a call's own settings one level too deep. */
export const WRAPPERS: readonly string[] = [
  'params',
  'parameters',
  'settings',
  'options',
  'args',
  'arguments',
];

/** Words for an op, by verb. */
export const OP_NAMES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  add_adjustment: {
    brightness: 'brightness_contrast',
    contrast: 'brightness_contrast',
    bw: 'black_and_white',
    monochrome: 'black_and_white',
    hue: 'hue_saturation',
    temperature: 'color_temperature',
    white_balance: 'color_temperature',
    lut: 'color_lookup',
    dehaze: 'clarity',
  },
  add_effect: {
    blur: 'gaussian_blur',
    denoise: 'noise_reduction',
    reduce_noise: 'noise_reduction',
    noise: 'add_noise',
    unsharp_mask: 'sharpen',
    film_grain: 'grain',
  },
  fill: { solid: 'color_layer', solid_color: 'color_layer', gradient: 'gradient_layer' },
  layer: { new: 'create', add: 'create', copy: 'duplicate', rename: 'set', move: 'reorder' },
  layer_mask: { add: 'create', fade: 'gradient' },
  layer_style: { create: 'add', edit: 'set', update: 'set' },
  modify_selection: { grow_by: 'expand', shrink: 'contract' },
  retouch: { content_aware_fill: 'fill', stamp: 'clone' },
  select: {
    deselect: 'none',
    clear: 'none',
    inverse: 'invert',
    rect: 'rectangle',
    lasso: 'polygon',
    color: 'color_range',
    luminosity: 'luminance_range',
    wand: 'magic_wand',
    person: 'subject',
  },
  text: { add: 'create', edit: 'set', update: 'set' },
  transform_layer: { resize: 'scale', translate: 'move', perspective: 'distort' },
};

/** Words given as an op of one verb that are another verb of their own. */
export const OTHER_VERBS: Readonly<Record<string, string>> = {
  detect_objects: 'find_objects',
  find: 'find_objects',
  find_objects: 'find_objects',
  histogram: 'get_histogram',
  selection_preview: 'selection_preview',
};

/** Verbs that share one way to be called, so an op of one is easily given to the other. */
export const SISTERS: Readonly<Record<string, string>> = {
  add_adjustment: 'add_effect',
  add_effect: 'add_adjustment',
};

/** Plain color names, as CSS has them. */
export const COLORS: Readonly<Record<string, string>> = {
  black: '#000000',
  white: '#ffffff',
  gray: '#808080',
  grey: '#808080',
  silver: '#c0c0c0',
  red: '#ff0000',
  maroon: '#800000',
  orange: '#ffa500',
  gold: '#ffd700',
  yellow: '#ffff00',
  olive: '#808000',
  green: '#008000',
  lime: '#00ff00',
  teal: '#008080',
  cyan: '#00ffff',
  navy: '#000080',
  blue: '#0000ff',
  purple: '#800080',
  magenta: '#ff00ff',
  pink: '#ffc0cb',
  brown: '#a52a2a',
  beige: '#f5f5dc',
  cream: '#fffdd0',
};
