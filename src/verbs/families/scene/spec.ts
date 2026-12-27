/**
 * The scene verbs (Editing family): measure the photo, relight it, replace its
 * sky. Each verb is written by hand in the new form (define.ts); the contract test runs every
 * example through every editor that binds it.
 */
import { defineVerb } from '../../define.js';
import type { VerbSpec } from '../../types.js';
import { COLOR, FILE_PATH, LAYER } from '../fields.js';

const pct = (description: string) =>
  ({ type: 'number', minimum: 0, maximum: 100, description }) as const;

/** One Relight light, placed with the panel's sliders. */
const LIGHT = {
  type: 'object',
  properties: {
    from_left_pct: pct(
      'Where the light sits across the frame, 0 far left to 100 far right. Default 50.'
    ),
    height_pct: pct('How high it sits, 0 below the subject to 100 above. Default 60.'),
    depth_pct: pct(
      'How far back it sits, 0 beside the camera (a front light) to 100 behind the subject (a rim light). Default 40.'
    ),
    intensity_pct: pct('How bright this light is, in percent. Default 50.'),
    softness_pct: pct('0 a hard light with crisp shadows, 100 a soft wrapping light. Default 40.'),
    color_kelvin: {
      type: 'number',
      minimum: 1000,
      maximum: 10000,
      description:
        'Color temperature in kelvin, 1000-10000: 2000 candle, 3200 tungsten, 5500 daylight, 7500 cool, 10000 deep blue. Default 5500.',
    },
    color: {
      ...COLOR,
      description: 'A gel color as "#rrggbb", instead of color_kelvin. Photoshop only.',
    },
  },
  additionalProperties: false,
} as const;

export const readScene = defineVerb({
  name: 'read_scene',
  family: 'editing',
  title: 'Read the scene',
  what: 'Measure the photo: the boxes of its objects and faces, where the horizon is, and how its tones split into shadows, midtones and highlights.',
  when: 'Use it before an edit that depends on where things are or how dark the photo is. Read-only; computed ⟦desktop|on this computer⟧⟦hosted|on the server⟧, in document pixels. The horizon is found only where sky meets ground in a clear step in brightness; otherwise the result says why it is missing. For boxes alone, find_objects is quicker.',
  ops: [
    {
      name: 'default',
      consistency: 'n/a',
      summary:
        'show_boxes adds a preview with the boxes and the horizon drawn; max_px sizes the image it measures; refresh measures again even when this exact image was read before.',
      fields: ['show_boxes', 'max_px', 'refresh'],
      example: {},
    },
  ],
  input: {
    type: 'object',
    properties: {
      show_boxes: {
        type: 'boolean',
        description:
          'Also return a preview with objects outlined in magenta, faces in cyan and the horizon in yellow. Default false.',
      },
      max_px: {
        type: 'integer',
        minimum: 256,
        maximum: 4096,
        description:
          'The long edge, in pixels, of the image it measures, 256-4096. Boxes and the horizon come back in full document pixels. Default 1024.',
      },
      refresh: {
        type: 'boolean',
        description:
          'Measure again even if this exact image was read before. A read is normally kept per image state. Default false.',
      },
    },
  },
  scope: 'document',
  readOnly: true,
  activity: 'read',
  replaces: ['ps_read_scene'],
});

const LIGHTING = ['lights', 'original_light_pct'] as const;

export const relight = defineVerb({
  name: 'relight',
  family: 'editing',
  title: 'Relight',
  what: 'Add light to a photo with the editor’s Relight: a warm key from the left, a rim light behind the subject, a colored gel. Photoshop takes one to three lights; PhotoCraft takes one, without a gel, read from the photo’s own tones.',
  when: 'Use it only when the person asks for Relight by name, or said yes after you offered it; for "golden hour" or "more dramatic light", edit with add_adjustment first. op=preview is free. In Photoshop op=render renders in Adobe’s cloud, spends 30 Adobe Firefly credits and asks the person first: never render again to explore, preview instead; it needs Photoshop 28 or later, signed in and online. PhotoCraft renders on this computer, free, as an editable Smart Filter. A render lights the whole layer, so it is refused while something is selected. It adds light; it can’t remove a shadow.',
  opField: 'op',
  common: ['layer'],
  ops: [
    {
      name: 'preview',
      consistency: 'intent',
      summary:
        'A free, low-resolution look at lights; nothing is kept. Photoshop takes it from its own Relight panel (Windows only); PhotoCraft renders it in a copy of the document.',
      fields: [...LIGHTING],
      requires: ['lights'],
      example: {
        op: 'preview',
        lights: [{ from_left_pct: 20, height_pct: 70, color_kelvin: 3200 }],
      },
    },
    {
      name: 'render',
      consistency: 'intent',
      summary:
        'Photoshop: render lights into a new Relight layer above layer, which stays hidden underneath; a layer that is already a Relight layer is re-rendered in place unless new_layer is true. PhotoCraft: a Relight Smart Filter on layer, re-tuned when it has one unless new_layer is true. original_light_pct lowers the photo’s own light for a studio look.',
      fields: [...LIGHTING, 'new_layer', 'confirm_adobe_credits'],
      requires: ['lights'],
      example: {
        op: 'render',
        lights: [{ from_left_pct: 15, height_pct: 65, intensity_pct: 60, color_kelvin: 3200 }],
        original_light_pct: 60,
      },
    },
  ],
  input: {
    type: 'object',
    properties: {
      op: { type: 'string', description: 'What to do. One per call.' },
      layer: {
        ...LAYER,
        description: 'The layer to relight, by name. Default: the selected layer.',
      },
      lights: {
        type: 'array',
        items: LIGHT,
        minItems: 1,
        maxItems: 3,
        description:
          'One to three lights (PhotoCraft: one), each {from_left_pct, height_pct, depth_pct, ...}.',
      },
      original_light_pct: pct(
        'How much of the photo’s own light stays, in percent. Default 80; lower is moodier.'
      ),
      new_layer: {
        type: 'boolean',
        description:
          'On a Relight layer (PhotoCraft: a layer with a Relight filter), add a new one on top instead of re-rendering it. In Photoshop it costs the same credits. Default false.',
      },
      confirm_adobe_credits: {
        type: 'boolean',
        description:
          'Only for apps that can’t show the approval question: true after the person said yes in the chat to spending the credits. Default false.',
      },
    },
  },
  scope: 'document',
  activity: 'mutate',
  replaces: ['ps_relight'],
});

export const replaceSky = defineVerb({
  name: 'replace_sky',
  family: 'editing',
  title: 'Replace the sky',
  what: 'Replace the sky with Photoshop’s Sky Replacement: a built-in sky by name, or any image file. The foreground is relit to match, and everything lands in an editable group above the photo.',
  when: 'It finds the sky itself and works on the whole image, so op=replace is refused while something is selected. If the result looks pasted on, raise harmonize_pct and foreground_light_pct. It fails on a photo with no sky it can find (indoors, closed scenes); if it fails on a clear sky, restart Photoshop, whose sky model can stop partway through a session.',
  opField: 'op',
  ops: [
    {
      name: 'replace',
      consistency: 'intent',
      summary:
        'sky names a built-in sky (default Blue Sky 001), or sky_file is any image; the other fields tune the edge and the blend.',
      fields: [
        'sky',
        'sky_file',
        'shift_edge',
        'fade_edge',
        'sky_brightness',
        'sky_warmth',
        'harmonize_pct',
        'foreground_light_pct',
        'edge_light_pct',
        'sky_name',
      ],
      example: { op: 'replace', sky_file: '⟦desktop|C:/Photos/⟧evening-sky.jpg' },
    },
    {
      name: 'list_skies',
      consistency: 'n/a',
      scope: 'none',
      summary: 'The names of the built-in skies installed with Photoshop. Changes nothing.',
      fields: [],
      example: { op: 'list_skies' },
    },
  ],
  input: {
    type: 'object',
    properties: {
      op: { type: 'string', description: 'What to do. One per call.' },
      sky: {
        type: 'string',
        description: 'A built-in sky by name, like "Blue Sky 002" or "Sunset Sky 003".',
      },
      sky_file: {
        ...FILE_PATH,
        description:
          'Any image to use as the sky, ⟦desktop|as an absolute path⟧⟦hosted|as "upload:<id>" as request_upload or my_photos gives it, an upload’s name, or an https:// image link⟧. Instead of sky.',
      },
      sky_name: {
        type: 'string',
        description:
          'A label Photoshop records on the replacement. It does not choose the sky. Default the built-in sky\u2019s name, or "Custom Sky" for sky_file.',
      },
      shift_edge: {
        type: 'number',
        minimum: -100,
        maximum: 100,
        description:
          'Moves the edge between sky and foreground, -100 to 100, when it leaves a halo or eats into the foreground. Default 0.',
      },
      fade_edge: pct('How soft that edge is, 0 a hard cut to 100. Default 50.'),
      sky_brightness: {
        type: 'number',
        minimum: -100,
        maximum: 100,
        description: 'Brightness of the new sky, -100 to 100. Default 0.',
      },
      sky_warmth: {
        type: 'number',
        minimum: -100,
        maximum: 100,
        description: 'Warms (above 0) or cools (below 0) the new sky, -100 to 100. Default 0.',
      },
      harmonize_pct: pct(
        'How strongly the foreground takes on the sky’s color, in percent. Default 35. At 0 the sky usually looks pasted on.'
      ),
      foreground_light_pct: pct(
        'How strongly the foreground is relit to match the sky, in percent. Default 78.'
      ),
      edge_light_pct: pct(
        'How strongly light wraps the foreground’s edge against the sky, in percent. Default 70.'
      ),
    },
  },
  scope: 'document',
  activity: 'mutate',
  replaces: ['ps_replace_sky'],
});

export const SCENE_FAMILY_VERBS: VerbSpec[] = [readScene, relight, replaceSky];
