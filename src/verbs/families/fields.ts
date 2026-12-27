/**
 * The shared field shapes (v2 design, rule 3): one shape for a rectangle, a point, a color, a
 * blend mode and the rest, used by every verb in the new form. A verb copies the one it needs and
 * may give it its own description; the shape itself never changes from verb to verb.
 */

/** A rectangle in document pixels. */
export const REGION = {
  type: 'object',
  description:
    'A rectangle in document pixels: {x, y, width, height}, x and y its top-left corner.',
  properties: {
    x: { type: 'number', description: 'Left edge, in document pixels.' },
    y: { type: 'number', description: 'Top edge, in document pixels.' },
    width: { type: 'number', minimum: 1, description: 'Width, in document pixels.' },
    height: { type: 'number', minimum: 1, description: 'Height, in document pixels.' },
  },
  required: ['x', 'y', 'width', 'height'],
} as const;

/** One point in document pixels. */
export const POINT = {
  type: 'array',
  description: '[x, y] in document pixels.',
  items: { type: 'number' },
  minItems: 2,
  maxItems: 2,
} as const;

/** Several points in document pixels. */
export const POINTS = {
  type: 'array',
  description: '[[x, y], ...] in document pixels.',
  items: POINT,
  minItems: 3,
} as const;

/** black_and_white's weights and their defaults (Photoshop's default preset). */
export const BW_DEFAULTS: Record<string, number> = {
  reds: 40,
  yellows: 60,
  greens: 40,
  cyans: 60,
  blues: 20,
  magentas: 80,
};

export const COLOR = {
  type: 'string',
  pattern: '^#[0-9a-fA-F]{6}$',
  description: 'A color as "#rrggbb".',
} as const;

export const COMBINE = {
  type: 'string',
  enum: ['replace', 'add', 'subtract', 'intersect'],
  description: 'How it meets the existing selection. Default replace.',
} as const;

/** Photoshop's blend modes in its own order, then GIMP's two of its own, then groups' one. */
export const BLEND_MODES = [
  'normal',
  'dissolve',
  'darken',
  'multiply',
  'color_burn',
  'linear_burn',
  'darker_color',
  'lighten',
  'screen',
  'color_dodge',
  'linear_dodge',
  'lighter_color',
  'overlay',
  'soft_light',
  'hard_light',
  'vivid_light',
  'linear_light',
  'pin_light',
  'hard_mix',
  'difference',
  'exclusion',
  'subtract',
  'divide',
  'hue',
  'saturation',
  'color',
  'luminosity',
  'grain_extract',
  'grain_merge',
  'pass_through',
] as const;

export const BLEND_MODE = {
  type: 'string',
  enum: BLEND_MODES,
  description:
    'How it blends with the layers below. pass_through is for groups; grain_extract and grain_merge are only in GIMP.',
} as const;

export const OPACITY = {
  type: 'number',
  minimum: 0,
  maximum: 100,
  description: 'Opacity in percent, 0-100.',
} as const;

export const LAYER = {
  type: 'string',
  description: 'A layer, by name. Default: the selected layer.',
} as const;

export const FEATHER_PX = {
  type: 'number',
  minimum: 0,
  maximum: 1000,
  description: 'Soften the edge by this many pixels. Default 0 (a hard edge).',
} as const;

export const FILE_PATH = {
  type: 'string',
  description:
    '⟦desktop|An absolute path on this computer.⟧⟦hosted|A photo: "upload:<id>", an upload’s name, or an https:// image link.⟧',
} as const;

/** How a target is named, for the fields that take one. */
export const TARGET_WORDS =
  '"subject", "sky", or one thing by name ("dog"). It is selected for this call only; the selection there was is put back.';

/** The thing an edit is for, named instead of selected first (correct/target.ts). */
export const TARGET = {
  on: { type: 'string', minLength: 1, description: `Change only this: ${TARGET_WORDS}` },
  not_on: {
    type: 'string',
    minLength: 1,
    description: 'Change everything but this, named as in on.',
  },
} as const;
