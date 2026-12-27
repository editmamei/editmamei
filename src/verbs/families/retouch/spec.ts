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
  when: 'Use it to remove wires, spots, blemishes, dust or small objects. Each op paints a copy of the layer unless in_place is true. Check the repair with preview at full size.',
  opField: 'op',
  common: ['layer', 'in_place'],
  ops: [
    {
      name: 'fill',
      consistency: 'intent',
      summary:
        'Content-aware fill: replace the area with texture made from its surroundings, to remove wires, spots or objects. object names a thing to remove instead of an area, and around sets how much of it goes. color_adaptation, rotate, scale and mirror widen what it may sample; opacity and blend_mode set how it sits.',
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
        'Photoshop’s generative Remove: rebuild the area, or the object, with Adobe’s generative AI. Spends Adobe Firefly credits and asks the person first, every time; use fill first. confirm_adobe_credits is only for apps that can’t show the question.',
      fields: [...AREA, ...TARGET, 'confirm_adobe_credits'],
      example: { op: 'generative_remove', object: { label: 'car' } },
    },
    {
      name: 'patch',
      consistency: 'intent',
      summary:
        'Replace the area with the clean pixels offset_px away, blended into its edges (a content-aware patch). structure and color_amount set how closely it keeps their shape and color.',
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
      summary:
        'Move what is in the area by offset_px and fill the hole it leaves (content-aware move). structure and color_amount as for patch.',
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
        'Paint a healing stroke along points that samples texture offset_px away and blends it into its surroundings: blemishes, dust, scratches. size_px and hardness_pct shape the brush.',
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
        'Paint a stroke along points that copies the pixels offset_px away exactly, for edges and patterns healing would smear; source_layer samples another layer (GIMP, PhotoCraft).',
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
      summary:
        'Heal round spots, each from a nearby source picked to match its surroundings. spots gives each center and radius_px.',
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
          'Paint the layer itself instead of a copy above it; a smart object gets a copy all the same. Default false. GIMP needs it for a layer below 100% opacity, not in normal mode, or with a mask.',
      },
      region: {
        ...REGION,
        description:
          'The rectangle to repair, in document pixels: all of it is replaced. For a thing the finder knows, give object instead. With a selection too, only their overlap is repaired.',
      },
      object: {
        type: 'object',
        description:
          'fill, generative_remove: the thing to remove, by name, in place of region or the selection. The object finder locates it.',
        properties: {
          label: {
            type: 'string',
            description:
              'A common object name the finder knows, like person, car, bottle or chair. find_objects lists what is in the photo.',
          },
          which: {
            type: 'string',
            description:
              'Which one when several match: best (the surest, default), leftmost, rightmost, topmost, bottommost, largest, smallest, a left-to-right index ("0" is leftmost), or all of them.',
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
      around: {
        type: 'string',
        enum: ['auto', 'box', 'outline'],
        description:
          'With object: box replaces its whole box, so its shadow, reflection and soft edges go too; outline replaces only the thing itself, a little grown, and keeps what else is in the box. auto picks for the photo. Default auto.',
      },
      confirm_adobe_credits: {
        type: 'boolean',
        description:
          'generative_remove: only for apps that can’t show the approval question. true after the person said yes in the chat to spending the Adobe Firefly credits. Default false.',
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
          'fill: the fill’s blend mode. Default normal. multiply or darken keeps darker edges around hair; lighten helps highlights.',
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
          'patch: true (default) repairs the area. false inverts to destination-mode patching, Photoshop’s Patch tool setting.',
      },
      reshuffle: {
        type: 'boolean',
        description:
          'move: let Photoshop recompose the moved content from non-contiguous pixels; false keeps it whole. Default true.',
      },
      offset_px: {
        type: 'array',
        items: { type: 'number' },
        minItems: 2,
        maxItems: 2,
        description:
          '[dx, dy] in pixels, positive x to the right and positive y down. For move, how far the content goes; otherwise, where the clean pixels to sample are, from the area or the stroke.',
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
        description:
          'heal, clone: a brush preset by name, like "Soft Round" (Photoshop). size_px, hardness_pct, opacity and flow override it.',
      },
      source_layer: {
        type: 'string',
        description:
          'clone: sample from this pixel layer, by name, instead of the one being painted. The sampled spot and the stroke must lie inside it. Photoshop samples the layer it paints.',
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
  when: 'Use it to aim an edit at a thing instead of reading coordinates off a preview: pass a box as region to select mode=object, or to crop. It finds faces that look toward the camera. Read-only; computed ⟦desktop|on this computer⟧⟦hosted|on the server⟧. read_scene adds the horizon and the tonal zones.',
  ops: [
    {
      name: 'default',
      consistency: 'n/a',
      summary:
        'kind narrows it to faces or objects; label keeps one kind of object; min_confidence drops weak finds (min_face_confidence and min_object_confidence set the two kinds apart); max_px sizes the image it looks at; show_boxes adds a preview with the boxes drawn.',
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
          'The long edge, in pixels, of the image it looks at, 256-4096. Smaller is faster; boxes come back in full document pixels either way. Default 1024.',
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
