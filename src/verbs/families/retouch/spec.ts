/**
 * The retouch verbs (Editing family): repair part of a photo from
 * its own pixels, and find the things in it. Each verb is written by hand in the new form
 * (define.ts); the contract test runs every example through every editor that binds it.
 */
import { defineVerb } from '../../define.js';
import type { VerbSpec } from '../../types.js';
import { LAYER, POINTS, REGION } from '../fields.js';

/** One spot for spot_heal: its center and radius in document pixels. */
const SPOT = {
  type: 'object',
  properties: {
    x: { type: 'number', description: 'Center x, in document pixels.' },
    y: { type: 'number', description: 'Center y, in document pixels.' },
    radius_px: {
      type: 'number',
      minimum: 1,
      maximum: 500,
      description: 'Radius in pixels, 1-500: a little larger than the spot.',
    },
  },
  required: ['x', 'y', 'radius_px'],
  additionalProperties: false,
} as const;

const AREA = ['region'] as const;
/** An object by name instead of a region: the finder locates it, around sets what is replaced. */
const TARGET = ['object', 'around'] as const;
const SLIDERS = ['structure', 'color_amount'] as const;
const FILL_BLENDS = [
  'normal',
  'multiply',
  'screen',
  'overlay',
  'soft_light',
  'hard_light',
  'darken',
  'lighten',
  'difference',
  'color_burn',
  'color_dodge',
  'linear_burn',
  'linear_dodge',
] as const;
const TUNING = ['smoothing', 'sample_all_layers', 'respect_transparency'] as const;
const BRUSH = [
  'points',
  'offset_px',
  'size_px',
  'hardness_pct',
  'opacity',
  'flow',
  'brush',
] as const;

export const retouch = defineVerb({
  name: 'retouch',
  guide: {
    notes: [
      'fill, patch and move work on region, or on the selection when region is left out; given both, only where they overlap. heal, clone and spot_heal paint where you say; Photoshop and PhotoCraft confine them to the selection, and GIMP refuses them while something is selected.',
      'To remove a thing by name, give object instead of a region: fill finds it and replaces it, and the selection is put back afterwards. around=box replaces its whole box, which also takes its shadow, reflection and blur; around=outline replaces only the thing, for when its box covers something to keep (a person beside another, a spoon across a cup). auto (the default) picks box unless another found object overlaps it; pass around=outline for a sharp object on busy ground, where a box fill would invent texture.',
      'Each op paints a copy of the layer unless in_place is true, and in PhotoCraft further repairs of that layer go on the same copy, so layer op=set can fade the repair with opacity. Check it with preview and a region at full size: a repair that looks clean small can be wrong up close.',
    ],
    ops: {
      generative_remove: {
        notes: [
          'For a big object on a busy background that fill smears. It renders in Adobe’s cloud and spends Adobe Firefly credits from the person’s Adobe account, so it asks the person every time; try fill first.',
        ],
      },
    },
  },
  family: 'editing',
  title: 'Retouch',
  what: 'Repair part of a photo from its own pixels: fill an area from its surroundings, patch it from a clean area nearby, move something and fill the hole, or heal and clone along a brush stroke.',
  when: 'For wires, spots, blemishes, dust or small objects. Each op paints a copy of the layer unless in_place is true. The answer shows the place repaired; preview a region for a closer look.',
  opField: 'op',
  common: ['layer', 'in_place'],
  ops: [
    {
      name: 'fill',
      consistency: 'intent',
      summary:
        'Content-aware fill: replace the area, or the thing object names, with texture made from its surroundings.',
      fields: [
        ...AREA,
        ...TARGET,
        'color_adaptation',
        'rotate',
        'scale',
        'mirror',
        'opacity',
        'blend_mode',
      ],
      example: { op: 'fill', region: { x: 1210, y: 380, width: 90, height: 140 } },
    },
    {
      name: 'generative_remove',
      consistency: 'intent',
      summary:
        'Photoshop’s generative Remove: rebuild the area, or the object, with Adobe’s generative AI. Spends Adobe Firefly credits and asks the person first, every time; use fill first.',
      fields: [...AREA, ...TARGET, 'confirm_adobe_credits'],
      example: { op: 'generative_remove', object: { label: 'car' } },
    },
    {
      name: 'patch',
      consistency: 'intent',
      summary: 'Replace the area with the clean pixels offset_px away, blended into its edges.',
      fields: [...AREA, 'offset_px', ...SLIDERS, ...TUNING, 'use_source'],
      requires: ['offset_px'],
      example: {
        op: 'patch',
        region: { x: 640, y: 410, width: 60, height: 40 },
        offset_px: [-90, 0],
      },
    },
    {
      name: 'move',
      consistency: 'intent',
      summary: 'Move what is in the area by offset_px and fill the hole it leaves.',
      fields: [...AREA, 'offset_px', ...SLIDERS, ...TUNING, 'reshuffle'],
      requires: ['offset_px'],
      example: {
        op: 'move',
        region: { x: 300, y: 520, width: 180, height: 260 },
        offset_px: [240, 0],
      },
    },
    {
      name: 'heal',
      consistency: 'intent',
      summary:
        'Paint a healing stroke along points that blends in texture from offset_px away: blemishes, dust, scratches.',
      fields: [...BRUSH],
      requires: ['points', 'offset_px'],
      example: {
        op: 'heal',
        points: [
          [812, 455],
          [840, 470],
        ],
        offset_px: [0, -30],
        size_px: 24,
      },
    },
    {
      name: 'clone',
      consistency: 'intent',
      summary:
        'Paint a stroke along points that copies the pixels offset_px away exactly, for edges and patterns healing would smear.',
      fields: [...BRUSH, 'source_layer'],
      requires: ['points', 'offset_px'],
      example: {
        op: 'clone',
        points: [
          [100, 900],
          [260, 900],
        ],
        offset_px: [0, -40],
        size_px: 30,
      },
    },
    {
      name: 'spot_heal',
      consistency: 'intent',
      summary: 'Heal round spots, each from a matching source nearby.',
      fields: ['spots'],
      requires: ['spots'],
      example: {
        op: 'spot_heal',
        spots: [
          { x: 512, y: 300, radius_px: 8 },
          { x: 590, y: 342, radius_px: 6 },
        ],
      },
    },
  ],
  input: {
    type: 'object',
    properties: {
      op: { type: 'string', description: 'What to do. One per call.' },
      layer: {
        ...LAYER,
        description: 'The pixel layer to repair, by name. Default: the selected layer.',
      },
      in_place: {
        type: 'boolean',
        description:
          'Paint the layer itself, not a copy; a smart object gets a copy all the same. Default false. GIMP needs it for a layer below 100% opacity, not in normal mode, or with a mask.',
      },
      region: {
        ...REGION,
        description:
          'The rectangle to repair, in document pixels: all of it is replaced. For a thing with a common name, give object instead.',
      },
      object: {
        type: 'object',
        description:
          'fill, generative_remove: the thing to remove, by name, in place of region or the selection.',
        properties: {
          label: {
            type: 'string',
            description:
              'A common object, like person, car, bottle or chair. find_objects lists what is in the photo.',
          },
          which: {
            type: 'string',
            description:
              'Which one when several match: best (the surest, default), leftmost, rightmost, topmost, bottommost, largest, smallest, an index from the left ("0" is leftmost), or all of them.',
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
              'The long edge the finder looks at, 256-4096 pixels. Larger finds smaller things. Default 1024.',
          },
        },
        required: ['label'],
        additionalProperties: false,
      },
      around: {
        type: 'string',
        enum: ['auto', 'box', 'outline'],
        description:
          'With object: box replaces its whole box, so its shadow, reflection and soft edges go too; outline only the thing itself, a little grown. Default auto, which picks for the photo.',
      },
      confirm_adobe_credits: {
        type: 'boolean',
        description:
          'generative_remove: only for apps that can’t show the approval question: true after the person said yes in the chat to spending the Adobe Firefly credits.',
      },
      color_adaptation: {
        type: 'boolean',
        description: 'Match the fill’s color to its surroundings. Default true.',
      },
      rotate: {
        type: 'boolean',
        description: 'Let the fill sample rotated texture. Default false.',
      },
      scale: {
        type: 'boolean',
        description: 'Let the fill sample resized texture. Default false.',
      },
      mirror: {
        type: 'boolean',
        description: 'Let the fill sample mirrored texture. Default false.',
      },
      opacity: {
        type: 'integer',
        minimum: 1,
        maximum: 100,
        description: 'fill, heal, clone: how opaque it is, 1-100 percent. Default 100.',
      },
      blend_mode: {
        type: 'string',
        enum: [...FILL_BLENDS],
        description:
          'fill: default normal. multiply or darken keeps darker edges around hair; lighten helps highlights.',
      },
      smoothing: {
        type: 'integer',
        minimum: 0,
        maximum: 10,
        description: 'patch, move: smoothing of the sampled pixels, 0-10. Default 5.',
      },
      sample_all_layers: {
        type: 'boolean',
        description:
          'patch, move: sample from every visible layer, not only this one. Default false.',
      },
      respect_transparency: {
        type: 'boolean',
        description: 'patch, move: keep the layer’s transparent pixels transparent. Default false.',
      },
      use_source: {
        type: 'boolean',
        description:
          'patch: true (default) repairs the area; false sets the Patch tool to Destination.',
      },
      reshuffle: {
        type: 'boolean',
        description:
          'move: false keeps the moved content whole. Default true: Photoshop may recompose it.',
      },
      offset_px: {
        type: 'array',
        items: { type: 'number' },
        minItems: 2,
        maxItems: 2,
        description:
          '[dx, dy] in pixels, right and down. For move, how far the content goes; otherwise, where the clean pixels are, from the area or the stroke.',
      },
      structure: {
        type: 'integer',
        minimum: 1,
        maximum: 7,
        description:
          'How strictly the result keeps the shape of the sampled pixels, 1 loose to 7 strict. Default 5 for patch, 4 for move.',
      },
      color_amount: {
        type: 'integer',
        minimum: 0,
        maximum: 10,
        description:
          'How much the color blends into the surroundings, 0 none to 10 most. Default 5.',
      },
      points: {
        ...POINTS,
        minItems: 1,
        maxItems: 500,
        description:
          'The stroke as [[x, y], ...] in document pixels, 1-500 points, all on the layer.',
      },
      size_px: {
        type: 'number',
        minimum: 1,
        maximum: 1000,
        description: 'Brush diameter in pixels, 1-1000. Default 20.',
      },
      flow: {
        type: 'number',
        minimum: 1,
        maximum: 100,
        description: 'heal, clone: how much paint each step lays down, 1-100 percent (Photoshop).',
      },
      brush: {
        type: 'string',
        description: 'heal, clone: a brush preset by name, like "Soft Round" (Photoshop).',
      },
      source_layer: {
        type: 'string',
        description:
          'clone: sample this pixel layer, by name, instead of the painted one (GIMP, PhotoCraft). The sampled spot and the stroke must lie inside it.',
      },
      hardness_pct: {
        type: 'number',
        minimum: 0,
        maximum: 100,
        description:
          'Brush edge hardness in percent, 0 soft to 100 hard. Default: the editor’s own.',
      },
      spots: {
        type: 'array',
        items: SPOT,
        minItems: 1,
        maxItems: 50,
        description: 'The spots to heal, 1-50, each {x, y, radius_px} in document pixels.',
      },
    },
  },
  scope: 'document',
  activity: 'mutate',
  replaces: [
    'ps_retouch',
    'gimp_retouch',
    'ps_portrait_touchup',
    'ps_edit_object',
    'ps_generative_remove',
  ],
});

export const findObjects = defineVerb({
  name: 'find_objects',
  family: 'editing',
  title: 'Find objects',
  what: 'Find faces and everyday objects (person, dog, car, chair and 76 more kinds; not sky or scenery) and give each one’s box in document pixels.',
  when: 'Pass a box as region to select mode=object, or to crop, instead of reading coordinates off a preview. It finds faces that look toward the camera. Read-only; computed ⟦desktop|on this computer⟧⟦hosted|on the server⟧. read_scene adds the horizon and the tonal zones.',
  ops: [
    {
      name: 'default',
      consistency: 'n/a',
      summary: 'kind or label narrows it.',
      fields: [
        'kind',
        'label',
        'min_confidence',
        'min_face_confidence',
        'min_object_confidence',
        'max_px',
        'max_objects',
        'show_boxes',
      ],
      example: { kind: 'objects', label: 'dog' },
    },
  ],
  input: {
    type: 'object',
    properties: {
      kind: {
        type: 'string',
        enum: ['faces', 'objects', 'both'],
        description: 'What to find. Default both.',
      },
      label: {
        type: 'string',
        description: 'Keep only objects with this label, like "person" or "dog".',
      },
      min_confidence: {
        type: 'number',
        minimum: 0,
        maximum: 1,
        description:
          'Drop finds below this confidence, 0-1. Default 0.7 for faces, 0.4 for objects.',
      },
      min_face_confidence: {
        type: 'number',
        minimum: 0,
        maximum: 1,
        description: 'Drop faces below this confidence, 0-1. Default 0.7. Not with min_confidence.',
      },
      min_object_confidence: {
        type: 'number',
        minimum: 0,
        maximum: 1,
        description:
          'Drop objects below this confidence, 0-1. Default 0.4. Not with min_confidence.',
      },
      max_px: {
        type: 'integer',
        minimum: 256,
        maximum: 4096,
        description:
          'The long edge it looks at, 256-4096 pixels. Smaller is faster; boxes come back in document pixels either way. Default 1024.',
      },
      max_objects: {
        type: 'integer',
        minimum: 1,
        maximum: 300,
        description: 'At most this many objects, the most confident first, 1-300. Default 50.',
      },
      show_boxes: {
        type: 'boolean',
        description:
          'Also return a preview with faces outlined in cyan and objects in magenta. Default false.',
      },
    },
  },
  scope: 'document',
  readOnly: true,
  activity: 'read',
  replaces: ['ps_detect', 'ps_resolve_placement', 'ps_detect_landmarks'],
});

export const RETOUCH_FAMILY_VERBS: VerbSpec[] = [retouch, findObjects];

/** Why a copy was painted when the call said in_place. */
export const smartNote = (name: string | undefined): string =>
  name === undefined
    ? ''
    : ` "${name}" is a smart object, which has no pixels of its own to paint on: it is as it was, under the copy.`;
