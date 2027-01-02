/**
 * The automation family: run several calls in one round trip, recorded actions, and batch (one
 * recipe over many photos: a Pro verb, so each editor's code for it comes from the Pro module).
 */
import { defineVerb } from '../../define.js';

export const runSteps = defineVerb({
  name: 'run_steps',
  family: 'automation',
  title: 'Run several steps',
  what: 'Run up to 25 calls in order, in one round trip, in any connected editor.',
  when: 'For a sequence you already know. Old per-editor names still run inside steps, and the result says which verb replaces each.',
  ops: [
    {
      name: 'default',
      consistency: 'n/a',
      summary: 'steps; vars fills their placeholders; on_error says what a failing step does.',
      fields: ['steps', 'vars', 'on_error', 'return'],
      example: {
        steps: [
          { tool: 'select', args: { document: 'ps:1234', mode: 'subject' } },
          {
            tool: 'add_adjustment',
            args: { document: 'ps:1234', type: 'exposure', exposure: 0.3 },
          },
        ],
      },
    },
  ],
  input: {
    type: 'object',
    properties: {
      steps: {
        type: 'array',
        minItems: 1,
        maxItems: 25,
        description:
          'The calls, 1-25, in order. Each is {tool, args}: tool is a verb name, args its fields.',
        items: {
          type: 'object',
          properties: { tool: { type: 'string' }, args: { type: 'object' } },
          required: ['tool'],
        },
      },
      vars: {
        type: 'object',
        description:
          'Values for {name} placeholders in the steps, like ⟦desktop|{"input": "C:/photos/a.jpg", "output": "C:/out/a"}⟧⟦hosted|{"input": "upload:3", "name": "boat"}⟧.',
      },
      on_error: {
        type: 'string',
        enum: ['stop', 'continue', 'rollback'],
        description:
          'What a failing step does: stop (default), continue, or rollback (Photoshop: every step is undone, and none may open, close, export or move history).',
      },
      return: {
        type: 'string',
        enum: ['summary', 'full'],
        description: 'summary (default): one line per step. full: each step\u2019s whole result.',
      },
    },
  },
  scope: 'none',
  activity: 'meta',
  replaces: ['ps_sequence'],
});

export const actions = defineVerb({
  name: 'actions',
  family: 'automation',
  title: 'Recorded actions',
  what: 'Recorded actions (Photoshop, PhotoCraft): list them, or play one on the document.',
  when: 'Playing an action runs whatever it recorded, so it follows the same allow-code setting as scripts.',
  opField: 'op',
  ops: [
    {
      name: 'list',
      readOnly: true,
      consistency: 'n/a',
      scope: 'none',
      summary: 'Every action set and the actions in it.',
      fields: [],
      example: { op: 'list' },
    },
    {
      name: 'play',
      consistency: 'n/a',
      summary:
        'Run one action on the document: action_set_name and action_name, as list gives them.',
      fields: ['action_set_name', 'action_name'],
      requires: ['action_set_name', 'action_name'],
      example: {
        op: 'play',
        action_set_name: 'Default Actions',
        action_name: 'Vignette (selection)',
      },
    },
  ],
  input: {
    type: 'object',
    properties: {
      op: { type: 'string', description: 'What to do. One per call.' },
      action_set_name: { type: 'string', description: 'The set the action is in.' },
      action_name: { type: 'string', description: 'The action to run.' },
    },
  },
  scope: 'document',
  activity: 'mutate',
  replaces: ['ps_list_actions', 'ps_play_action'],
});

/** The recipe steps every editor's batch reads; an editor refuses by name a step it can't run. */
export const BATCH_STEP_OPS = [
  'crop_to_aspect',
  'resize',
  'convert_mode',
  'flip',
  'rotate',
] as const;

/** batch's fields, by the ops that take them. */
const BATCH_FILES = ['input_files', 'source_folder', 'recipe', 'source_aspect', 'overwrite'];
const BATCH_OUTPUT = [
  'output_folder',
  'destination_folder',
  'max_long_edge',
  'format',
  'quality',
  'raw',
  'chunk_size',
  'offset',
];

export const batch = defineVerb({
  name: 'batch',
  family: 'automation',
  title: 'Run a recipe over many files',
  what: 'Run one recipe over many photos with no call per photo: open, the recipe, export, close.',
  when: 'For the same few steps on many photos. It cannot mask, retouch or adjust each photo on its own terms.',
  opField: 'op',
  ops: [
    {
      name: 'preview',
      consistency: 'n/a',
      tier: 'pro',
      summary: 'What a run would do, touching nothing. Use it first.',
      fields: [...BATCH_FILES, ...BATCH_OUTPUT],
      example: {
        op: 'preview',
        input_files: ['⟦desktop|C:/Photos/a.jpg⟧⟦hosted|upload:3⟧'],
        recipe: [{ op: 'crop_to_aspect', aspect_width: 4, aspect_height: 5 }],
      },
    },
    {
      name: 'run',
      consistency: 'n/a',
      tier: 'pro',
      summary:
        'Works in chunks: call again with the same fields and the next offset the result gives, until it gives none.',
      fields: [...BATCH_FILES, ...BATCH_OUTPUT, 'atn_path'],
      example: {
        op: 'run',
        input_files: ['⟦desktop|C:/Photos/a.jpg⟧⟦hosted|upload:3⟧'],
        recipe: [{ op: 'resize', long_edge: 2048 }],
        format: 'jpg',
        quality: 85,
      },
    },
    {
      name: 'export_action',
      consistency: 'n/a',
      tier: 'pro',
      summary: 'Photoshop: the recipe as an action file at atn_path.',
      fields: [...BATCH_FILES, 'atn_path'],
      requires: ['recipe', 'atn_path'],
      example: {
        op: 'export_action',
        recipe: [{ op: 'crop_to_aspect', aspect_width: 1, aspect_height: 1 }],
        atn_path: '⟦desktop|C:/Actions/square.atn⟧',
      },
    },
  ],
  input: {
    type: 'object',
    properties: {
      op: { type: 'string', description: 'preview, run or export_action.' },
      input_files: {
        type: 'array',
        items: { type: 'string' },
        minItems: 1,
        description:
          'The photos⟦desktop|, as absolute paths⟧, in order. Give this or source_folder, and the same list on every chunked call.',
      },
      source_folder: {
        type: 'string',
        description:
          '⟦desktop|A folder of photos (its own files, no sub-folders, in name order), as an absolute path. Give this or input_files. Its photos are never changed.⟧',
      },
      output_folder: {
        type: 'string',
        description:
          '⟦desktop|An existing folder, as an absolute path, apart from the sources: each result is written there as <photo name>.<format>.⟧',
      },
      destination_folder: {
        type: 'string',
        description: '⟦desktop|The older name for output_folder.⟧',
      },
      recipe: {
        type: 'array',
        minItems: 1,
        description:
          'The steps, in order, each {op, ...}: crop_to_aspect, resize, convert_mode, flip, rotate. Each step’s fields: tool_guide tool=batch.',
        items: {
          type: 'object',
          properties: {
            op: { type: 'string', enum: [...BATCH_STEP_OPS, 'save_as_jpeg'] },
            aspect_width: { type: 'number', exclusiveMinimum: 0 },
            aspect_height: { type: 'number', exclusiveMinimum: 0 },
            long_edge: { type: 'integer', minimum: 1, maximum: 30000 },
            width: { type: 'number', exclusiveMinimum: 0 },
            height: { type: 'number', exclusiveMinimum: 0 },
            unit: { type: 'string', enum: ['px', 'percent'] },
            mode: { type: 'string', enum: ['rgb', 'grayscale', 'lab'] },
            axis: { type: 'string', enum: ['horizontal', 'vertical'] },
            degrees: { type: 'number' },
            quality: { type: 'integer', minimum: 0, maximum: 100 },
          },
          required: ['op'],
        },
      },
      max_long_edge: {
        type: 'integer',
        minimum: 1,
        maximum: 30000,
        description: 'The older way to end the recipe with a resize to this long edge, in px.',
      },
      format: {
        type: 'string',
        enum: ['jpg', 'png', 'webp'],
        description: 'The output format. Default jpg.',
      },
      quality: {
        type: 'integer',
        minimum: 1,
        maximum: 100,
        description: 'jpg and webp quality, 1 to 100.',
      },
      overwrite: {
        type: 'boolean',
        description:
          'Replace results that already exist. Without it an existing result fails that photo (export_action: the action file).',
      },
      raw: {
        type: 'object',
        description:
          '⟦desktop|How raw camera files are developed; other photos ignore it. Its fields: tool_guide tool=batch.⟧',
        properties: {
          white_balance: { type: 'string', enum: ['camera', 'auto'] },
          exposure: { type: 'number', minimum: -2, maximum: 3 },
          highlights: { type: 'string', enum: ['clip', 'blend', 'rebuild'] },
          developer: { type: 'string', enum: ['libraw', 'rawtherapee', 'darktable'] },
          use_sidecar: { type: 'boolean' },
          lens_correction: { type: 'boolean' },
        },
      },
      source_aspect: {
        type: 'object',
        description:
          'Photoshop only: the aspect the photos share, {width, height}, for one centered crop of them all. Leave it and atn_path out of a run to crop each photo around its own subject. A crop with either, or in export_action, skips and names photos of another aspect; the default there is the commonest aspect.',
        properties: { width: { type: 'number' }, height: { type: 'number' } },
        required: ['width', 'height'],
      },
      atn_path: {
        type: 'string',
        description:
          '⟦desktop|Photoshop: where the action file goes, as an absolute path ending .atn (export_action), or where run keeps it.⟧',
      },
      chunk_size: {
        type: 'integer',
        minimum: 1,
        maximum: 100,
        description: 'Photos to take in this call, 1 to 100 (default 10 to 25, by editor).',
      },
      offset: {
        type: 'integer',
        minimum: 0,
        maximum: 100000,
        description: 'Where to resume: the next offset the previous call gave.',
      },
    },
  },
  scope: 'none',
  activity: 'kept_work',
  replaces: ['ps_batch', 'gimp_batch'],
  guide: {
    notes: [
      'Recipe steps: {op:"crop_to_aspect", aspect_width, aspect_height} a crop to that ratio (4, 5 for 4:5) that keeps the main subject of each photo in the frame, centered where none is found, and the result says where each crop went; {op:"resize", long_edge} the longer side scaled down to at most that many px, {op:"resize", width} or {op:"resize", height} one side, each photo keeping its own shape, or {op:"resize", width, height, unit:"px"|"percent"} both sides; {op:"convert_mode", mode:"rgb"|"grayscale"|"lab"}; {op:"flip", axis:"horizontal"|"vertical"}; {op:"rotate", degrees}. {op:"save_as_jpeg", quality} is the older way to say format jpg: 0 to 12 on the Photoshop scale, above that out of 100.',
      '⟦desktop|raw: white_balance "camera" or "auto"; exposure in stops, -2 to +3; highlights "clip", "blend" or "rebuild"; developer "libraw", "rawtherapee" or "darktable"; use_sidecar; lens_correction.⟧',
      '⟦desktop|Photoshop writes jpg and png. A jpg recipe runs as an action in its own batch loop, whose action names and time budget go in editor_options (action_set_name, action_name, timeout_ms); png, a crop, a resize by long_edge or one side, or raw settings run photo by photo instead. An action holds one crop for every photo, a centered one: so does the file of export_action, and so does a run with source_aspect or atn_path, which stays in the batch loop, writes jpg only, and with a crop skips and names photos of another aspect. Leave both out to keep each photo’s subject.⟧',
    ],
  },
});

export const AUTOMATION_FAMILY_VERBS = [runSteps, actions, batch];
