/**
 * The layers family (v2 design, section 4): layer styles, smart objects, moving and reshaping a
 * layer, placing an image as a layer, and Photoshop's channel blends. Each verb is written by
 * hand in the new form (define.ts). warp_layer, the family's Pro verb, is defined on its own.
 */
import { defineVerb } from '../../define.js';
import type { VerbSpec } from '../../types.js';
import { COLOR, FILE_PATH, LAYER, OPACITY, POINT, REGION } from '../fields.js';
import { ANCHOR } from './fields.js';

export const LAYER_STYLES = [
  'drop_shadow',
  'inner_shadow',
  'outer_glow',
  'inner_glow',
  'stroke',
  'color_overlay',
] as const;

/** The style fields, and the styles each one applies to. */
export const STYLE_FIELDS: Record<string, readonly string[]> = {
  color: LAYER_STYLES,
  opacity: LAYER_STYLES,
  size_px: ['drop_shadow', 'inner_shadow', 'outer_glow', 'inner_glow', 'stroke'],
  spread_percent: ['drop_shadow', 'inner_shadow', 'outer_glow', 'inner_glow'],
  angle_degrees: ['drop_shadow', 'inner_shadow'],
  distance_px: ['drop_shadow', 'inner_shadow'],
  position: ['stroke'],
};

const STYLE_SETTINGS = Object.keys(STYLE_FIELDS);

export const layerStyle = defineVerb({
  name: 'layer_style',
  family: 'editing',
  title: 'Layer styles',
  what: 'Add, change or remove layer styles: drop and inner shadows, outer and inner glows, a stroke and a color overlay. Styles stay editable, and every other style on the layer is kept.',
  when: 'For depth on text and cut-outs, a border, or a flat color. A layer has one of each style: add on a style it already has replaces that one.',
  opField: 'op',
  common: ['layer'],
  ops: [
    {
      name: 'add',
      consistency: 'exact',
      summary:
        'Add style to layer with its settings; settings left out take the style\u2019s defaults.',
      fields: ['style', ...STYLE_SETTINGS],
      requires: ['style'],
      example: {
        op: 'add',
        layer: 'Title',
        style: 'drop_shadow',
        distance_px: 8,
        size_px: 12,
        opacity: 40,
      },
    },
    {
      name: 'set',
      consistency: 'exact',
      summary: 'Change only the settings given on a style layer already has.',
      fields: ['style', ...STYLE_SETTINGS],
      requires: ['style'],
      example: { op: 'set', layer: 'Title', style: 'drop_shadow', opacity: 60 },
    },
    {
      name: 'remove',
      consistency: 'exact',
      summary: 'Remove one style from layer, keeping the others.',
      fields: ['style'],
      requires: ['style'],
      example: { op: 'remove', layer: 'Title', style: 'stroke' },
    },
    {
      name: 'clear',
      consistency: 'exact',
      summary: 'Remove every style from layer.',
      fields: [],
      example: { op: 'clear', layer: 'Title' },
    },
    {
      name: 'list',
      consistency: 'n/a',
      summary: 'The styles on layer and their settings. Read-only.',
      fields: [],
      example: { op: 'list', layer: 'Title' },
    },
  ],
  input: {
    type: 'object',
    properties: {
      op: { type: 'string', description: 'What to do. One per call.' },
      layer: { ...LAYER, description: 'The layer, by name. Default: the selected layer.' },
      style: {
        type: 'string',
        enum: LAYER_STYLES,
        description:
          'drop_shadow and inner_shadow (multiply), outer_glow and inner_glow (screen), stroke (an outline), color_overlay (a flat color over the layer).',
      },
      color: {
        ...COLOR,
        description:
          'The style\u2019s color, "#rrggbb". Default black, white for outer_glow and inner_glow.',
      },
      opacity: {
        ...OPACITY,
        description: 'Opacity in percent, 0-100. Default 50, 100 for stroke and color_overlay.',
      },
      size_px: {
        type: 'number',
        minimum: 0,
        maximum: 250,
        description:
          'The blur size of a shadow or glow, or the width of stroke, in pixels, 0-250. Default 12, 3 for stroke.',
      },
      spread_percent: {
        type: 'number',
        minimum: 0,
        maximum: 100,
        description: 'How solid a shadow or glow is before it fades, 0-100 percent. Default 0.',
      },
      angle_degrees: {
        type: 'number',
        minimum: -360,
        maximum: 360,
        description:
          'Where the light comes from, in degrees: 90 is from above, so a drop shadow falls below. Default 90.',
      },
      distance_px: {
        type: 'number',
        minimum: 0,
        maximum: 30000,
        description: 'How far a shadow is offset, in pixels. Default 8.',
      },
      position: {
        type: 'string',
        enum: ['outside', 'inside', 'center'],
        description: 'Where stroke sits on the layer\u2019s edge. Default outside.',
      },
    },
  },
  scope: 'document',
  activity: 'mutate',
  replaces: ['ps_add_layer_style'],
});

export const smartObject = defineVerb({
  name: 'smart_object',
  family: 'editing',
  title: 'Smart objects',
  what: 'Wrap a layer in a smart object, so filters added to it later stay editable and scaling it never loses detail.',
  when: 'Before a filter that should stay editable, or before scaling a layer down and back up.',
  opField: 'op',
  common: ['layer'],
  ops: [
    {
      name: 'convert',
      consistency: 'exact',
      summary: 'Turn layer into a smart object, in place.',
      fields: [],
      example: { op: 'convert', layer: 'Background' },
    },
    {
      name: 'copy',
      consistency: 'exact',
      summary:
        'A new smart object copied from the smart object layer, with contents of its own: editing one leaves the other alone.',
      fields: [],
      example: { op: 'copy', layer: 'Logo' },
    },
  ],
  input: {
    type: 'object',
    properties: {
      op: { type: 'string', description: 'What to do. One per call.' },
      layer: { ...LAYER, description: 'The layer, by name. Default: the selected layer.' },
    },
  },
  scope: 'document',
  activity: 'mutate',
  replaces: ['ps_convert_to_smart_object'],
});

export const transformLayer = defineVerb({
  name: 'transform_layer',
  family: 'editing',
  title: 'Move, scale or reshape a layer',
  what: 'Move, scale, fit, rotate, flip, skew or distort one whole layer, in document pixels, percent and degrees. The rest of the document is unchanged.',
  when: 'It changes one layer; the whole image turns or flips with its own verb. anchor names the point that stays put (or, for move, the point that lands on to).',
  opField: 'op',
  common: ['layer'],
  ops: [
    {
      name: 'move',
      consistency: 'exact',
      summary:
        'to puts the anchor point of layer at a document point (default anchor top_left); by shifts it by [dx, dy] instead.',
      fields: ['to', 'by', 'anchor'],
      example: { op: 'move', layer: 'Logo', to: [1800, 200], anchor: 'center' },
    },
    {
      name: 'scale',
      consistency: 'exact',
      summary:
        'percent scales evenly; width_percent and height_percent stretch one way. The anchor point stays put (default center).',
      fields: ['percent', 'width_percent', 'height_percent', 'anchor', 'interpolation'],
      example: { op: 'scale', layer: 'Logo', percent: 50 },
    },
    {
      name: 'fit',
      consistency: 'exact',
      summary:
        'Scale layer evenly to fit inside region and center it there (default region: the whole canvas); cover fills region instead, letting the rest hang outside.',
      fields: ['region', 'cover', 'interpolation'],
      example: { op: 'fit', layer: 'Photo', region: { x: 100, y: 100, width: 800, height: 600 } },
    },
    {
      name: 'rotate',
      consistency: 'exact',
      summary: 'Turn layer by angle_degrees, clockwise, around the anchor point (default center).',
      fields: ['angle_degrees', 'anchor', 'interpolation'],
      requires: ['angle_degrees'],
      example: { op: 'rotate', layer: 'Logo', angle_degrees: 15 },
    },
    {
      name: 'flip',
      consistency: 'exact',
      summary: 'Mirror layer in direction, around the anchor point (default center).',
      fields: ['direction', 'anchor'],
      requires: ['direction'],
      example: { op: 'flip', layer: 'Logo', direction: 'horizontal' },
    },
    {
      name: 'skew',
      consistency: 'exact',
      summary:
        'Slant layer: horizontal_degrees moves the top edge right, vertical_degrees moves the left edge down. The anchor point stays put (default center).',
      fields: ['horizontal_degrees', 'vertical_degrees', 'anchor', 'interpolation'],
      example: { op: 'skew', layer: 'Logo', horizontal_degrees: 10 },
    },
    {
      name: 'free',
      consistency: 'exact',
      namedOnly: true,
      summary:
        'Scale, rotate and move layer in one step, like Free Transform: percent (or width_percent and height_percent), angle_degrees clockwise and by [dx, dy], around the anchor point (default center). One undo step.',
      fields: [
        'percent',
        'width_percent',
        'height_percent',
        'angle_degrees',
        'by',
        'anchor',
        'interpolation',
      ],
      example: { op: 'free', layer: 'Logo', percent: 80, angle_degrees: -12, by: [40, 0] },
    },
    {
      name: 'distort',
      consistency: 'exact',
      summary:
        'Pull the four corners of layer to corners, in document pixels: top-left, top-right, bottom-right, bottom-left. Pins a picture onto a sign or a wall; check a preview and nudge the corners.',
      fields: ['corners', 'from_selection', 'interpolation'],
      example: {
        op: 'distort',
        layer: 'Poster',
        corners: [
          [410, 220],
          [900, 260],
          [880, 940],
          [400, 900],
        ],
      },
    },
  ],
  input: {
    type: 'object',
    properties: {
      op: { type: 'string', description: 'What to do. One per call.' },
      layer: { ...LAYER, description: 'The layer, by name. Default: the selected layer.' },
      to: { ...POINT, description: 'Where the anchor point goes: [x, y] in document pixels.' },
      by: {
        ...POINT,
        description: 'How far to shift the layer: [dx, dy] in pixels; negative is left or up.',
      },
      anchor: {
        ...ANCHOR,
        description:
          'The point of the layer\u2019s box that stays put, or that move puts on to. Default center, top_left for move.',
      },
      percent: {
        type: 'number',
        minimum: 1,
        maximum: 10000,
        description: 'Scale evenly, in percent, 1-10000: 50 halves it.',
      },
      width_percent: {
        type: 'number',
        minimum: 1,
        maximum: 10000,
        description: 'Scale the width, in percent, 1-10000. Default: percent, or 100.',
      },
      height_percent: {
        type: 'number',
        minimum: 1,
        maximum: 10000,
        description: 'Scale the height, in percent, 1-10000. Default: percent, or 100.',
      },
      region: {
        ...REGION,
        description: 'The box to fit into, in document pixels. Default: the whole canvas.',
      },
      cover: {
        type: 'boolean',
        description: 'Fill region completely instead of fitting inside it. Default false.',
      },
      angle_degrees: {
        type: 'number',
        minimum: -360,
        maximum: 360,
        description: 'Degrees clockwise, -360 to 360; negative turns counterclockwise.',
      },
      direction: {
        type: 'string',
        enum: ['horizontal', 'vertical'],
        description: 'horizontal mirrors left and right; vertical mirrors top and bottom.',
      },
      horizontal_degrees: {
        type: 'number',
        minimum: -89,
        maximum: 89,
        description: 'Horizontal slant, -89 to 89 degrees.',
      },
      vertical_degrees: {
        type: 'number',
        minimum: -89,
        maximum: 89,
        description: 'Vertical slant, -89 to 89 degrees.',
      },
      corners: {
        type: 'array',
        description:
          'Four [x, y] points in document pixels: top-left, top-right, bottom-right, bottom-left.',
        items: POINT,
        minItems: 4,
        maxItems: 4,
      },
      from_selection: {
        type: 'boolean',
        description:
          'distort, Photoshop: take the four corners from the selection’s outline, in place of corners: select the sign or screen (select mode=object), then distort the layer onto it. The selection stays. Default false.',
      },
      interpolation: {
        type: 'string',
        enum: ['none', 'linear', 'cubic', 'nohalo', 'lohalo'],
        description:
          'How pixels are resampled when the layer is scaled, fitted, turned, skewed or distorted. none keeps hard pixel edges (pixel art); linear is fast and soft; cubic is the smooth default; nohalo and lohalo are the sharpest for enlarging (GIMP). Photoshop takes none, linear and cubic.',
      },
    },
  },
  scope: 'document',
  activity: 'mutate',
  replaces: ['ps_transform_layer', 'gimp_transform_layer'],
});

export const placeImage = defineVerb({
  name: 'place_image',
  family: 'editing',
  title: 'Place an image',
  what: 'Add an image to the document as a new layer above the selected one: a smart object in Photoshop, so it scales without losing detail.',
  when: 'For a logo, a texture or a second photo. Use open_photo to edit the file on its own.',
  opField: 'op',
  defaultOp: 'file',
  ops: [
    {
      name: 'file',
      consistency: 'exact',
      summary:
        'file_path is required; at is where its top-left corner goes (default [0, 0]); width_px or height_px alone sizes it evenly, both together stretch it to that box, scale_percent sizes it evenly by percent; name names the new layer; group puts it inside that group, at its top.',
      fields: ['file_path', 'at', 'width_px', 'height_px', 'scale_percent', 'name', 'group'],
      requires: ['file_path'],
      example: {
        op: 'file',
        file_path: '⟦desktop|C:/Photos/⟧logo.png',
        at: [40, 40],
        scale_percent: 50,
        name: 'Logo',
      },
    },
    {
      name: 'cut_out',
      consistency: 'intent',
      instead:
        'To cut a subject onto a new background, place the photo, select mode=subject, then layer_mask op=create: no exported cutout needed.',
      summary:
        '"Put this person in that photo" in one call, on the photo it goes into: label names it ("person", "dog"), or region is a box around it. The photo comes from from_document (open) or file_path, and is left as it is. Something selected in an open one is what gets cut out. Left out, size and place are worked out, and a side its own photo cuts off goes to the same edge here. at, width_px and height_px are for the visible thing. shadow true grounds a thing that stands here. It keeps a mask that can be changed later.',
      fields: [
        'label',
        'from_document',
        'file_path',
        'region',
        'at',
        'width_px',
        'height_px',
        'scale_percent',
        'shadow',
        'name',
        'group',
      ],
      requires: ['label'],
      example: { op: 'cut_out', label: 'dog', file_path: '⟦desktop|C:/Photos/⟧beach.jpg' },
    },
  ],
  input: {
    type: 'object',
    properties: {
      op: { type: 'string', description: 'What to add. Default: file.' },
      label: {
        type: 'string',
        minLength: 1,
        description:
          'cut_out: the thing in plain words, like "person" or "dog"; "subject" is the main subject of that photo.',
      },
      from_document: {
        type: 'string',
        description:
          'cut_out: the open photo to take it from, by its document id. Give this or file_path.',
      },
      region: {
        ...REGION,
        description:
          'cut_out: a box around the thing, in pixels of the photo it comes from: which one of several, or something with no common name.',
      },
      file_path: {
        ...FILE_PATH,
        description:
          '⟦desktop|The image file, as an absolute path.⟧⟦hosted|The image: "upload:<id>" as request_upload or my_photos gives it, an upload’s name, or an https:// image link.⟧',
      },
      at: {
        ...POINT,
        description:
          'Where the top-left corner of the new layer goes: [x, y] in document pixels. Default [0, 0].',
      },
      width_px: {
        type: 'number',
        minimum: 1,
        maximum: 300000,
        description:
          'Scale it to this width in pixels: evenly when alone, stretched to a width by height box with height_px.',
      },
      height_px: {
        type: 'number',
        minimum: 1,
        maximum: 300000,
        description:
          'Scale it to this height in pixels: evenly when alone, stretched to a width by height box with width_px.',
      },
      scale_percent: {
        type: 'number',
        minimum: 1,
        maximum: 1000,
        description: 'Scale it evenly, in percent of its own size, 1-1000.',
      },
      shadow: {
        type: 'boolean',
        description:
          'cut_out: true puts a soft shadow on the ground under it, for a person, a car or a bottle that stands in this photo. Default false.',
      },
      name: { type: 'string', description: 'A name for the new layer. Default: the file\u2019s.' },
      group: {
        type: 'string',
        minLength: 1,
        description:
          'The name of a group layer: the new layer goes inside it, at its top. Default: not in a group.',
      },
    },
  },
  scope: 'document',
  activity: 'mutate',
  replaces: ['ps_place_image', 'gimp_place_image', 'gimp_cut_out'],
});

/** Photoshop's Apply Image and Calculations modes, in the shared blend mode names. */
export const CHANNEL_BLENDS = [
  'normal',
  'multiply',
  'screen',
  'overlay',
  'darken',
  'lighten',
  'soft_light',
  'hard_light',
  'difference',
  'exclusion',
  'subtract',
  'linear_dodge',
] as const;

export const applyImage = defineVerb({
  name: 'apply_image',
  family: 'editing',
  title: 'Apply image and calculations',
  what: 'Blend one channel of a layer, or of everything visible, into a layer (apply) or with a second channel into a new saved selection (calculations). Photoshop\u2019s Apply Image and Calculations.',
  when: 'For luminosity blends, rejoining a frequency separation, or a mask built from channel math. apply bakes into pixels, so it works on a copy of layer unless in_place is true.',
  opField: 'op',
  ops: [
    {
      name: 'apply',
      consistency: 'exact',
      summary:
        'Blend channel of source into layer with blend_mode and opacity, confined to the selection if there is one. The result is a new copy of layer, unless in_place.',
      fields: ['layer', 'source', 'channel', 'selection_name', 'blend_mode', 'opacity', 'in_place'],
      requires: ['blend_mode'],
      example: {
        op: 'apply',
        layer: 'Background',
        source: 'merged',
        channel: 'green',
        blend_mode: 'overlay',
        opacity: 50,
      },
    },
    {
      name: 'calculations',
      consistency: 'exact',
      summary:
        'Blend channel of source with channel2 of source2 into a new saved selection named name, for saved_selection op=load or layer_mask.',
      fields: [
        'source',
        'channel',
        'selection_name',
        'source2',
        'channel2',
        'selection_name2',
        'blend_mode',
        'opacity',
        'name',
      ],
      requires: ['blend_mode'],
      example: {
        op: 'calculations',
        channel: 'red',
        channel2: 'blue',
        blend_mode: 'difference',
        name: 'Edges',
      },
    },
  ],
  input: {
    type: 'object',
    properties: {
      op: { type: 'string', description: 'What to do. One per call.' },
      layer: {
        ...LAYER,
        description: 'The layer blended into, by name. Default: the selected layer.',
      },
      source: {
        type: 'string',
        description:
          'The layer to read, by name, or "merged" for everything visible (the default).',
      },
      channel: {
        type: 'string',
        enum: ['rgb', 'red', 'green', 'blue', 'saved'],
        description:
          'Which channel of source: rgb (all three, apply only), red, green, blue, or saved (the saved selection selection_name). Default rgb for apply, red for calculations.',
      },
      selection_name: {
        type: 'string',
        description: 'The saved selection to read when channel is saved.',
      },
      source2: {
        type: 'string',
        description: 'The second layer to read, by name, or "merged" (the default).',
      },
      channel2: {
        type: 'string',
        enum: ['red', 'green', 'blue', 'saved'],
        description: 'Which channel of source2. Default red.',
      },
      selection_name2: {
        type: 'string',
        description: 'The saved selection to read when channel2 is saved.',
      },
      blend_mode: {
        type: 'string',
        enum: CHANNEL_BLENDS,
        description: 'How the channels combine; linear_dodge adds them.',
      },
      opacity: { ...OPACITY, description: 'Strength in percent, 0-100. Default 100.' },
      in_place: {
        type: 'boolean',
        description: 'Blend into layer itself instead of a new copy of it. Default false.',
      },
      name: {
        type: 'string',
        description: 'A name for the new saved selection. Default: the name the editor gives it.',
      },
    },
  },
  scope: 'document',
  activity: 'mutate',
  replaces: ['ps_apply_image', 'ps_calculations'],
});

export const LAYERS_FAMILY_VERBS: VerbSpec[] = [
  layerStyle,
  smartObject,
  transformLayer,
  placeImage,
  applyImage,
];
