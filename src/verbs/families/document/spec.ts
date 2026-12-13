/**
 * Part of the Photos family: new canvases and changes to
 * the whole document: crop, resize, canvas size, rotate or flip, and color mode. Each acts on
 * every layer at once; a selection doesn't confine them, in any editor.
 */
import { defineVerb } from '../../define.js';
import type { VerbSpec } from '../../types.js';
import { POINT, REGION } from '../fields.js';
import { PLATFORMS, PLATFORM_IDS, platformLine } from './platforms.js';

/** A solid color or none, for a new background or added canvas. */
export const FILL = {
  type: 'string',
  pattern: '^(#[0-9a-fA-F]{6}|transparent)$',
  description: 'A color as "#rrggbb", or transparent.',
} as const;

const PX = (what: string) =>
  ({
    type: 'integer',
    minimum: 1,
    maximum: 30000,
    description: `${what}, in pixels, 1-30000.`,
  }) as const;

export const ANCHORS = [
  'top_left',
  'top_center',
  'top_right',
  'middle_left',
  'center',
  'middle_right',
  'bottom_left',
  'bottom_center',
  'bottom_right',
] as const;

export const newCanvas = defineVerb({
  name: 'new_canvas',
  family: 'photos',
  title: 'New canvas',
  destructive: false,
  what: 'Make a new, empty document and get its document id, which every other verb takes.',
  when: 'Use it to start a design or composition from nothing; open_photo opens a file instead. Later calls that leave out document go to the new canvas.',
  ops: [
    {
      name: 'default',
      consistency: 'exact',
      summary:
        'width and height are required; color_mode, fill, bit_depth, ppi and name are optional.',
      fields: ['width', 'height', 'color_mode', 'fill', 'bit_depth', 'ppi', 'name'],
      requires: ['width', 'height'],
      example: { width: 1080, height: 1350, fill: '#ffffff' },
    },
  ],
  input: {
    type: 'object',
    properties: {
      width: PX('The width'),
      height: PX('The height'),
      color_mode: {
        type: 'string',
        enum: ['rgb', 'grayscale', 'cmyk', 'lab'],
        description: 'Default rgb. cmyk and lab are Photoshop and PhotoCraft only.',
      },
      fill: {
        ...FILL,
        description:
          'The background: a color as "#rrggbb", or transparent. Default "#ffffff" (white). GIMP takes white, black or transparent.',
      },
      bit_depth: {
        type: 'integer',
        enum: [8, 16, 32],
        description: 'Bits per channel. Default 8. 32 is for rgb and grayscale only.',
      },
      ppi: {
        type: 'number',
        minimum: 1,
        maximum: 2400,
        description:
          'Print resolution, in pixels per inch, 1-2400. Default 72. The pixel size stays width by height; this sets the printed size.',
      },
      name: {
        type: 'string',
        description:
          'The document name (Photoshop, PhotoCraft). GIMP names a document only when it is saved.',
      },
    },
  },
  scope: 'opens',
  activity: 'mutate',
  replaces: ['ps_create_document', 'gimp_create_document'],
});

export const crop = defineVerb({
  name: 'crop',
  family: 'photos',
  title: 'Crop',
  what: 'Crop the document to a rectangle: everything outside it is cut away, in every layer.',
  when: "Use it to reframe. For a ratio (a 4:5 post, a 16:9 banner) give aspect and keep, and the frame is worked out for you; for a post, platform also scales it to that place's size. resize changes the pixel size instead. GIMP has no undo here: take a checkpoint with history first.",
  ops: [
    {
      name: 'default',
      consistency: 'exact',
      summary:
        "region, the rectangle to keep; or aspect, which takes the largest frame of that ratio holding every box in keep; or platform, which does the same at that place's shape and then scales down to its size (never up).",
      fields: ['region', 'aspect', 'platform', 'keep'],
      example: { region: { x: 120, y: 0, width: 3000, height: 2000 } },
    },
  ],
  input: {
    type: 'object',
    properties: {
      region: { ...REGION, description: 'What to keep, in document pixels.' },
      aspect: {
        type: ['string', 'number'],
        minimum: 0.05,
        maximum: 20,
        description:
          'Width to height, like "4:5" or "16:9", or a number like 1.5. Instead of region.',
      },
      keep: {
        type: 'array',
        items: REGION,
        description:
          'With aspect or platform: boxes that must stay in the frame (from find_objects or a preview). The frame centers on them.',
      },
      platform: {
        type: 'string',
        enum: PLATFORM_IDS,
        description: `Where the photo is going, instead of region or aspect: ${PLATFORMS.map(platformLine).join(', ')}. story_reel's result says which rows stay clear of the app's own bars.`,
      },
    },
  },
  scope: 'document',
  destructive: true,
  activity: 'mutate',
  replaces: ['ps_crop_document', 'gimp_crop_document'],
});

export const resize = defineVerb({
  name: 'resize',
  family: 'photos',
  title: 'Resize',
  what: 'Resample the whole document to a new pixel size, every layer with it.',
  when: 'Use it to downsize for delivery or to upsize for print. export_photo long_edge_px downsizes only the exported copy and leaves the document alone. GIMP refuses while a live filter is masked: resize before masking.',
  ops: [
    {
      name: 'default',
      consistency: 'calibrated',
      summary:
        'long_edge_px, or width and height; width or height alone keeps the aspect ratio. resample picks the method (Photoshop, PhotoCraft).',
      fields: ['long_edge_px', 'width', 'height', 'resample'],
      example: { long_edge_px: 2048 },
    },
  ],
  input: {
    type: 'object',
    properties: {
      long_edge_px: {
        type: 'integer',
        minimum: 1,
        maximum: 30000,
        description:
          'The longer side after resizing, in pixels, 1-30000. The aspect ratio is kept.',
      },
      width: PX('The new width'),
      height: PX('The new height'),
      resample: {
        type: 'string',
        enum: ['auto', 'bicubic', 'bicubic_sharper', 'bicubic_smoother', 'nearest'],
        description:
          'How Photoshop computes the new pixels. Default auto: Photoshop picks bicubic_sharper to shrink and bicubic_smoother to enlarge. nearest keeps hard pixel edges. GIMP uses its own interpolation and refuses this field.',
      },
    },
  },
  scope: 'document',
  destructive: true,
  activity: 'mutate',
  replaces: ['ps_resize_image', 'gimp_resize_image'],
});

export const canvasSize = defineVerb({
  name: 'canvas_size',
  family: 'photos',
  title: 'Canvas size',
  what: 'Change the canvas size without scaling the image: a larger canvas adds space around it, a smaller one cuts it off.',
  when: 'Use it to add a border or room for text. crop cuts to an exact rectangle instead. GIMP only enlarges.',
  ops: [
    {
      name: 'default',
      consistency: 'exact',
      summary:
        'width and height are required; anchor says where the image sits (default center), or offset puts its top-left corner at a point instead (GIMP); fill colors the added space.',
      fields: ['width', 'height', 'anchor', 'offset', 'fill'],
      requires: ['width', 'height'],
      example: { width: 4200, height: 3000, anchor: 'center', fill: '#ffffff' },
    },
  ],
  input: {
    type: 'object',
    properties: {
      width: PX('The new canvas width'),
      height: PX('The new canvas height'),
      anchor: {
        type: 'string',
        enum: [...ANCHORS],
        description: 'Where the image sits in the new canvas. Default center. Not with offset.',
      },
      offset: {
        ...POINT,
        description:
          'Instead of anchor: where the image’s top-left corner lands in the new canvas, [x, y] in pixels. It must keep the image inside the canvas. Photoshop and PhotoCraft take anchor only.',
      },
      fill: {
        ...FILL,
        description:
          'The added space: a color as "#rrggbb", or transparent (the default). On a Background layer (Photoshop, PhotoCraft) a color fills the added space; otherwise it goes on a new layer under all the others, as it always does in GIMP. A Background layer can’t be transparent: there the default is white, and transparent makes it a normal layer first.',
      },
    },
  },
  scope: 'document',
  destructive: true,
  activity: 'mutate',
  replaces: ['gimp_canvas'],
});

export const transformImage = defineVerb({
  name: 'transform_image',
  family: 'photos',
  title: 'Rotate or flip the image',
  what: 'Rotate or flip the whole document, every layer with it.',
  when: 'Use a small angle to straighten a horizon. GIMP refuses while a live filter is masked: rotate before masking.',
  opField: 'op',
  ops: [
    {
      name: 'rotate',
      consistency: 'exact',
      summary:
        'angle_degrees clockwise (negative turns counterclockwise). Quarter and half turns are exact; other angles enlarge the canvas to hold the corners, unless expand is false (GIMP), which keeps the canvas size and crops what falls outside.',
      fields: ['angle_degrees', 'expand'],
      requires: ['angle_degrees'],
      example: { op: 'rotate', angle_degrees: 90 },
    },
    {
      name: 'flip',
      consistency: 'exact',
      summary: 'direction horizontal mirrors left to right; vertical mirrors top to bottom.',
      fields: ['direction'],
      requires: ['direction'],
      example: { op: 'flip', direction: 'horizontal' },
    },
  ],
  input: {
    type: 'object',
    properties: {
      op: { type: 'string', description: 'What to do. One per call.' },
      angle_degrees: {
        type: 'number',
        minimum: -360,
        maximum: 360,
        description: 'Degrees clockwise, -360 to 360.',
      },
      direction: {
        type: 'string',
        enum: ['horizontal', 'vertical'],
        description: 'Which way to mirror.',
      },
      expand: {
        type: 'boolean',
        description:
          'rotate: grow the canvas to hold the turned image. Default true. false keeps the canvas size and crops the corners; Photoshop and PhotoCraft always grow it.',
      },
    },
  },
  scope: 'document',
  activity: 'mutate',
  replaces: ['ps_transform_canvas', 'gimp_transform_canvas'],
});

export const convertMode = defineVerb({
  name: 'convert_mode',
  family: 'photos',
  title: 'Color mode and bit depth',
  what: 'Change the color mode of the document, its bits per channel, or both.',
  when: 'What happens to the layers: in Photoshop, bitmap always flattens to one layer; rgb, grayscale, cmyk and lab keep the layers unless the new mode lacks a layer’s blend mode or adjustment, when Photoshop merges them. PhotoCraft converts as Photoshop does, going to bitmap through grayscale. GIMP converts between rgb and grayscale only, keeps every layer, and refuses while any layer has a live filter. The result says whether it flattened. grayscale discards color for good.',
  ops: [
    {
      name: 'default',
      consistency: 'exact',
      summary:
        'color_mode, bit_depth or both. screen_lpi, screen_angle_degrees and dot_shape set the halftone for color_mode bitmap (Photoshop, PhotoCraft).',
      fields: ['color_mode', 'bit_depth', 'screen_lpi', 'screen_angle_degrees', 'dot_shape'],
      example: { color_mode: 'grayscale' },
    },
  ],
  input: {
    type: 'object',
    properties: {
      color_mode: {
        type: 'string',
        enum: ['rgb', 'grayscale', 'cmyk', 'lab', 'bitmap'],
        description:
          'The new color mode. cmyk, lab and bitmap are Photoshop and PhotoCraft only; bitmap is a one-bit halftone.',
      },
      bit_depth: {
        type: 'integer',
        enum: [8, 16],
        description:
          'Bits per channel (Photoshop, PhotoCraft). 16 keeps smooth gradients through strong edits.',
      },
      screen_lpi: {
        type: 'number',
        minimum: 1,
        maximum: 999,
        description: 'bitmap: the halftone screen frequency, in lines per inch, 1-999. Default 53.',
      },
      screen_angle_degrees: {
        type: 'number',
        minimum: -180,
        maximum: 180,
        description: 'bitmap: the halftone screen angle, -180 to 180 degrees. Default 45.',
      },
      dot_shape: {
        type: 'string',
        enum: ['round', 'diamond', 'ellipse', 'line', 'square', 'cross'],
        description: 'bitmap: the halftone dot shape. Default round.',
      },
    },
  },
  scope: 'document',
  destructive: true,
  activity: 'mutate',
  replaces: ['ps_convert_image_mode', 'gimp_convert_image_mode'],
});

export const DOCUMENT_FAMILY_VERBS: VerbSpec[] = [
  newCanvas,
  crop,
  resize,
  canvasSize,
  transformImage,
  convertMode,
];
