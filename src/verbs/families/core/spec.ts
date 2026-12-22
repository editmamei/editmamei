/**
 * The everyday verbs, written and bound together here: status and tool_guide (family Help); open,
 * close, export, history, inspect and preview (Photos); select, add_adjustment, layer and
 * layer_mask (Editing). Each verb is written by hand in the new form (define.ts): what it does, when to use it, one line
 * per op, the fields each op takes and an example the contract test runs through every editor.
 */
import { defineVerb } from '../../define.js';
import { VerbError, type VerbSpec } from '../../types.js';
import {
  BLEND_MODE,
  BW_DEFAULTS,
  COLOR,
  COMBINE,
  FEATHER_PX,
  FILE_PATH,
  LAYER,
  OPACITY,
  POINT,
  POINTS,
  REGION,
} from '../fields.js';

/** One output channel of a channel mixer: how much of each old channel makes it, in percent. */
const MIX = {
  type: 'object',
  properties: {
    red: { type: 'number', minimum: -200, maximum: 200, description: 'Percent, -200 to 200.' },
    green: { type: 'number', minimum: -200, maximum: 200, description: 'Percent, -200 to 200.' },
    blue: { type: 'number', minimum: -200, maximum: 200, description: 'Percent, -200 to 200.' },
    constant: { type: 'number', minimum: -200, maximum: 200, description: 'Percent, -200 to 200.' },
  },
  additionalProperties: false,
} as const;

/** The color families selective color works on. */
export const COLOR_FAMILIES = [
  'reds',
  'yellows',
  'greens',
  'cyans',
  'blues',
  'magentas',
  'whites',
  'neutrals',
  'blacks',
] as const;

/** One family's ink shift in selective color, each -100 to 100. */
const INK = {
  type: 'object',
  properties: Object.fromEntries(
    ['cyan', 'magenta', 'yellow', 'black'].map((k) => [
      k,
      { type: 'number', minimum: -100, maximum: 100, description: 'Percent, -100 to 100.' },
    ])
  ),
  additionalProperties: false,
};

export const status = defineVerb({
  name: 'status',
  family: 'help',
  title: 'Status and catalog',
  what: 'Which editors are connected (each with its version, update notice and working notes), which documents are open in each, and the catalog: every family, its verbs, and which editors can run each op.',
  when: 'Call it first in a session, and whenever you need to know what is possible. Read-only.',
  ops: [
    { name: 'default', consistency: 'n/a', summary: 'Takes no fields.', fields: [], example: {} },
  ],
  input: { type: 'object', properties: {} },
  scope: 'none',
  readOnly: true,
  activity: 'read',
  replaces: ['ps_ping', 'ps_list_capabilities', 'gimp_ping', 'ps_overview', 'gimp_overview'],
});

export const toolGuide = defineVerb({
  name: 'tool_guide',
  family: 'help',
  title: 'How to call a tool',
  what: 'How to call a tool: every field with its full meaning, range and default, which editors run each op, an example call and a sample result. Or find the tool for a job, or for an old tool name.',
  when: 'Call it before the first use of a tool whose description points here, or when a call is refused for its fields. Read-only.',
  ops: [
    {
      name: 'default',
      consistency: 'n/a',
      summary: 'tool (and op) for one tool’s guide; query to search.',
      fields: ['tool', 'op', 'query'],
      example: { tool: 'add_effect' },
    },
  ],
  input: {
    type: 'object',
    properties: {
      tool: { type: 'string', description: 'The tool to explain, by name.' },
      op: {
        type: 'string',
        description: 'One op (or type or mode) of that tool. Default: all of them.',
      },
      query: {
        type: 'string',
        description:
          'Words for a job ("soften the background"), or an old tool name: lists the tools and ops that fit.',
      },
    },
  },
  scope: 'none',
  readOnly: true,
  activity: 'meta',
  replaces: [],
});

export const openPhoto = defineVerb({
  name: 'open_photo',
  family: 'photos',
  title: 'Open a photo',
  destructive: false,
  what: '⟦desktop|Open an image file from this computer in an editor and get its document id (like "ps:1234")⟧⟦hosted|Open a photo and get its document id (like "cloud:3")⟧, which every other verb takes.',
  when: 'Use it before editing a photo the user names by path. Pass editor to choose one; otherwise your default editor, then the best one connected. In Photoshop, a file that is already open returns its existing document.',
  ops: [
    {
      name: 'default',
      consistency: 'n/a',
      summary:
        'file_path is required. In Photoshop a camera raw file opens as a 16-bit raw smart object, developed from its .xmp sidecar, or with a starting pass saved in a new sidecar when it has none (Camera Raw Auto, the lens profile, capture sharpening, noise reduction for the ISO) (raw_setup false, or suppress_dialogs false for Camera Raw’s dialog, opts out). bit_depth sets bits per channel (GIMP converts on open); suppress_dialogs keeps Photoshop\u2019s dialogs from stopping the open.',
      fields: ['file_path', 'bit_depth', 'suppress_dialogs', 'raw_setup'],
      requires: ['file_path'],
      example: { file_path: '⟦desktop|C:/Photos/harbor.jpg⟧⟦hosted|harbor.jpg⟧' },
    },
  ],
  input: {
    type: 'object',
    properties: {
      file_path: {
        ...FILE_PATH,
        description:
          '⟦desktop|The image file, as an absolute path on this computer.⟧⟦hosted|The photo: "upload:<id>" as request_upload or my_photos gives it, an upload’s name, or an https:// image link.⟧',
      },
      bit_depth: {
        type: 'integer',
        enum: [8, 16, 32],
        description:
          'Bits per channel to open at. Default: the file\u2019s own, and 16 for a raw file in Photoshop. 32 is GIMP only; Photoshop opens raw files at 8 or 16.',
      },
      raw_setup: {
        type: 'boolean',
        description:
          'Photoshop, camera raw files. Default true: a raw smart object with its sidecar\u2019s settings, or a starting pass (Auto tone, lens profile, sharpening, noise reduction) saved in a new sidecar. false opens it the old way (Camera Raw\u2019s last settings, a plain layer) and writes nothing: only when the user asks for that.',
      },
      suppress_dialogs: {
        type: 'boolean',
        description:
          'Photoshop only: suppress its dialogs while opening (raw and HEIC files use the last Camera Raw settings). Default true.',
      },
    },
  },
  scope: 'opens',
  activity: 'mutate',
  replaces: ['ps_open_document', 'gimp_open_document'],
});

export const closePhoto = defineVerb({
  name: 'close_photo',
  family: 'photos',
  title: 'Close a photo',
  what: 'Close a document. Unsaved changes are discarded.',
  when: 'Use export_photo first to keep the result.',
  ops: [
    {
      name: 'default',
      consistency: 'n/a',
      summary:
        'save (Photoshop only) saves over the file the document came from first; it is refused when this session did not write that file, so an original is never replaced by accident.',
      fields: ['save', 'overwrite'],
      example: { save: false },
    },
  ],
  input: {
    type: 'object',
    properties: {
      save: {
        type: 'boolean',
        description: 'Save over its own file before closing. Default false.',
      },
      overwrite: {
        type: 'boolean',
        description:
          'With save (Photoshop): allow saving over the document\u2019s own file though this session did not write it. Only when the user asked to save over the original. Default false.',
      },
    },
  },
  scope: 'document',
  destructive: true,
  activity: 'mutate',
  replaces: ['ps_close_document', 'gimp_close_document'],
});

export const inspect = defineVerb({
  name: 'inspect',
  family: 'photos',
  title: 'Inspect',
  what: 'Read the state of a document, or the list of open documents, without changing anything.',
  when: 'Use it to find document ids, layer names and the selection before acting on them.',
  opField: 'what',
  defaultOp: 'document',
  ops: [
    {
      name: 'documents',
      consistency: 'n/a',
      scope: 'none',
      summary:
        'Every open document in every connected editor, with its id. Works with nothing open.',
      fields: [],
      example: { what: 'documents' },
    },
    {
      name: 'document',
      consistency: 'n/a',
      summary: 'One document: size, color mode, bit depth and its file.',
      fields: [],
      example: { what: 'document' },
    },
    {
      name: 'layers',
      consistency: 'n/a',
      summary:
        'The layer stack, top to bottom, with each layer\u2019s visibility, opacity and blend mode.',
      fields: [],
      example: { what: 'layers' },
    },
    {
      name: 'layer',
      consistency: 'n/a',
      summary:
        'One layer whole: kind, visibility, bounds (left, top, width, height in document pixels), opacity, blend mode, and its adjustment or effects with their settings, in the fields edit takes. Reads only.',
      fields: ['layer'],
      example: { what: 'layer', layer: 'Curves 1' },
    },
    {
      name: 'history',
      consistency: 'n/a',
      summary: 'The edit history (Photoshop, PhotoCraft), or the saved checkpoints (GIMP).',
      fields: [],
      example: { what: 'history' },
    },
    {
      name: 'selection',
      consistency: 'n/a',
      summary: 'Whether something is selected, and where.',
      fields: [],
      example: { what: 'selection' },
    },
    {
      name: 'metadata',
      consistency: 'n/a',
      summary:
        'What the file carries: camera and lens (EXIF), IPTC, GPS and Camera Raw settings (Photoshop; PhotoCraft reads camera and IPTC); sections picks which parts.',
      fields: ['sections'],
      example: { what: 'metadata' },
    },
    {
      name: 'smart_object',
      consistency: 'n/a',
      summary:
        'Whether the selected layer is a Smart Object, embedded or linked, and its Smart Filters (Photoshop, PhotoCraft).',
      fields: [],
      example: { what: 'smart_object' },
    },
    {
      name: 'fonts',
      consistency: 'n/a',
      scope: 'none',
      summary: 'Installed fonts; filter narrows them by part of a name.',
      fields: ['filter'],
      example: { what: 'fonts', filter: 'montserrat' },
    },
  ],
  input: {
    type: 'object',
    properties: {
      what: { type: 'string', description: 'What to read. One per call.' },
      filter: { type: 'string', description: 'Part of a font name, ignoring case.' },
      sections: {
        type: 'array',
        items: { type: 'string', enum: ['document', 'iptc', 'camera', 'gps', 'acr', 'context'] },
        description:
          'Photoshop: only these parts of the metadata. Default all. ["context"] is the cheap orientation read that skips the file and its IPTC.',
      },
      layer: LAYER,
    },
  },
  scope: 'document',
  readOnly: true,
  activity: 'read',
  replaces: ['ps_inspect', 'ps_document', 'gimp_inspect'],
});

const num = (description: string, extra: Record<string, unknown> = {}) => ({
  type: 'number',
  description,
  ...extra,
});

/** One preview overlay; the fields each type uses are named in its descriptions. */
const ANNOTATION = {
  type: 'object',
  properties: {
    type: {
      type: 'string',
      enum: ['rectangle', 'guide', 'point', 'selection', 'grid', 'composition'],
      description: 'What to draw.',
    },
    left: num('rectangle: left edge.'),
    top: num('rectangle: top edge.'),
    right: num('rectangle: right edge.'),
    bottom: num('rectangle: bottom edge.'),
    layer: { type: 'string', description: 'rectangle: a layer to outline, by name.' },
    orientation: {
      type: 'string',
      enum: ['horizontal', 'vertical'],
      description: 'guide: the line direction.',
    },
    pixel: num('guide: its position in pixels; wins over canvas_pct.'),
    canvas_pct: num('guide: its position as a 0-1 fraction of the canvas.', {
      minimum: 0,
      maximum: 1,
    }),
    x: num('point: x.'),
    y: num('point: y.'),
    marker: {
      type: 'string',
      enum: ['cross', 'dot', 'crosshair'],
      description: 'point: the marker. Default cross.',
    },
    style: {
      type: 'string',
      enum: [
        'every',
        'thirds',
        'quarters',
        'phi',
        'diagonals',
        'triangles',
        'fibonacci_grid',
        'golden_spiral',
      ],
      description:
        'grid: every, thirds, quarters or phi. composition: diagonals, triangles, fibonacci_grid or golden_spiral.',
    },
    spacing_px: num('grid style every: line spacing in pixels, 10-4000. Default 50.', {
      minimum: 10,
      maximum: 4000,
    }),
    orientation_corner: {
      type: 'string',
      enum: ['tl', 'tr', 'bl', 'br'],
      description: 'composition fibonacci_grid or golden_spiral: the corner it starts from.',
    },
    color: {
      type: 'string',
      description:
        'A name (red, blue, green, yellow, magenta, cyan, orange, white, black) or "#rrggbb". Default red.',
    },
    label: { type: 'string', description: 'Text drawn beside it.' },
    stroke_width: num('Line width in pixels, 1-100. Default 4.', { minimum: 1, maximum: 100 }),
  },
  required: ['type'],
} as const;

export const preview = defineVerb({
  name: 'preview',
  family: 'photos',
  title: 'Preview',
  what: 'See the document as it looks now: a JPEG of the whole image, or of one region of it.',
  when: 'Use it after each edit to check the result by eye. Read-only.',
  ops: [
    {
      name: 'default',
      consistency: 'n/a',
      summary:
        'max_px caps the long edge (default 1024); region renders one part, for a close look; quality sets the JPEG quality; annotations draw guides over it (Photoshop).',
      fields: ['max_px', 'region', 'quality', 'annotations'],
      example: { max_px: 1024, region: { x: 800, y: 400, width: 600, height: 600 } },
    },
  ],
  input: {
    type: 'object',
    properties: {
      max_px: {
        type: 'integer',
        minimum: 256,
        maximum: 2048,
        description: 'The long edge of the preview, in pixels, 256-2048. Default 1024.',
      },
      region: { ...REGION, description: 'Render only this rectangle, in document pixels.' },
      quality: {
        type: 'integer',
        minimum: 1,
        maximum: 100,
        description:
          'JPEG quality, 1-100. Default 50: clean enough to check an edit. Raise it only when the preview is the deliverable. Photoshop only.',
      },
      annotations: {
        type: 'array',
        description:
          'Overlays drawn on the preview to check placement by eye: rectangles (explicit bounds, or a layer by name), guides, points, the selection, grids and composition guides. Coordinates are document pixels, also with a region. Photoshop only.',
        items: ANNOTATION,
      },
    },
  },
  scope: 'document',
  readOnly: true,
  activity: 'read',
  replaces: ['ps_get_preview', 'gimp_get_preview'],
});

const SHAPE = ['combine', 'feather_px', 'invert'] as const;

export const select = defineVerb({
  name: 'select',
  guide: {},
  family: 'editing',
  title: 'Select',
  what: 'Make a selection. Every later adjustment, mask and effect is confined to it, in every editor, until it changes.',
  when: 'Select first, then add_adjustment or layer_mask op=create. Photoshop\u2019s own AI does subject, sky, object and named_object. For a thing (trees, a building, a car), mode=object with a region boxing it beats a color_range, which leaks into reflections and matching colors. Water, ground or haze is a zone: a feathered rectangle or polygon fits it better.',
  opField: 'mode',
  ops: [
    {
      name: 'all',
      consistency: 'exact',
      summary: 'Everything.',
      fields: [],
      example: { mode: 'all' },
    },
    {
      name: 'none',
      consistency: 'exact',
      summary: 'Nothing: later edits apply to the whole layer.',
      fields: [],
      example: { mode: 'none' },
    },
    {
      name: 'invert',
      consistency: 'exact',
      summary: 'Everything that is not selected now.',
      fields: [],
      example: { mode: 'invert' },
    },
    {
      name: 'rectangle',
      consistency: 'exact',
      summary: 'region.',
      fields: ['region', ...SHAPE],
      requires: ['region'],
      example: {
        mode: 'rectangle',
        region: { x: 0, y: 0, width: 1200, height: 500 },
        feather_px: 40,
      },
    },
    {
      name: 'ellipse',
      consistency: 'exact',
      summary: 'The ellipse inside region.',
      fields: ['region', 'anti_alias', ...SHAPE],
      requires: ['region'],
      example: { mode: 'ellipse', region: { x: 300, y: 200, width: 800, height: 600 } },
    },
    {
      name: 'polygon',
      consistency: 'exact',
      summary: 'points, three or more corners; the shape closes itself.',
      fields: ['points', 'anti_alias', ...SHAPE],
      requires: ['points'],
      example: {
        mode: 'polygon',
        points: [
          [100, 100],
          [900, 120],
          [500, 700],
        ],
      },
    },
    {
      name: 'color_range',
      consistency: 'calibrated',
      summary: 'Every pixel near color; fuzziness widens it.',
      fields: ['color', 'fuzziness', ...SHAPE],
      requires: ['color'],
      example: { mode: 'color_range', color: '#3a7bd5', fuzziness: 40 },
    },
    {
      name: 'luminance_range',
      consistency: 'intent',
      summary:
        'range: the shadows, midtones or highlights (Photoshop); lower_limit and upper_limit move the brightness cut-offs.',
      fields: ['range', 'lower_limit', 'upper_limit', ...SHAPE],
      requires: ['range'],
      example: { mode: 'luminance_range', range: 'highlights' },
    },
    {
      name: 'magic_wand',
      consistency: 'calibrated',
      summary:
        'The area of similar color around point; tolerance widens it, contiguous false takes it from the whole image; sample_all_layers reads the visible composite.',
      fields: ['point', 'tolerance', 'contiguous', 'sample_all_layers', 'anti_alias', ...SHAPE],
      requires: ['point'],
      example: { mode: 'magic_wand', point: [640, 120], tolerance: 32 },
    },
    {
      name: 'subject',
      consistency: 'intent',
      summary: 'The main subject, found by the editor\u2019s own AI.',
      fields: ['sample_all_layers', ...SHAPE],
      example: { mode: 'subject' },
    },
    {
      name: 'sky',
      consistency: 'intent',
      summary: 'The sky, found by the editor\u2019s own AI.',
      fields: ['sample_all_layers', ...SHAPE],
      example: { mode: 'sky', feather_px: 4 },
    },
    {
      name: 'object',
      consistency: 'intent',
      summary:
        'The object inside region, cut out by Photoshop\u2019s Object Selection. The box may be loose: look at a preview and draw it around the thing.',
      fields: ['region', ...SHAPE],
      requires: ['region'],
      example: { mode: 'object', region: { x: 420, y: 300, width: 500, height: 900 } },
    },
    {
      name: 'named_object',
      consistency: 'intent',
      summary:
        'One thing by label, with no box to draw: the object finder locates it, then Photoshop’s Object Selection cuts it. which picks one of several.',
      fields: ['label', 'which', ...SHAPE],
      requires: ['label'],
      example: { mode: 'named_object', label: 'dog', which: 'largest' },
    },
    {
      name: 'layer_pixels',
      consistency: 'exact',
      summary:
        'The shape of layer: every pixel that isn\u2019t transparent, for text or a cut-out.',
      fields: ['layer', ...SHAPE],
      requires: ['layer'],
      example: { mode: 'layer_pixels', layer: 'Logo' },
    },
    {
      name: 'skin_tones',
      consistency: 'intent',
      summary: 'Skin-colored pixels (Photoshop); faces refines it with face detection.',
      fields: ['fuzziness', 'faces', ...SHAPE],
      example: { mode: 'skin_tones', fuzziness: 30 },
    },
    {
      name: 'focus_area',
      consistency: 'intent',
      summary:
        'What the lens rendered sharp (Photoshop). Raise in_focus_px in small steps: too high selects the whole frame.',
      fields: ['in_focus_px', 'soft_edge', ...SHAPE],
      example: { mode: 'focus_area' },
    },
    {
      name: 'out_of_gamut',
      consistency: 'exact',
      summary: 'Colors a CMYK press can\u2019t print (Photoshop).',
      fields: [...SHAPE],
      example: { mode: 'out_of_gamut' },
    },
  ],
  input: {
    type: 'object',
    properties: {
      mode: { type: 'string', description: 'What to select. One per call.' },
      region: REGION,
      points: POINTS,
      point: POINT,
      color: COLOR,
      fuzziness: {
        type: 'number',
        minimum: 0,
        maximum: 200,
        description: 'How far from the color still counts, 0-200. Default 40.',
      },
      contiguous: {
        type: 'boolean',
        description: 'Only pixels connected to point. Default true.',
      },
      layer: { ...LAYER, description: 'The layer whose shape to select, by name.' },
      faces: { type: 'boolean', description: 'Refine with face detection. Default false.' },
      in_focus_px: {
        type: 'number',
        minimum: 0.1,
        maximum: 15,
        description: 'How much blur still counts as sharp, in pixels, 0.1-15. Default 4.07.',
      },
      soft_edge: {
        type: 'boolean',
        description: 'Let the selection fade where the focus does. Default false.',
      },
      range: {
        type: 'string',
        enum: ['shadows', 'midtones', 'highlights'],
        description: 'Which tones.',
      },
      tolerance: {
        type: 'number',
        minimum: 0,
        maximum: 255,
        description: 'How different a neighbor may be and still join, 0-255. Default 32.',
      },
      label: {
        type: 'string',
        description:
          'A common object name the finder knows: person, dog, cat, car, bicycle, bird, horse, bottle, cup, chair, couch, potted plant and the like.',
      },
      which: {
        type: 'string',
        description:
          'Which one when several match: best (the surest, default), leftmost, rightmost, topmost, bottommost, largest, smallest, or a left-to-right index ("0" is leftmost).',
      },
      anti_alias: {
        type: 'boolean',
        description: 'Soften the edge. Default true. Photoshop only; GIMP always does.',
      },
      sample_all_layers: {
        type: 'boolean',
        description:
          'Read the image from every visible layer, not just the selected one. Default false for magic_wand in Photoshop (GIMP’s default reads the composite); true for subject and sky.',
      },
      invert: {
        type: 'boolean',
        description:
          'Invert the new shape before it combines with the selection, so subject plus invert is everything else. Photoshop and PhotoCraft take it only with combine replace. Default false.',
      },
      lower_limit: {
        type: 'integer',
        minimum: 0,
        maximum: 255,
        description:
          'highlights or midtones: the lower brightness bound, 0-255. Default 190 for highlights, 105 for midtones.',
      },
      upper_limit: {
        type: 'integer',
        minimum: 0,
        maximum: 255,
        description:
          'shadows or midtones: the upper brightness bound, 0-255. Default 65 for shadows, 150 for midtones.',
      },
      combine: COMBINE,
      feather_px: FEATHER_PX,
    },
  },
  scope: 'document',
  activity: 'mutate',
  replaces: [
    'ps_select',
    'ps_select_subject',
    'ps_select_sky',
    'gimp_select',
    'ps_select_object',
    'ps_select_subject_instance',
    'ps_select_by_reference',
    'ps_select_face_feature',
  ],
});

export const ADJUSTMENT_TYPES = [
  'curves',
  'levels',
  'exposure',
  'brightness_contrast',
  'hue_saturation',
  'color_balance',
  'vibrance',
  'saturation',
  'color_temperature',
  'black_and_white',
  'photo_filter',
  'invert',
  'clarity',
  'posterize',
  'threshold',
  'gradient_map',
  'channel_mixer',
  'selective_color',
  'color_lookup',
] as const;

/** The curve each preset stands for, as Photoshop's old add-a-curve default drew them. */
export const CURVE_PRESETS: Record<string, [number, number][]> = {
  linear: [
    [0, 0],
    [255, 255],
  ],
  s_curve_light: [
    [0, 0],
    [64, 55],
    [192, 200],
    [255, 255],
  ],
  s_curve_medium: [
    [0, 0],
    [64, 48],
    [192, 208],
    [255, 255],
  ],
  s_curve_strong: [
    [0, 0],
    [64, 40],
    [192, 216],
    [255, 255],
  ],
};

/**
 * Photoshop's Photo Filter presets, as the colors its dialog sends (the layer stores a color, not
 * the name). Warming (85) is checked against Photoshop; the rest are the old tool's values.
 */
export const FILTER_PRESETS: Record<string, string> = {
  warming_85: '#ec8a00',
  warming_lba: '#fa9600',
  warming_81: '#ebb113',
  cooling_80: '#006dff',
  cooling_lbb: '#005dff',
  cooling_82: '#00b5ff',
  red: '#ea1a1a',
  orange: '#f98b2c',
  yellow: '#f9e32c',
  green: '#19c919',
  cyan: '#1dd5e5',
  blue: '#1d35ea',
  violet: '#9b1dea',
  magenta: '#e31de3',
  sepia: '#ac7a33',
  deep_red: '#eb0000',
  deep_blue: '#0022cd',
  deep_emerald: '#008a00',
  deep_yellow: '#ffd500',
  underwater: '#00c2b1',
};

/** Ready gradient maps, shadows first. */
export const GRADIENT_PRESETS: Record<string, { color: string; at: number }[]> = {
  black_to_white: [
    { color: '#000000', at: 0 },
    { color: '#ffffff', at: 100 },
  ],
  sepia: [
    { color: '#331900', at: 0 },
    { color: '#996633', at: 50 },
    { color: '#f0dcb4', at: 100 },
  ],
};

/** What a preset fills in, by type: the field it stands for and its value for each name. */
const PRESETS: Record<string, { field: string; values: Record<string, unknown> }> = {
  curves: { field: 'points', values: CURVE_PRESETS },
  photo_filter: { field: 'color', values: FILTER_PRESETS },
  gradient_map: { field: 'stops', values: GRADIENT_PRESETS },
};

/** What a new adjustment's placement and mask say; none of it applies to a re-tune. */
const PLACING = ['mask_from_selection', 'invert_mask', 'clip_to_below', 'group'];

/** A new adjustment needs at least one of these; a re-tune keeps what it leaves out. */
const ONE_OF: Record<string, string[]> = {
  curves: ['points', 'preset'],
  exposure: ['exposure', 'offset', 'gamma'],
  vibrance: ['vibrance', 'saturation'],
  clarity: ['clarity', 'dehaze'],
  gradient_map: ['stops', 'preset'],
};

/** A preset becomes the field it stands for, for every editor; a new one needs something to set. */
function prepareAdjustment(op: string, a: Record<string, unknown>): Record<string, unknown> {
  const placing = PLACING.filter((k) => a[k] !== undefined);
  if (a.edit !== undefined && placing.length) {
    throw new VerbError(
      `edit re-tunes a layer that is already placed: leave out ${placing.join(', ')}.`,
      'bad_input',
      { fields: placing }
    );
  }
  if (a.invert_mask === true && a.mask_from_selection === false) {
    throw new VerbError(
      'invert_mask works on the selection mask: leave out mask_from_selection false.',
      'bad_input'
    );
  }
  const want = ONE_OF[op];
  if (want && a.edit === undefined && !want.some((k) => a[k] !== undefined)) {
    throw new VerbError(`add_adjustment ${op} needs ${want.join(' or ')}.`, 'bad_input');
  }
  const table = PRESETS[op];
  if (!table || a.preset === undefined) return a;
  if (a[table.field] !== undefined) {
    throw new VerbError(`Give ${table.field} or a preset, not both.`, 'bad_input');
  }
  const { preset, ...rest } = a;
  const value = table.values[String(preset)];
  if (value === undefined) {
    throw new VerbError(
      `No ${op} preset is named ${String(preset)}. Its presets: ${Object.keys(table.values).join(', ')}.`,
      'bad_input'
    );
  }
  return { ...rest, [table.field]: structuredClone(value) };
}

export const addAdjustment = defineVerb({
  name: 'add_adjustment',
  guide: {},
  family: 'editing',
  title: 'Add an adjustment',
  what: 'Add one editable tonal or color adjustment, confined to the selection if there is one, or re-tune one added earlier (edit). Photoshop: an adjustment layer above layer; GIMP: a live filter on layer; both stay editable in their own files.',
  when: 'One type per call. Use select first to confine a new one. White balance, haze or a color cast over the whole photo: develop op=adjust_layer sets Camera Raw’s sliders in one editable call (Photoshop), instead of a stack of these.',
  opField: 'type',
  common: ['layer', 'name', 'edit', 'mask_from_selection', 'invert_mask', 'clip_to_below', 'group'],
  editField: 'edit',
  ops: [
    {
      name: 'curves',
      consistency: 'exact',
      summary:
        'points, [input, output] pairs 0-255 with both ends, or a preset; channel picks one color.',
      fields: ['points', 'preset', 'channel'],
      example: {
        type: 'curves',
        points: [
          [0, 0],
          [64, 80],
          [192, 205],
          [255, 255],
        ],
      },
    },
    {
      name: 'levels',
      consistency: 'exact',
      summary:
        'in_low and in_high: input black and white points; gamma: midtones; out_low and out_high: output range; channel picks one color.',
      fields: ['channel', 'in_low', 'in_high', 'gamma', 'out_low', 'out_high'],
      example: { type: 'levels', in_low: 12, in_high: 240, gamma: 1.1 },
    },
    {
      name: 'exposure',
      consistency: 'calibrated',
      summary: 'exposure in stops; offset moves the shadows; gamma bends the midtones (Photoshop).',
      fields: ['exposure', 'offset', 'gamma'],
      example: { type: 'exposure', exposure: 0.5 },
    },
    {
      name: 'brightness_contrast',
      consistency: 'calibrated',
      summary: 'brightness and contrast (GIMP: a curves filter drawn from them).',
      fields: ['brightness', 'contrast'],
      example: { type: 'brightness_contrast', brightness: 10, contrast: 15 },
    },
    {
      name: 'hue_saturation',
      consistency: 'calibrated',
      summary: 'hue, saturation and lightness, for all colors at once.',
      fields: ['hue', 'saturation', 'lightness'],
      example: { type: 'hue_saturation', saturation: -20 },
    },
    {
      name: 'color_balance',
      consistency: 'calibrated',
      summary:
        'range picks the tones; cyan_red, magenta_green and yellow_blue shift them (GIMP: curves filters).',
      fields: ['range', 'cyan_red', 'magenta_green', 'yellow_blue', 'preserve_luminosity'],
      example: { type: 'color_balance', range: 'highlights', cyan_red: 8, yellow_blue: -10 },
    },
    {
      name: 'vibrance',
      consistency: 'calibrated',
      summary: 'vibrance lifts muted colors most; saturation moves all colors alike.',
      fields: ['vibrance', 'saturation'],
      example: { type: 'vibrance', vibrance: 25 },
    },
    {
      name: 'saturation',
      consistency: 'calibrated',
      summary: 'scale multiplies saturation: 1 leaves it, 0.5 halves it, 0 is gray.',
      fields: ['scale'],
      requires: ['scale'],
      example: { type: 'saturation', scale: 0.8 },
    },
    {
      name: 'color_temperature',
      consistency: 'intent',
      summary:
        'to_kelvin above from_kelvin warms the photo; below it cools. from_kelvin is the light it looks shot under (default 6500).',
      fields: ['from_kelvin', 'to_kelvin'],
      requires: ['to_kelvin'],
      example: { type: 'color_temperature', from_kelvin: 6500, to_kelvin: 7500 },
    },
    {
      name: 'black_and_white',
      consistency: 'intent',
      summary: 'Gray; weights per color family; tint tones it.',
      fields: ['weights', 'tint'],
      example: { type: 'black_and_white' },
    },
    {
      name: 'photo_filter',
      consistency: 'intent',
      summary: 'A tint of color, density strong; preserve_luminosity keeps brightness.',
      fields: ['color', 'preset', 'density', 'preserve_luminosity'],
      example: { type: 'photo_filter', preset: 'warming_85', density: 20 },
    },
    {
      name: 'invert',
      consistency: 'exact',
      summary: 'A negative.',
      fields: [],
      example: { type: 'invert' },
    },
    {
      name: 'clarity',
      consistency: 'intent',
      summary:
        'clarity: midtone contrast; dehaze (Photoshop, PhotoCraft) cuts haze, or adds it below 0. PhotoCraft has no Clarity layer: it adds a Camera Raw Smart Filter to layer.',
      fields: ['clarity', 'dehaze'],
      example: { type: 'clarity', clarity: 25 },
    },
    {
      name: 'posterize',
      consistency: 'exact',
      summary: 'levels_count tones per channel.',
      fields: ['levels_count'],
      requires: ['levels_count'],
      example: { type: 'posterize', levels_count: 6 },
    },
    {
      name: 'threshold',
      consistency: 'exact',
      summary: 'Pure black and white, split at level.',
      fields: ['level'],
      requires: ['level'],
      example: { type: 'threshold', level: 128 },
    },
    {
      name: 'gradient_map',
      consistency: 'intent',
      summary: 'Map tones to the colors in stops, shadows first.',
      fields: ['stops', 'preset', 'reverse', 'dither'],
      example: {
        type: 'gradient_map',
        stops: [
          { color: '#1d2a44', at: 0 },
          { color: '#f2c38b', at: 100 },
        ],
      },
    },
    {
      name: 'channel_mixer',
      consistency: 'exact',
      summary:
        'Remix the channels: red, green and blue each set a channel (Photoshop only); monochrome with gray, a custom gray.',
      fields: ['monochrome', 'red', 'green', 'blue', 'gray', 'preserve_luminosity'],
      example: { type: 'channel_mixer', monochrome: true, gray: { red: 30, green: 60, blue: 10 } },
    },
    {
      name: 'selective_color',
      consistency: 'exact',
      summary:
        'Shift the ink per color family (Photoshop): colors maps a family to cyan, magenta, yellow, black.',
      fields: ['colors', 'method'],
      requires: ['colors'],
      example: { type: 'selective_color', colors: { reds: { cyan: -10, yellow: 5 } } },
    },
    {
      name: 'color_lookup',
      consistency: 'exact',
      summary: 'A .cube or .3dl LUT, by name or path.',
      fields: ['lut'],
      requires: ['lut'],
      example: { type: 'color_lookup', lut: 'Moonlight.3DL' },
    },
  ],
  input: {
    type: 'object',
    properties: {
      type: { type: 'string', description: 'The adjustment. One per call.' },
      layer: {
        ...LAYER,
        description:
          'The layer it applies to (GIMP) or goes above (Photoshop), by name. Default: the selected layer.',
      },
      name: {
        type: 'string',
        description: 'A name for the new adjustment; with edit, renames it (Photoshop).',
      },
      mask_from_selection: {
        type: 'boolean',
        description:
          'Confine a new adjustment to the selection (default true). false drops the selection first and adjusts the whole layer.',
      },
      invert_mask: {
        type: 'boolean',
        description:
          'Invert the selection mask, so a selected sky leaves the sky alone and adjusts the rest. Needs a selection. Photoshop only. Default false.',
      },
      clip_to_below: {
        type: 'boolean',
        description:
          'Clip the new adjustment to the layer directly below it, so it affects only that layer (Photoshop). Default false.',
      },
      group: {
        type: 'string',
        description:
          'Put the new layer inside this group, by name, at its top (Photoshop). Default: where the selected layer is.',
      },
      edit: {
        type: 'string',
        minLength: 1,
        description:
          'Re-tune an adjustment added earlier instead of adding one: in Photoshop its layer name, in GIMP its filter_id from manage_filters list. type must be its own type. Fields left out keep their values; range (color_balance) and channel (curves, levels) pick the part that changes. A GIMP curves or levels filter holds one channel. Leave out layer; its mask stays as it is.',
      },
      channel: {
        type: 'string',
        enum: ['value', 'red', 'green', 'blue'],
        description: 'All channels together (value, the default) or one color.',
      },
      preset: {
        type: 'string',
        enum: [
          ...new Set([
            ...Object.keys(CURVE_PRESETS),
            ...Object.keys(FILTER_PRESETS),
            ...Object.keys(GRADIENT_PRESETS),
          ]),
        ],
        description:
          "A ready setting in place of the field it fills. curves (points): linear, s_curve_light, s_curve_medium, s_curve_strong; an S-curve adds contrast. gradient_map (stops): black_to_white, sepia. photo_filter (color): Photoshop's filters, the other names (warming_85 is its default warm).",
      },
      points: {
        type: 'array',
        description: '[input, output] pairs, 0-255, input rising, both ends included.',
        items: {
          type: 'array',
          items: { type: 'number', minimum: 0, maximum: 255 },
          minItems: 2,
          maxItems: 2,
        },
        minItems: 2,
      },
      in_low: {
        type: 'number',
        minimum: 0,
        maximum: 254,
        description: 'Input black point, 0-254.',
      },
      in_high: {
        type: 'number',
        minimum: 1,
        maximum: 255,
        description: 'Input white point, 1-255.',
      },
      gamma: {
        type: 'number',
        minimum: 0.1,
        maximum: 9.99,
        description:
          'Midtone gamma, 0.1-9.99. levels: above 1 brightens. exposure (Photoshop): above 1 darkens the midtones, its gamma correction.',
      },
      out_low: { type: 'number', minimum: 0, maximum: 255, description: 'Output black, 0-255.' },
      out_high: { type: 'number', minimum: 0, maximum: 255, description: 'Output white, 0-255.' },
      exposure: { type: 'number', minimum: -10, maximum: 10, description: 'Stops, -10 to 10.' },
      offset: {
        type: 'number',
        minimum: -0.5,
        maximum: 0.5,
        description:
          'Exposure offset, -0.5 to 0.5: below 0 deepens the shadows, above 0 lifts them. GIMP approximates it with its black level, within about ±0.1.',
      },
      brightness: { type: 'number', minimum: -100, maximum: 100, description: '-100 to 100.' },
      contrast: { type: 'number', minimum: -100, maximum: 100, description: '-100 to 100.' },
      hue: {
        type: 'number',
        minimum: -180,
        maximum: 180,
        description: 'Hue shift in degrees, -180 to 180.',
      },
      saturation: { type: 'number', minimum: -100, maximum: 100, description: '-100 to 100.' },
      lightness: { type: 'number', minimum: -100, maximum: 100, description: '-100 to 100.' },
      range: {
        type: 'string',
        enum: ['shadows', 'midtones', 'highlights'],
        description: 'Which tones. Default midtones.',
      },
      cyan_red: {
        type: 'number',
        minimum: -100,
        maximum: 100,
        description: '-100 (cyan) to 100 (red).',
      },
      magenta_green: {
        type: 'number',
        minimum: -100,
        maximum: 100,
        description: '-100 (magenta) to 100 (green).',
      },
      yellow_blue: {
        type: 'number',
        minimum: -100,
        maximum: 100,
        description: '-100 (yellow) to 100 (blue).',
      },
      preserve_luminosity: {
        type: 'boolean',
        description:
          'photo_filter: keep the brightness, default true. color_balance: default true. channel_mixer with monochrome: scale the gray weights to add up to 100 percent first, default false.',
      },
      vibrance: { type: 'number', minimum: -100, maximum: 100, description: '-100 to 100.' },
      scale: {
        type: 'number',
        minimum: 0,
        maximum: 3,
        description: 'Saturation multiplier, 0-3; 1 leaves it.',
      },
      from_kelvin: {
        type: 'number',
        minimum: 1000,
        maximum: 12000,
        description: 'The light the photo looks shot under, in Kelvin (1000-12000). Default 6500.',
      },
      to_kelvin: {
        type: 'number',
        minimum: 1000,
        maximum: 12000,
        description:
          'Above from_kelvin warms the photo, below it cools it (7500 over 6500 is a warm shift). Kelvin, 1000-12000.',
      },
      color: {
        ...COLOR,
        description: 'The filter color, "#rrggbb". Default "#ec8a00", a warming filter.',
      },
      density: {
        type: 'number',
        minimum: 1,
        maximum: 100,
        description: 'Strength in percent, 1-100. Default 25.',
      },
      clarity: {
        type: 'number',
        minimum: 0,
        maximum: 100,
        description: '0-100: 25 is subtle, 50 clear, 100 strong.',
      },
      dehaze: {
        type: 'number',
        minimum: -100,
        maximum: 100,
        description: 'Photoshop and PhotoCraft. -100 to 100: above 0 cuts haze, below 0 adds it.',
      },
      levels_count: {
        type: 'integer',
        minimum: 2,
        maximum: 255,
        description: 'Tones per channel, 2-255.',
      },
      level: {
        type: 'integer',
        minimum: 1,
        maximum: 255,
        description: 'The split, 1-255: brighter goes white.',
      },
      reverse: { type: 'boolean', description: 'Run the gradient the other way. Default false.' },
      dither: { type: 'boolean', description: 'Dither to reduce banding. Default false.' },
      stops: {
        type: 'array',
        description: 'Two or more {color, at}, at from 0 (shadows) to 100 (highlights), rising.',
        minItems: 2,
        items: {
          type: 'object',
          properties: {
            color: COLOR,
            at: { type: 'number', minimum: 0, maximum: 100, description: 'Where, 0-100.' },
          },
          required: ['color', 'at'],
        },
      },
      monochrome: { type: 'boolean', description: 'One gray channel, from gray. Default false.' },
      red: { ...MIX, description: 'What the new red is made of. Default all red.' },
      green: { ...MIX, description: 'What the new green is made of. Default all green.' },
      blue: { ...MIX, description: 'What the new blue is made of. Default all blue.' },
      gray: { ...MIX, description: 'What the gray is made of. Default red 40, green 40, blue 20.' },
      colors: {
        type: 'object',
        description:
          'Families (reds, yellows, greens, cyans, blues, magentas, whites, neutrals, blacks), each {cyan, magenta, yellow, black}, -100 to 100.',
        properties: Object.fromEntries(COLOR_FAMILIES.map((f) => [f, INK])),
        additionalProperties: false,
      },
      method: {
        type: 'string',
        enum: ['relative', 'absolute'],
        description:
          'relative scales by the ink already there (gentler, the default); absolute adds it.',
      },
      lut: {
        type: 'string',
        description:
          'A .cube or .3dl LUT, by the name Photoshop lists (such as "TealOrangePlusContrast.3DL") or an absolute path. .look files are refused.',
      },
      weights: {
        type: 'object',
        description:
          "How light each color family turns, -200 to 300: reds, yellows, greens, cyans, blues, magentas. Defaults are Photoshop's: 40, 60, 40, 60, 20, 80. GIMP approximates them with its mono mixer.",
        properties: Object.fromEntries(
          Object.entries(BW_DEFAULTS).map(([f, d]) => [
            f,
            { type: 'integer', minimum: -200, maximum: 300, description: `Default ${d}.` },
          ])
        ),
        additionalProperties: false,
      },
      tint: {
        type: 'string',
        pattern: '^(#[0-9a-fA-F]{6}|none)$',
        description: 'A color to tone the gray, "#rrggbb"; "none" (the default) for plain gray.',
      },
    },
  },
  scope: 'document',
  activity: 'mutate',
  replaces: ['ps_add_adjustment_layer', 'gimp_add_adjustment'],
  prepare: prepareAdjustment,
});

export const layer = defineVerb({
  name: 'layer',
  family: 'editing',
  title: 'Layers',
  what: 'Create, change, order, merge and group layers.',
  when: 'Each op names its layer; the default is the selected layer.',
  opField: 'op',
  ops: [
    {
      name: 'create',
      consistency: 'exact',
      summary: 'A new layer above the selected one: name, fill, opacity, blend_mode.',
      fields: ['name', 'fill', 'opacity', 'blend_mode', 'width_px', 'height_px'],
      example: { op: 'create', name: 'Dodge', fill: 'transparent', blend_mode: 'soft_light' },
    },
    {
      name: 'duplicate',
      consistency: 'exact',
      summary: 'A copy of layer, named name.',
      fields: ['layer', 'name'],
      example: { op: 'duplicate', layer: 'Background', name: 'Background copy' },
    },
    {
      name: 'delete',
      consistency: 'exact',
      summary: 'Remove layer. A group goes with everything in it; ungroup keeps the contents.',
      fields: ['layer'],
      example: { op: 'delete', layer: 'Dodge' },
    },
    {
      name: 'set',
      consistency: 'exact',
      summary:
        'Change layer: name renames it; opacity, blend_mode, visible, locked; clipped clips it to the layer below; fill_opacity fades its pixels but not its styles (Photoshop); blend_space picks the color space it blends in (GIMP).',
      fields: [
        'layer',
        'name',
        'opacity',
        'fill_opacity',
        'blend_mode',
        'blend_space',
        'visible',
        'locked',
        'clipped',
      ],
      example: { op: 'set', layer: 'Curves 1', opacity: 60, blend_mode: 'luminosity' },
    },
    {
      name: 'reorder',
      consistency: 'exact',
      summary:
        'Move layer to position: top, bottom, above or below relative_to, or inside the group relative_to.',
      fields: ['layer', 'position', 'relative_to'],
      requires: ['position'],
      example: { op: 'reorder', layer: 'Dodge', position: 'above', relative_to: 'Background' },
    },
    {
      name: 'merge_down',
      consistency: 'exact',
      summary: 'Merge layer into the one below it.',
      fields: ['layer'],
      example: { op: 'merge_down', layer: 'Dodge' },
    },
    {
      name: 'merge_visible',
      consistency: 'exact',
      summary: 'Merge every visible layer into one.',
      fields: [],
      example: { op: 'merge_visible' },
    },
    {
      name: 'stamp_visible',
      consistency: 'exact',
      summary:
        'A new layer on top holding everything visible merged, named name; the rest stays (Photoshop).',
      fields: ['name'],
      example: { op: 'stamp_visible', name: 'Stamp' },
    },
    {
      name: 'flatten',
      consistency: 'exact',
      summary:
        'Merge everything into one layer; hidden layers are discarded (discard_hidden false refuses instead, in GIMP).',
      fields: ['discard_hidden'],
      example: { op: 'flatten' },
    },
    {
      name: 'group',
      consistency: 'exact',
      summary: 'A new group named name, holding layers.',
      fields: ['layers', 'name', 'group'],
      example: { op: 'group', name: 'Sky edits', layers: ['Curves 1', 'Vibrance 1'] },
    },
    {
      name: 'ungroup',
      consistency: 'exact',
      summary: 'Release the group layer, keeping what is in it.',
      fields: ['layer'],
      requires: ['layer'],
      example: { op: 'ungroup', layer: 'Sky edits' },
    },
    {
      name: 'rasterize',
      consistency: 'exact',
      summary: 'Turn layer (text, a shape or a smart object) into plain pixels.',
      fields: ['layer'],
      example: { op: 'rasterize', layer: 'Title' },
    },
    {
      name: 'copy_selection',
      consistency: 'exact',
      summary: 'A new layer holding the selected part of layer.',
      fields: ['layer', 'group'],
      example: { op: 'copy_selection', layer: 'Background' },
    },
  ],
  input: {
    type: 'object',
    properties: {
      op: { type: 'string', description: 'What to do. One per call.' },
      layer: LAYER,
      name: { type: 'string', description: 'The new name.' },
      fill: {
        type: 'string',
        enum: ['transparent', 'white', 'black'],
        description: 'What the new layer starts with. Default transparent.',
      },
      width_px: {
        type: 'integer',
        minimum: 1,
        description:
          'op create, GIMP only: the new layer’s width in pixels. Default the image width.',
      },
      height_px: {
        type: 'integer',
        minimum: 1,
        description:
          'op create, GIMP only: the new layer’s height in pixels. Default the image height.',
      },
      opacity: OPACITY,
      fill_opacity: {
        ...OPACITY,
        description:
          'Fill opacity in percent, 0-100: fades the layer’s pixels but not its layer styles, unlike opacity. Photoshop only.',
      },
      blend_mode: BLEND_MODE,
      blend_space: {
        type: 'string',
        enum: ['auto', 'linear', 'perceptual'],
        description:
          'GIMP only: the color space the layer blends and composites in. Layers Editmamei adds start perceptual, which matches browsers and Photoshop; linear is GIMP’s own default; auto restores GIMP’s default for its blend_mode. Changing blend_mode keeps it.',
      },
      visible: { type: 'boolean', description: 'Show or hide it.' },
      discard_hidden: {
        type: 'boolean',
        description:
          'flatten: false refuses when any layer is hidden, naming them, rather than dropping them (GIMP). Photoshop always drops them. Default true.',
      },
      locked: { type: 'boolean', description: 'Lock or unlock it.' },
      clipped: { type: 'boolean', description: 'Clip it to the layer below, or release it.' },
      position: {
        type: 'string',
        enum: ['top', 'bottom', 'above', 'below', 'inside'],
        description:
          'Where it goes; above, below and inside need relative_to. top is the top of the document, out of any group; inside puts it at the top of that group.',
      },
      relative_to: {
        type: 'string',
        description: 'The layer it goes above or below, or the group it goes inside, by name.',
      },
      layers: {
        type: 'array',
        items: { type: 'string' },
        description: 'Layer names, top first.',
      },
      group: {
        type: 'string',
        description:
          'op group and copy_selection (Photoshop): put the new group or layer inside this group, by name, at its top.',
      },
    },
  },
  scope: 'document',
  activity: 'mutate',
  replaces: [
    'ps_create_layer',
    'ps_delete_layer',
    'ps_duplicate_layer',
    'ps_set_layer',
    'ps_select_layer',
    'ps_move_layer_to_position',
    'ps_merge',
    'ps_rasterize_layer',
    'ps_copy_to_new_layer',
    'ps_group',
    'ps_clipping_mask',
    'gimp_layer',
  ],
});

const FADE_FIELDS = ['fade_to', 'fade_start', 'fade_end', 'fade_extent'];

/** A gradient mask is from and to together, or the fade form; never both. */
function prepareMask(op: string, a: Record<string, unknown>): Record<string, unknown> {
  if (op !== 'gradient') return a;
  const fade = FADE_FIELDS.filter((k) => a[k] !== undefined);
  const points = ['from', 'to'].filter((k) => a[k] !== undefined);
  const radial = ['center', 'radius_px'].filter((k) => a[k] !== undefined);
  if (radial.length && (points.length || fade.length)) {
    throw new VerbError(
      'Give from and to, the fade form, or center and radius_px: one way to draw it.',
      'bad_input',
      { fields: [...radial, ...points, ...fade] }
    );
  }
  if (points.length === 1) {
    throw new VerbError('from and to go together: give both, or neither.', 'bad_input');
  }
  if (points.length && fade.length) {
    throw new VerbError(
      `Give from and to, or the fade form (${FADE_FIELDS.join(', ')}), not both.`,
      'bad_input',
      { fields: fade }
    );
  }
  return a;
}

export const layerMask = defineVerb({
  name: 'layer_mask',
  family: 'editing',
  title: 'Layer masks',
  what: 'A mask hides part of a layer without erasing it: white shows, black hides.',
  when: 'For a masked adjustment, add_adjustment with a selection is enough; use this to mask any layer, or to change a mask later.',
  opField: 'op',
  ops: [
    {
      name: 'create',
      consistency: 'exact',
      summary:
        'A new mask on layer, replacing any it had: source selection shows only the selection; reveal_all shows everything; hide_all hides everything. Default: selection if there is one, else reveal_all. kind vector (Photoshop) makes a vector mask instead, from the current path with source path.',
      fields: ['layer', 'source', 'kind'],
      example: { op: 'create', layer: 'Curves 1', source: 'selection' },
    },
    {
      name: 'invert',
      consistency: 'exact',
      summary: 'Swap what the mask of layer shows and hides.',
      fields: ['layer'],
      example: { op: 'invert', layer: 'Curves 1' },
    },
    {
      name: 'delete',
      consistency: 'exact',
      summary:
        'Remove the mask of layer (its vector mask with kind vector); the whole layer shows again.',
      fields: ['layer', 'kind'],
      example: { op: 'delete', layer: 'Curves 1' },
    },
    {
      name: 'apply',
      consistency: 'exact',
      summary: 'Bake the mask of layer into its pixels (a pixel layer only; not undoable in GIMP).',
      fields: ['layer'],
      example: { op: 'apply', layer: 'Dodge' },
    },
    {
      name: 'gradient',
      consistency: 'exact',
      summary:
        'A new mask on layer fading from fully shown at from to fully hidden at to. Photoshop takes from and to on one row or one column. Or, in Photoshop, fade_to names the side that ends hidden, between fade_start and fade_end as fractions of fade_extent (the layer’s own pixels, or the canvas); with none of these it fades the layer downward. Or, in GIMP and PhotoCraft, center and radius_px make a round fade, fully shown at center and hidden at the radius.',
      fields: [
        'layer',
        'from',
        'to',
        'fade_to',
        'fade_start',
        'fade_end',
        'fade_extent',
        'center',
        'radius_px',
      ],
      example: { op: 'gradient', layer: 'Sky', from: [0, 300], to: [0, 900] },
    },
    {
      name: 'set',
      consistency: 'exact',
      summary:
        'Photoshop, vector masks for now (kind vector): enabled false turns the mask off without removing it, true back on; linked false lets the layer move without its mask, true links them again.',
      fields: ['layer', 'kind', 'enabled', 'linked'],
      requires: ['kind'],
      example: { op: 'set', layer: 'Badge', kind: 'vector', enabled: false },
    },
  ],
  input: {
    type: 'object',
    properties: {
      op: { type: 'string', description: 'What to do. One per call.' },
      layer: LAYER,
      source: {
        type: 'string',
        enum: ['selection', 'reveal_all', 'hide_all', 'path'],
        description: 'Where the new mask comes from. path: the current path, for kind vector only.',
      },
      kind: {
        type: 'string',
        enum: ['pixel', 'vector'],
        description:
          'pixel (default): a painted mask. vector (Photoshop only): a mask drawn by a path, sharp at any size.',
      },
      enabled: { type: 'boolean', description: 'false turns the mask off; true turns it on.' },
      linked: {
        type: 'boolean',
        description: 'false unlinks the mask from the layer; true links it.',
      },
      from: { ...POINT, description: 'Where the layer is fully shown: [x, y] in document pixels.' },
      to: { ...POINT, description: 'Where it is fully hidden: [x, y] in document pixels.' },
      center: {
        ...POINT,
        description:
          'GIMP and PhotoCraft, instead of from and to: a round fade, fully shown at this [x, y] in document pixels. Default the image center.',
      },
      radius_px: {
        type: 'number',
        exclusiveMinimum: 0,
        description:
          'GIMP and PhotoCraft, with center: the distance in pixels at which the round fade is fully hidden. Default half the shorter side.',
      },
      fade_to: {
        type: 'string',
        enum: ['bottom', 'top', 'left', 'right'],
        description:
          'Photoshop, instead of from and to: the side that ends fully hidden; the opposite side stays shown. A water reflection fades with bottom. Default bottom.',
      },
      fade_start: {
        type: 'number',
        minimum: 0,
        maximum: 1,
        description:
          'Photoshop, with fade_to: the 0-1 fraction along the fade where it begins; the layer is fully shown up to here. Default 0.',
      },
      fade_end: {
        type: 'number',
        minimum: 0,
        maximum: 1,
        description:
          'Photoshop, with fade_to: the 0-1 fraction where the fade completes; fully hidden from here on. Must exceed fade_start. Default 1.',
      },
      fade_extent: {
        type: 'string',
        enum: ['layer', 'canvas'],
        description:
          'Photoshop, with fade_to: measure fade_start and fade_end over the layer’s own pixels (default) or the whole canvas. A layer with no pixels falls back to the canvas.',
      },
    },
  },
  scope: 'document',
  activity: 'mutate',
  prepare: prepareMask,
  replaces: ['ps_layer_mask', 'gimp_layer_mask', 'ps_vector_mask'],
});

export const exportPhoto = defineVerb({
  name: 'export_photo',
  family: 'photos',
  title: 'Export or save',
  what: 'Write the document to a file. The open document is not changed. The format comes from the extension of file_path: ⟦desktop|Photoshop writes .jpg, .png, .pdf and .psd; GIMP .jpg, .png, .webp, .tif, .pdf, .psd and its own .xcf; PhotoCraft .jpg, .png, .webp, .tif and .psd, inside its output folder. GIMP keeps its filters editable only in .xcf; every other format bakes them into the pixels.⟧⟦hosted|.jpg, .png, .webp, .tif, .pdf or .psd.⟧',
  ops: [
    {
      name: 'default',
      consistency: 'n/a',
      summary:
        'file_path is required; quality for .jpg, .webp and .pdf; long_edge_px downsizes the copy; color_profile srgb converts for the web; transparent keeps transparency in .png and .webp; ppi sets the print size; png_compression and tiff_compression pick the file size against speed (PNG, TIFF); maximize_compatibility and keep_scene_channels shape a .psd (Photoshop); overwrite replaces a file this session did not write.',
      fields: [
        'file_path',
        'quality',
        'long_edge_px',
        'color_profile',
        'transparent',
        'ppi',
        'png_compression',
        'tiff_compression',
        'lossless',
        'bit_depth',
        'maximize_compatibility',
        'keep_scene_channels',
        'overwrite',
      ],
      requires: ['file_path'],
      example: {
        file_path: '⟦desktop|C:/Photos/out/⟧harbor-web.jpg',
        quality: 85,
        color_profile: 'srgb',
      },
    },
  ],
  input: {
    type: 'object',
    properties: {
      file_path: {
        ...FILE_PATH,
        description:
          '⟦desktop|The file to write, as an absolute path, with its extension.⟧⟦hosted|The file name to write, with its extension (not .xcf). The answer is a download link.⟧',
      },
      quality: {
        type: 'integer',
        minimum: 1,
        maximum: 100,
        description: 'Compression quality, 1-100. Default 90.',
      },
      long_edge_px: {
        type: 'integer',
        minimum: 64,
        maximum: 30000,
        description:
          'Downsize the copy so its long edge is this many pixels, 64-30000. Never enlarges.',
      },
      color_profile: {
        type: 'string',
        enum: ['keep', 'srgb'],
        description:
          'keep the document\u2019s own color space, or convert to sRGB (safest for the web). Default: srgb in Photoshop, keep in GIMP.',
      },
      transparent: {
        type: 'boolean',
        description:
          'Keep transparent areas (.png; .webp in GIMP and PhotoCraft). Default false: flattened onto white.',
      },
      ppi: {
        type: 'number',
        minimum: 1,
        maximum: 10000,
        description: 'Print resolution in pixels per inch, 1-10000. Pixels are unchanged.',
      },
      png_compression: {
        type: 'integer',
        minimum: 0,
        maximum: 9,
        description:
          '.png only: compression level 0-9; lower is a larger file, written faster. Default 6 in Photoshop, 3 in GIMP.',
      },
      maximize_compatibility: {
        type: 'boolean',
        description:
          '.psd only (Photoshop): include a flattened composite so other apps can read it. Default true.',
      },
      keep_scene_channels: {
        type: 'boolean',
        description:
          '.psd only (Photoshop): keep the scene:* alpha channels scene reads leave in the document. Default false: they are derived and large, so they are dropped before saving. A channel you named scene:something is dropped too.',
      },
      lossless: {
        type: 'boolean',
        description: '.webp only (GIMP, PhotoCraft): encode without loss. Default false.',
      },
      bit_depth: {
        type: 'integer',
        enum: [8, 16],
        description:
          '.png, .tif and .psd only (GIMP, PhotoCraft): bits per channel to write. Default 8 in GIMP, the document’s own in PhotoCraft.',
      },
      tiff_compression: {
        type: 'string',
        enum: ['none', 'lzw', 'packbits', 'jpeg', 'adobe_deflate'],
        description:
          'GIMP, .tif only: the compression scheme. lzw and adobe_deflate lose nothing; jpeg is lossy. Default none.',
      },
      overwrite: {
        type: 'boolean',
        description: 'Replace an existing file this session did not write. Default false.',
      },
    },
  },
  scope: 'document',
  activity: 'kept_work',
  replaces: ['ps_export', 'ps_save_psd', 'gimp_export', 'gimp_save_xcf'],
});

export const history = defineVerb({
  name: 'history',
  family: 'photos',
  title: 'History',
  what: 'Step back through your own verb calls, or keep a restore point.',
  when: 'undo counts whole verb calls, so one step undoes one call however many states it made. GIMP has no undo here: take a checkpoint before a risky step.',
  opField: 'op',
  ops: [
    {
      name: 'undo',
      consistency: 'n/a',
      summary: 'Undo the last steps verb calls (default 1).',
      fields: ['steps'],
      example: { op: 'undo', steps: 1 },
    },
    {
      name: 'redo',
      consistency: 'n/a',
      summary: 'Redo the last steps undone verb calls (default 1).',
      fields: ['steps'],
      example: { op: 'redo' },
    },
    {
      name: 'checkpoint',
      consistency: 'n/a',
      summary: 'Keep the current state; the result gives its checkpoint_id.',
      fields: [],
      example: { op: 'checkpoint' },
    },
    {
      name: 'restore',
      consistency: 'n/a',
      summary:
        'Go back to checkpoint_id. In GIMP this opens the saved state as a new document, whose id the result gives, and closes the old one.',
      fields: ['checkpoint_id'],
      requires: ['checkpoint_id'],
      example: { op: 'restore', checkpoint_id: 'editmamei-1' },
    },
    {
      name: 'delete',
      consistency: 'n/a',
      summary:
        'Remove checkpoint_id. GIMP keeps checkpoints on disk and holds a few per image, so delete one it no longer needs.',
      fields: ['checkpoint_id'],
      requires: ['checkpoint_id'],
      example: { op: 'delete', checkpoint_id: 'editmamei-1' },
    },
  ],
  input: {
    type: 'object',
    properties: {
      op: { type: 'string', description: 'What to do. One per call.' },
      steps: {
        type: 'integer',
        minimum: 1,
        maximum: 50,
        description: 'How many verb calls, 1-50. Default 1.',
      },
      checkpoint_id: { type: 'string', description: 'The id checkpoint returned.' },
    },
  },
  scope: 'document',
  activity: 'mutate',
  replaces: ['ps_undo', 'ps_redo', 'gimp_checkpoint'],
});

export const CORE_FAMILY_VERBS: VerbSpec[] = [
  status,
  toolGuide,
  openPhoto,
  closePhoto,
  inspect,
  preview,
  select,
  addAdjustment,
  layer,
  layerMask,
  exportPhoto,
  history,
];
