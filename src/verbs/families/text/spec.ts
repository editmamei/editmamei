/**
 * The text and drawing family (v2 design, section 4): text layers, vector shapes, paths, guides
 * and brush strokes. Each verb is written by hand in the new form (define.ts).
 *
 * One meaning for text everywhere: `size_px` is the type size in document pixels (Photoshop and
 * GIMP both keep points, converted here with the document's ppi), and `at` is where the top-left
 * corner of the text layer goes. Changing a text layer keeps that corner where it is.
 */
import { defineVerb } from '../../define.js';
import type { VerbSpec } from '../../types.js';
import { COLOR, FEATHER_PX, LAYER, OPACITY, POINT, POINTS, REGION, COMBINE } from '../fields.js';

/** Points for a line or a stroke: two or more. */
const STROKE_POINTS = {
  ...POINTS,
  minItems: 2,
  description: '[[x, y], ...] in document pixels, at least two.',
} as const;

/** Bezier handles for a curve through points: one entry per point. */
const HANDLES = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      in: { ...POINT, description: 'Where the curve arrives: [x, y] toward the previous point.' },
      out: { ...POINT, description: 'Where the curve leaves: [x, y] toward the next point.' },
    },
    additionalProperties: false,
  },
  description:
    'Curve handles, one per point in points, in document pixels: {in: [x, y], out: [x, y]}, set along the curve (not toward its center). {} keeps a sharp corner. Default: straight segments.',
} as const;

export const ALIGNMENTS = ['left', 'center', 'right', 'justify'] as const;

/** Photoshop's Warp Text styles. */
export const TEXT_WARPS = [
  'none',
  'arc',
  'arc_lower',
  'arc_upper',
  'arch',
  'bulge',
  'shell_lower',
  'shell_upper',
  'flag',
  'wave',
  'fish',
  'rise',
  'fisheye',
  'inflate',
  'squeeze',
  'twist',
] as const;

export const text = defineVerb({
  name: 'text',
  family: 'design',
  title: 'Text',
  what: 'Add a live text layer, or change one: its words, font, size, color and alignment in one call. The text stays editable in the editor.',
  when: 'size_px is the type size in document pixels, the same in every editor. at is where the top-left corner of the text layer goes; set keeps that corner where it is. on_object puts the text over a thing by name instead, sized to its width. inspect what=fonts lists the installed fonts.',
  opField: 'op',
  ops: [
    {
      name: 'create',
      consistency: 'intent',
      summary:
        'A new text layer: text at at, with font, size_px, color and align. Defaults: the editor’s own font, 48 px, black, left. box wraps it in a fixed box; fit shrinks it to fill the box (GIMP, PhotoCraft). on_object, in place of at, centers it on a thing by name and sizes it to its width (Photoshop); warp bends it (Photoshop, PhotoCraft).',
      fields: [
        'text',
        'at',
        'on_object',
        'font',
        'size_px',
        'color',
        'align',
        'box',
        'fit',
        'min_size_px',
        'warp',
      ],
      requires: ['text'],
      example: {
        op: 'create',
        text: 'Summer Sale',
        at: [120, 80],
        font: 'Arial Bold',
        size_px: 96,
        color: '#ffffff',
      },
    },
    {
      name: 'set',
      consistency: 'intent',
      summary:
        'Change the text layer named layer: text replaces its words; font, size_px, color and align restyle it; box resizes or adds its fixed box, fit and min_size_px as for create. What you leave out stays.',
      fields: [
        'layer',
        'text',
        'font',
        'size_px',
        'color',
        'align',
        'box',
        'fit',
        'min_size_px',
        'warp',
      ],
      example: { op: 'set', layer: 'Summer Sale', size_px: 120, color: '#ffd400' },
    },
  ],
  input: {
    type: 'object',
    properties: {
      op: { type: 'string', description: 'What to do. One per call.' },
      layer: { ...LAYER, description: 'The text layer, by name. Default: the selected layer.' },
      text: {
        type: 'string',
        description: 'The words. A newline character (\\n in JSON) starts a new line.',
      },
      at: {
        ...POINT,
        description:
          'Where the top-left corner of the text layer goes: [x, y] in document pixels. create needs at or on_object.',
      },
      on_object: {
        type: 'object',
        description:
          'create, Photoshop: in place of at, center the text on a thing the object finder locates by name, sized so it spans width_share of the thing’s width (size_px is then ignored). The text stays editable.',
        properties: {
          label: {
            type: 'string',
            description:
              'A common object name the finder knows, like person, dog, car or bottle. find_objects lists what is in the photo.',
          },
          which: {
            type: 'string',
            description:
              'Which one when several match: best (the surest, default), leftmost, rightmost, topmost, bottommost, largest, smallest, or a left-to-right index ("0" is leftmost).',
          },
          width_share: {
            type: 'number',
            minimum: 0.1,
            maximum: 1,
            description: 'How much of the thing’s width the text spans, 0.1-1. Default 0.9.',
          },
          min_confidence: {
            type: 'number',
            minimum: 0,
            maximum: 1,
            description: 'Ignore finds below this confidence, 0-1. Default 0.4.',
          },
          max_px: {
            type: 'integer',
            minimum: 256,
            maximum: 4096,
            description:
              'The long edge, in pixels, of the image the finder looks at, 256-4096. Larger finds smaller things. Default 1024.',
          },
        },
        required: ['label'],
        additionalProperties: false,
      },
      warp: {
        type: 'object',
        description:
          'Photoshop and PhotoCraft: bend the text with Warp Text. It stays editable, and style none takes a warp off.',
        properties: {
          style: { type: 'string', enum: TEXT_WARPS, description: 'The warp shape.' },
          bend: {
            type: 'number',
            minimum: -100,
            maximum: 100,
            description: 'How far it bends, -100 to 100; negative bends the other way. Default 30.',
          },
        },
        required: ['style'],
        additionalProperties: false,
      },
      font: {
        type: 'string',
        description:
          'A font family ("Arial") or its full name with the style ("Arial Bold"), any case. Photoshop and PhotoCraft also take the PostScript name. A name that matches nothing is refused with the closest installed ones.',
      },
      size_px: {
        type: 'number',
        minimum: 1,
        maximum: 10000,
        description:
          'Type size in document pixels, 1-10000: the height of one line of type. Each editor converts it with the document ppi; Photoshop caps type at 1296 points.',
      },
      color: { ...COLOR, description: 'The text color, as "#rrggbb".' },
      align: {
        type: 'string',
        enum: ALIGNMENTS,
        description: 'How lines line up with each other. Inside a box, within the box width.',
      },
      box: {
        type: 'object',
        description:
          'Leave it out for a headline or a caption: the layer then grows to fit its words. A box, in pixels, is for a paragraph: the text wraps at width and sits at the top, and the box stays through later edits. GIMP and PhotoCraft: height is optional. Photoshop: height is required, and text taller than the box is cut off, as it is in PhotoCraft.',
        properties: {
          width: { type: 'integer', minimum: 1, maximum: 30000, description: 'Width in pixels.' },
          height: { type: 'integer', minimum: 1, maximum: 30000, description: 'Height in pixels.' },
        },
        required: ['width'],
        additionalProperties: false,
      },
      fit: {
        type: 'boolean',
        description:
          'Shrink the text to about the largest size, at most size_px (set: the current size), at which it fits inside box (which then needs height). The result says fitted false when even min_size_px overflows; in PhotoCraft it keeps words whole where a smaller size can, and the result says when none does. GIMP and PhotoCraft. Default false.',
      },
      min_size_px: {
        type: 'number',
        minimum: 1,
        maximum: 10000,
        description: 'fit: the smallest size to try, in pixels. Default 8.',
      },
    },
  },
  scope: 'document',
  activity: 'mutate',
  replaces: ['ps_text', 'gimp_text', 'ps_add_text_to_object'],
});

export const shape = defineVerb({
  name: 'shape',
  family: 'design',
  title: 'Shapes',
  what: 'Draw a vector shape layer: a rectangle (optionally with rounded corners), an ellipse, or a straight line. It stays sharp and editable in Photoshop.',
  when: 'Coordinates are document pixels. Check the result with preview.',
  opField: 'op',
  ops: [
    {
      name: 'rectangle',
      consistency: 'exact',
      summary:
        'A rectangle filling region with fill; corner_radius_px rounds its corners; stroke and stroke_px outline it.',
      fields: ['region', 'fill', 'stroke', 'stroke_px', 'corner_radius_px', 'group'],
      requires: ['region'],
      example: {
        op: 'rectangle',
        region: { x: 40, y: 40, width: 400, height: 120 },
        fill: '#1a1a1a',
        corner_radius_px: 16,
      },
    },
    {
      name: 'ellipse',
      consistency: 'exact',
      summary: 'An ellipse inside region, filled with fill; stroke and stroke_px outline it.',
      fields: ['region', 'fill', 'stroke', 'stroke_px', 'group'],
      requires: ['region'],
      example: {
        op: 'ellipse',
        region: { x: 300, y: 200, width: 240, height: 240 },
        fill: '#e63946',
        stroke: '#ffffff',
        stroke_px: 6,
      },
    },
    {
      name: 'line',
      consistency: 'exact',
      summary: 'A straight line between the two points, stroke_px thick, in the color stroke.',
      fields: ['points', 'stroke', 'stroke_px', 'group'],
      requires: ['points'],
      example: {
        op: 'line',
        points: [
          [100, 500],
          [900, 500],
        ],
        stroke: '#000000',
        stroke_px: 4,
      },
    },
  ],
  input: {
    type: 'object',
    properties: {
      op: { type: 'string', description: 'Which shape. One per call.' },
      region: { ...REGION, description: 'The box the shape fills, in document pixels.' },
      points: {
        ...STROKE_POINTS,
        maxItems: 2,
        description: 'The two ends of the line: [[x, y], [x, y]] in document pixels.',
      },
      fill: { ...COLOR, description: 'The inside color, as "#rrggbb". Default black.' },
      stroke: {
        ...COLOR,
        description: 'The outline color, or the line’s color, as "#rrggbb". Default black.',
      },
      stroke_px: {
        type: 'number',
        minimum: 0,
        maximum: 1000,
        description:
          'Outline width in pixels, 0-1000; for a line, its thickness. Default: 2 when stroke is given, else no outline; a line is 4 px.',
      },
      corner_radius_px: {
        type: 'number',
        minimum: 0,
        maximum: 10000,
        description: 'Corner radius in pixels, 0-10000. Default 0 (square corners).',
      },
      group: {
        type: 'string',
        description:
          'Put the new shape layer inside this group, by name, at its top (Photoshop, PhotoCraft). Default: where the selected layer is.',
      },
    },
  },
  scope: 'document',
  activity: 'mutate',
  replaces: ['ps_shape'],
});

export const PAINT_TOOLS = [
  'brush',
  'pencil',
  'eraser',
  'dodge',
  'burn',
  'sponge',
  'blur',
  'sharpen',
  'smudge',
] as const;

export const path = defineVerb({
  name: 'path',
  family: 'design',
  title: 'Paths',
  what: 'Make and use vector paths: from points you give or from the selection, back into a selection, stroked with a brush, or filled.',
  when: 'stroke and fill paint onto a new layer above layer, so nothing is baked into the photo; the result names it. They work inside the current selection. Leave out path to use the unsaved work path.',
  opField: 'op',
  ops: [
    {
      name: 'create',
      consistency: 'exact',
      summary:
        'A new path named name through points, joined by straight segments, or curved where handles gives a point its in and out; closed joins the last point back to the first.',
      fields: ['name', 'points', 'handles', 'closed'],
      requires: ['name', 'points'],
      example: {
        op: 'create',
        name: 'Arc',
        points: [
          [100, 400],
          [300, 250],
          [500, 400],
        ],
      },
    },
    {
      name: 'from_selection',
      consistency: 'exact',
      summary:
        'Trace the selection into a path, saved as name (or the work path without name). The selection is used up, as in Photoshop. tolerance_px: lower follows the edge more closely.',
      fields: ['name', 'tolerance_px'],
      example: { op: 'from_selection', name: 'Subject outline', tolerance_px: 2 },
    },
    {
      name: 'to_selection',
      consistency: 'exact',
      summary:
        'Select the inside of path; combine and feather_px as for select; anti_alias false makes the edge hard.',
      fields: ['path', 'combine', 'feather_px', 'anti_alias'],
      example: { op: 'to_selection', path: 'Subject outline', combine: 'replace' },
    },
    {
      name: 'stroke',
      consistency: 'exact',
      summary:
        'Paint a line along path, size_px wide (default 4), in color (default black), on a new layer above layer, or on layer itself with in_place. tool picks another brush tool, and current_brush paints with the brush as it is set; both use the current brush (leave out size_px and color) and paint a copy of layer unless in_place.',
      fields: ['path', 'size_px', 'color', 'layer', 'tool', 'current_brush', 'in_place'],
      example: { op: 'stroke', path: 'Arc', size_px: 6, color: '#ffffff' },
    },
    {
      name: 'fill',
      consistency: 'exact',
      summary:
        'Fill the inside of path with color (default black) at opacity and blend_mode, feather_px softening its edge (anti_alias false makes it hard), on a new layer above layer, or on layer itself with in_place.',
      fields: [
        'path',
        'color',
        'opacity',
        'blend_mode',
        'feather_px',
        'anti_alias',
        'layer',
        'in_place',
      ],
      example: { op: 'fill', path: 'Subject outline', color: '#2a9d8f', opacity: 80 },
    },
    {
      name: 'clip',
      consistency: 'exact',
      summary:
        'Make the saved path path the document’s clipping path, for print exports; flatness sets how coarsely curves are approximated.',
      fields: ['path', 'flatness'],
      requires: ['path'],
      example: { op: 'clip', path: 'Subject outline', flatness: 2 },
    },
    {
      name: 'list',
      consistency: 'n/a',
      summary: 'Every path in the document, with its kind and point counts. Changes nothing.',
      fields: [],
      example: { op: 'list' },
    },
    {
      name: 'delete',
      consistency: 'exact',
      summary: 'Remove path (default: the work path).',
      fields: ['path'],
      example: { op: 'delete', path: 'Arc' },
    },
  ],
  input: {
    type: 'object',
    properties: {
      op: { type: 'string', description: 'What to do. One per call.' },
      path: {
        type: 'string',
        description: 'The path to use, by name. Default: the work path.',
      },
      name: { type: 'string', description: 'The name to save the new path under.' },
      points: {
        ...STROKE_POINTS,
        description: 'The path’s points in order: [[x, y], ...] in document pixels, at least two.',
      },
      handles: HANDLES,
      current_brush: {
        type: 'boolean',
        description:
          'stroke: paint with the brush as it is set in Photoshop (its tip, size and the foreground color), so leave out size_px and color. Default false.',
      },
      closed: {
        type: 'boolean',
        description: 'Join the last point back to the first. Default false.',
      },
      tolerance_px: {
        type: 'number',
        minimum: 0.5,
        maximum: 10,
        description: 'How loosely the path may follow the edge, in pixels, 0.5-10. Default 2.',
      },
      combine: COMBINE,
      feather_px: FEATHER_PX,
      size_px: {
        type: 'number',
        minimum: 1,
        maximum: 5000,
        description: 'The brush width in pixels, 1-5000. Default 4.',
      },
      color: { ...COLOR, description: 'The paint color, as "#rrggbb". Default black.' },
      opacity: OPACITY,
      blend_mode: {
        type: 'string',
        enum: ['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten'],
        description: 'fill: the fill’s blend mode. Default normal.',
      },
      anti_alias: {
        type: 'boolean',
        description: 'to_selection, fill: smooth the edge. Default true.',
      },
      tool: {
        type: 'string',
        enum: [...PAINT_TOOLS],
        description: 'stroke: which brush tool paints the line. Default brush.',
      },
      in_place: {
        type: 'boolean',
        description:
          'stroke, fill: paint on layer itself, not a new layer above it. Default false.',
      },
      flatness: {
        type: 'number',
        minimum: 0.2,
        maximum: 100,
        description:
          'clip: device-pixel flatness, 0.2-100; higher approximates curves more coarsely. Default Photoshop’s.',
      },
      layer: {
        ...LAYER,
        description: 'The new layer goes above this one, by name. Default: the selected layer.',
      },
    },
  },
  scope: 'document',
  activity: 'mutate',
  replaces: ['ps_path'],
});

export const guides = defineVerb({
  name: 'guides',
  family: 'design',
  title: 'Guides',
  what: 'Add or clear guides: layout marks for a person who opens the document in Photoshop.',
  when: 'Guides never show in preview or in an export, so they don’t help you check a layout; use them when the person wants marks to work against.',
  opField: 'op',
  ops: [
    {
      name: 'add',
      consistency: 'exact',
      summary:
        'One guide: orientation vertical at x = position_px, or horizontal at y = position_px.',
      fields: ['orientation', 'position_px'],
      requires: ['orientation', 'position_px'],
      example: { op: 'add', orientation: 'vertical', position_px: 960 },
    },
    {
      name: 'layout',
      consistency: 'exact',
      summary:
        'Evenly spaced guides: columns and rows, each a count (3 and 3 gives the rule of thirds).',
      fields: ['columns', 'rows'],
      example: { op: 'layout', columns: 3, rows: 3 },
    },
    {
      name: 'clear',
      consistency: 'exact',
      summary: 'Remove every guide.',
      fields: [],
      example: { op: 'clear' },
    },
  ],
  input: {
    type: 'object',
    properties: {
      op: { type: 'string', description: 'What to do. One per call.' },
      orientation: {
        type: 'string',
        enum: ['horizontal', 'vertical'],
        description: 'vertical runs top to bottom; horizontal runs left to right.',
      },
      position_px: {
        type: 'number',
        minimum: 0,
        maximum: 300000,
        description:
          'Where the guide goes, in document pixels from the left (vertical) or the top (horizontal).',
      },
      columns: {
        type: 'integer',
        minimum: 0,
        maximum: 100,
        description: 'How many equal columns, 0-100. Default 0.',
      },
      rows: {
        type: 'integer',
        minimum: 0,
        maximum: 100,
        description: 'How many equal rows, 0-100. Default 0.',
      },
    },
  },
  scope: 'document',
  activity: 'mutate',
  replaces: ['ps_guides'],
});

/** The brush tools paint runs; color applies to the first two only. */
const PAINT_SUMMARY: Record<(typeof PAINT_TOOLS)[number], string> = {
  brush: 'Paint a soft-edged line in color.',
  pencil: 'Paint a hard-edged line in color.',
  eraser: 'Erase along the line.',
  dodge: 'Lighten along the line.',
  burn: 'Darken along the line.',
  sponge: 'Change the saturation along the line.',
  blur: 'Soften detail along the line.',
  sharpen: 'Sharpen detail along the line.',
  smudge: 'Push pixels along the line, in its direction.',
};

const PAINT_COMMON = [
  'layer',
  'points',
  'handles',
  'closed',
  'size_px',
  'hardness',
  'opacity',
  'flow',
  'jitter_px',
  'in_place',
  'brush',
] as const;

export const paint = defineVerb({
  name: 'paint',
  family: 'design',
  title: 'Brush strokes',
  what: 'Paint one brush stroke along points with a brush tool.',
  when: 'It works on a copy of layer unless in_place is true, and the result names the layer it painted. It works inside the current selection. Many points make a smooth curve; jitter_px makes a clean line look hand-drawn.',
  opField: 'tool',
  common: PAINT_COMMON,
  ops: PAINT_TOOLS.map((name) => ({
    name,
    consistency: 'intent' as const,
    summary: PAINT_SUMMARY[name],
    fields: name === 'brush' || name === 'pencil' ? ['color'] : [],
    requires: ['points', 'size_px'],
    example:
      name === 'brush'
        ? {
            tool: 'brush',
            points: [
              [200, 600],
              [400, 520],
              [600, 600],
            ],
            size_px: 12,
            color: '#ffffff',
          }
        : {
            tool: name,
            points: [
              [200, 600],
              [600, 600],
            ],
            size_px: 40,
          },
  })),
  input: {
    type: 'object',
    properties: {
      tool: { type: 'string', description: 'Which brush tool. One per call.' },
      layer: {
        ...LAYER,
        description: 'The pixel layer to paint, by name. Default: the selected layer.',
      },
      points: {
        ...STROKE_POINTS,
        description: 'The stroke’s path: [[x, y], ...] in document pixels, at least two.',
      },
      handles: HANDLES,
      closed: {
        type: 'boolean',
        description: 'Join the last point back to the first. Default false.',
      },
      size_px: {
        type: 'integer',
        minimum: 1,
        maximum: 5000,
        description: 'The brush diameter in pixels, 1-5000.',
      },
      color: { ...COLOR, description: 'The paint color, as "#rrggbb". Default: the current one.' },
      hardness: {
        type: 'number',
        minimum: 0,
        maximum: 100,
        description: 'Brush edge hardness in percent, 0-100. Default: the current brush’s.',
      },
      opacity: { ...OPACITY, minimum: 1, description: 'Stroke opacity in percent, 1-100.' },
      flow: {
        type: 'number',
        minimum: 1,
        maximum: 100,
        description: 'How much paint each step lays down, in percent, 1-100.',
      },
      jitter_px: {
        type: 'number',
        minimum: 0,
        maximum: 50,
        description:
          'Shift each inner point by up to this many pixels, the same way every time. Default 0.',
      },
      in_place: {
        type: 'boolean',
        description: 'Paint on layer itself instead of a copy. Default false.',
      },
      brush: {
        type: 'string',
        description:
          'A brush preset by name, like "Soft Round" or one you loaded in Photoshop. Its hardness, opacity and flow load first, then size_px, hardness, opacity and flow override them.',
      },
    },
  },
  scope: 'document',
  activity: 'mutate',
  replaces: ['ps_apply_brush_stroke', 'ps_stroke_face_contour'],
});

export const TEXT_FAMILY_VERBS: VerbSpec[] = [text, shape, path, guides, paint];
