/**
 * The schemas of the verbs whose ops a module (Pro) supplies: plan_edit, my_mindset, edit_set and
 * warp_layer. The engine owns them, so they read the same with or without the module; the ops are
 * declared tier pro in catalog.ts and refused with needs_pro until a provider supplies them.
 */
import type { ObjectSchema } from '../core/tool-registry.js';
import { CHECKLIST_FIELD } from './plan/checklist.js';

/** The mindsets that make only pages of words and shapes. */
export const DESIGN_MINDSETS: readonly string[] = [
  'headliner',
  'typographer',
  'brand_keeper',
  'wayfinder',
];

const DESIGN_STYLES = [
  'big_type',
  'show_bill',
  'one_picture',
  'quiet_serif',
  'letter_as_image',
  'modern_plain',
  'brand_plain',
  'product_hero',
  'bold_offer',
  'clean_list',
  'house_menu',
  'time_grid',
  'picture_facts',
];

/** A value as the lists here write it: a model also sends a mindset by its name, "Brand Keeper". */
const listed = (v: unknown): string =>
  typeof v === 'string'
    ? v
        .trim()
        .toLowerCase()
        .replace(/[\s-]+/g, '_')
    : '';

/** Whether a plan_edit call plans a design: it says so, or names a mindset that makes nothing else. */
export const plansDesign = (args: Record<string, unknown>): boolean =>
  listed(args.job) === 'design' ||
  (args.job === undefined && DESIGN_MINDSETS.includes(listed(args.mindset)));

export const PLAN_EDIT_DESCRIPTION =
  'Plan an edit and check it at the end. Every edit starts with op=plan and `checklist`: what the person asked, one point each, before the first change, also when it is small. Points that can be measured name a `check` (neutral, brighter, darker, warmer, cooler, more_color, less_color, kept, shape, size, words) and, for a part of the photo, its `region` in the photo\'s own pixels; the rest are judged by eye. An example: checklist=[{"goal": "The cup is white", "check": "neutral", "region": [x1, y1, x2, y2]}, {"goal": "Cropped for Instagram", "check": "shape", "value": "4:5"}]. With checklist alone, or with a job and only points that can be measured, the list is kept, and nothing else is planned. For 2 to 4 open photos that must match, name them in `documents`: each gets the list, and is compared with the first. op=review and every save say which points are met, and what the edit damaged: a new color cast, washed-out whites, gray blacks. Beside the list, a mindset plans the look: a whole editor\'s way of working (its goals, reasoning, method and voice), not a filter or a preset. Use it when the user asks for a way of editing, an editor, a photographer\'s eye or a style, or just wants the photo to look better, or wants a design (a poster, a flyer, a menu, a schedule, a book cover). One photo, or 2 to 4 side by side for op=review. `op` says what to do. op=plan: takes on a mindset (family_photographer, darkroom_printer, cinematographer, documentarian, art_director, feed_creator, romantic, street_photographer, explorer, action_photographer, retoucher, hyperrealist, or one of the user\'s own with `my_mindset`) for the document: its creed, ethics (what it will and will not change), frame habits, a method stage by stage with recipes in this server\'s tools, styles and a voice, the critic\'s read of where the photo starts (attention, subject, light, mood, recipe), and the rules of an optional `job` (wedding, portrait, real_estate, product, food, pet, event, travel, tabletop, design). job=design is a page of words and shapes, with four mindsets that make nothing else: headliner (posters, flyers and events), typographer (covers, invitations and cards), brand_keeper (ads, launches and social posts for a business) and wayfinder (menus, schedules and other pages to look something up on); art_director makes the rest. It has a way of working of its own, and a new one has no document yet: leave `document` out, also when it is made around an open photo. After it, every edit on the document returns the mindset\'s notes on what the edit changed. Without `mindset` it lists the cast with what each suits, the default first: look at the photo and choose the one it calls for (the user\'s words come first; the default when nothing calls for another), and say which and why. Mark the subject with `subject` [x1, y1, x2, y2] in pixels (and up to 6 named `story` elements to keep) for much better notes; without it the critic guesses from the strongest attention. Planning again on the same document keeps the measured start (`restart` true starts over). To compare mindsets on one photo, do them one after another: edit and export as the first mindset (export_photo), put the photo back to its start (delete that mindset\'s layers, or open the original again with open_photo), then plan_edit with the next mindset (restart true) and edit and export again; show the user each version. op=find (needs `request`): which mindset fits what the user said, from their own words (in English: translate them if they wrote in another language) and what you see in the photo as `sees` ("people", "white dress", "plate of food", "dog", "street at night"). When the words point to a mindset it lists only those, so it can return fewer than `count`: use the first. When they point to none it says so and you choose from the photo. Offer the list only when the user wants to choose or is not sure what they want. op=review: the full critique of the document through its mindset\'s rubric (plan it first): attention and subject, composition and story elements, the style\'s direction from the photo\'s own start, the layer stack against the method, what was removed against the mindset\'s ethics, and the guardrails (clipping, banding), each as an observation with numbers. With "documents" (2 to 4 open documents, each with its own mindset) it says how far apart the results are on crop, removal and mood: different mindsets should make different decisions, not different color grades. Call it before calling an edit done. Changes nothing in the photo.';

export const PLAN_EDIT_INPUT: ObjectSchema = {
  type: 'object',
  properties: {
    checklist: CHECKLIST_FIELD,
    op: {
      type: 'string',
      enum: ['find', 'plan', 'review'],
      description: 'find, plan or review.',
    },
    request: {
      type: 'string',
      maxLength: 300,
      description:
        "op=find (needed): the user's own words about what they want from the edit, in English. op=plan of a design: the same, with any layout they described.",
    },
    sees: {
      type: 'array',
      maxItems: 12,
      items: {
        type: 'string',
        maxLength: 40,
      },
      description: 'op=find: what you see in the photo, in a few English words each.',
    },
    count: {
      type: 'integer',
      minimum: 2,
      maximum: 4,
      description: 'op=find: how many mindsets to suggest (default 3).',
    },
    mindset: {
      type: 'string',
      enum: [
        'family_photographer',
        'darkroom_printer',
        'cinematographer',
        'documentarian',
        'art_director',
        'feed_creator',
        'romantic',
        'street_photographer',
        'explorer',
        'action_photographer',
        'retoucher',
        'hyperrealist',
        ...DESIGN_MINDSETS,
      ],
      description:
        'op=plan: which mindset to edit with. Omit to see the cast and what each suits. Only for job=design: headliner, typographer, brand_keeper, wayfinder.',
    },
    my_mindset: {
      type: 'string',
      pattern: '^[a-z0-9][a-z0-9-]{0,39}$',
      maxLength: 40,
      description:
        "One of the user's OWN mindsets (my_mindset op=list), by its name, in place of `mindset`.",
    },
    style: {
      type: 'string',
      enum: [
        'bright_natural',
        'warm_day',
        'soft_portrait',
        'full_color',
        'rich_bw',
        'platinum',
        'quiet_color',
        'golden_blockbuster',
        'noir',
        'bleach_bypass',
        'pastel_indie',
        'natural',
        'reportage_bw',
        'clean_editorial',
        'high_key',
        'luxury_low_key',
        'bright_clean',
        'dark_moody',
        'bold_color',
        'golden_glow',
        'film_pastel',
        'timeless_bw',
        'graphic_bw',
        'hard_light_color',
        'true_color',
        'deep_blue',
        'night_sky',
        'game_day',
        'stage_light',
        'gritty',
        'natural_polish',
        'studio_beauty',
        'picture_day',
        'hdr',
        'infrared',
        'glass_and_silk',
        ...DESIGN_STYLES,
      ],
      description:
        "op=plan: one of the mindset's own styles (each lists its own); default: its first.",
    },
    job: {
      type: 'string',
      enum: [
        'wedding',
        'portrait',
        'real_estate',
        'product',
        'food',
        'pet',
        'event',
        'travel',
        'tabletop',
        'design',
      ],
      description:
        'op=plan: what the photo is; its rules hold whichever mindset does it. design: a poster, a flyer, a menu, a schedule, a book cover or another page of words and shapes.',
    },
    deliverable: {
      type: 'string',
      maxLength: 80,
      description:
        'op=plan: where it will run, in a few words ("instagram feed", "a 40x50 print", "web banner").',
    },
    subject: {
      type: 'array',
      items: {
        type: 'number',
      },
      minItems: 4,
      maxItems: 4,
      description: "op=plan: the subject's box [x1, y1, x2, y2] in pixels.",
    },
    story: {
      type: 'array',
      maxItems: 6,
      items: {
        type: 'object',
        properties: {
          label: {
            type: 'string',
            maxLength: 40,
            description: 'What it is ("the lane", "the bride\'s hands").',
          },
          box: {
            type: 'array',
            items: {
              type: 'number',
            },
            minItems: 4,
            maxItems: 4,
            description: '[x1, y1, x2, y2] in pixels.',
          },
        },
        required: ['label', 'box'],
      },
      description: 'op=plan: story elements the edit must keep in the frame.',
    },
    restart: {
      type: 'boolean',
      description: 'op=plan: measure the start again from the photo as it is now.',
    },
    go_ahead: {
      type: 'boolean',
      description:
        'op=plan: true only when the user said to go ahead without asking them first, so the plan has no check-in. A request for an edit alone is not that: leave it out.',
    },
    documents: {
      type: 'array',
      items: {
        type: 'string',
      },
      minItems: 2,
      maxItems: 4,
      description:
        'op=review: several open documents to review side by side (2 to 4 document ids like "ps:12", each with its own mindset), in place of `document`.',
    },
  },
  required: ['op'],
};

export const MY_MINDSET_DESCRIPTION =
  "Build, keep and manage the user's own mindsets: a way of editing that is theirs, made from the built-in mindsets' own parts⟦desktop| and kept on this computer, for them only, as a .mindset file they can copy to share⟧. `op` says what to do. op=build (the way to start): shows the builder, the questions as a form in the chat where the user answers, adjusts and saves it themselves; pass any answers you already know from the conversation (the same parameters as op=save) and they come filled in. An app that shows no form gets the questions as text instead: ask them in your own words, then op=save. op=questions (`from` optional): the builder's questions with their options, to ask the user in your own words; with `from` (a built-in mindset) the questions show its answers, to tune it. op=save (needs `name`; every answer optional when `from` is given, all but intensity and the words required when it is not): validate the answers and keep the mindset; the same name replaces it. op=list: your mindsets⟦desktop|, the folder they are in (copy a .mindset file in to import one, out to share one) and any file that was not used⟧. op=show (needs `name`): one mindset's answers, its fingerprint and the method it makes. op=delete (needs `name`). At most 10 kept. Use a saved mindset with plan_edit or edit_set `my_mindset`. Changes nothing in any photo.";

export const MY_MINDSET_INPUT: ObjectSchema = {
  type: 'object',
  properties: {
    op: {
      type: 'string',
      enum: ['questions', 'build', 'save', 'list', 'show', 'delete'],
      description:
        'save and build take every field; questions takes from; show and delete take name.',
    },
    name: {
      type: 'string',
      maxLength: 40,
      pattern: '^[a-z0-9][a-z0-9-]{0,39}$',
      description:
        "The mindset's name: lowercase letters, digits and hyphens, e.g. street-light. Needed by op=save, show and delete.",
    },
    from: {
      type: 'string',
      enum: [
        'family_photographer',
        'darkroom_printer',
        'cinematographer',
        'documentarian',
        'art_director',
        'feed_creator',
        'romantic',
        'street_photographer',
        'explorer',
        'action_photographer',
        'retoucher',
        'hyperrealist',
      ],
      description:
        'op=questions, build and save: the built-in mindset to tune; every answer left out comes from it.',
    },
    eye: {
      type: 'string',
      enum: [
        'family_photographer',
        'darkroom_printer',
        'cinematographer',
        'documentarian',
        'art_director',
        'feed_creator',
        'romantic',
        'street_photographer',
        'explorer',
        'action_photographer',
        'retoucher',
        'hyperrealist',
      ],
      description: 'Whose eye it has (what it looks at first, its creed, voice and rubric).',
    },
    frame: {
      type: 'string',
      enum: [
        'family_photographer',
        'darkroom_printer',
        'cinematographer',
        'documentarian',
        'art_director',
        'feed_creator',
        'romantic',
        'street_photographer',
        'explorer',
        'action_photographer',
        'retoucher',
        'hyperrealist',
      ],
      description: 'Whose frame habits it crops with.',
    },
    light: {
      type: 'string',
      enum: [
        'family_photographer',
        'darkroom_printer',
        'cinematographer',
        'documentarian',
        'romantic',
        'street_photographer',
        'explorer',
        'action_photographer',
        'retoucher',
        'hyperrealist',
        'none',
      ],
      description: 'Whose way with light it has (its light and tone stages), or none.',
    },
    styles: {
      type: 'array',
      minItems: 1,
      maxItems: 3,
      items: {
        type: 'string',
        enum: [
          'bright_natural',
          'warm_day',
          'soft_portrait',
          'full_color',
          'rich_bw',
          'platinum',
          'quiet_color',
          'golden_blockbuster',
          'noir',
          'bleach_bypass',
          'pastel_indie',
          'natural',
          'reportage_bw',
          'clean_editorial',
          'high_key',
          'luxury_low_key',
          'bright_clean',
          'dark_moody',
          'bold_color',
          'golden_glow',
          'film_pastel',
          'timeless_bw',
          'graphic_bw',
          'hard_light_color',
          'true_color',
          'deep_blue',
          'night_sky',
          'game_day',
          'stage_light',
          'gritty',
          'natural_polish',
          'studio_beauty',
          'picture_day',
          'hdr',
          'infrared',
          'glass_and_silk',
        ],
      },
      description: "1 to 3 looks, any mindset's; it starts from the first.",
    },
    removal: {
      type: 'string',
      enum: ['documentarian', 'family_photographer', 'cinematographer', 'art_director'],
      description:
        'What it will remove: documentarian nothing, family_photographer small distractions, cinematographer what breaks the scene, art_director anything off-message.',
    },
    skin: {
      type: 'string',
      enum: ['leave', 'even'],
      description: "Leave the skin, or even it (the Portraitist's way: texture stays).",
    },
    finish: {
      type: 'string',
      enum: [
        'family_photographer',
        'darkroom_printer',
        'cinematographer',
        'documentarian',
        'art_director',
        'feed_creator',
        'romantic',
        'street_photographer',
        'explorer',
        'action_photographer',
        'retoucher',
        'hyperrealist',
      ],
      description: 'Whose finish it ends with.',
    },
    intensity: {
      type: 'string',
      enum: ['light', 'moderate', 'strong'],
      description: 'How strong its hand is (default moderate).',
    },
    creed: {
      type: 'string',
      maxLength: 280,
      description: 'What a photo is to them. In their own words.',
    },
    looks_for: {
      type: 'string',
      maxLength: 200,
      description: 'What they look for first. In their own words.',
    },
    never: {
      type: 'string',
      maxLength: 200,
      description: 'What they never do to a photo (it can only add limits). In their own words.',
    },
    finished_when: {
      type: 'string',
      maxLength: 200,
      description: 'When a photo is finished. In their own words.',
    },
    voice: {
      type: 'string',
      maxLength: 160,
      description: 'How it should talk to them. In their own words.',
    },
    default: {
      type: 'boolean',
      description: 'Make it the mindset used for an open-ended request.',
    },
    panel: {
      type: 'boolean',
      description:
        'op=build: false gives the questions as text, with no form, when the user says no form appeared.',
    },
  },
  required: ['op'],
};

export const EDIT_SET_DESCRIPTION =
  "Edit a set of photos with one mindset: a trip, a wedding gallery, an event, a listing, a product line. `op` says what to do. op=start (needs `sources`, 2 to 20 photo files as absolute paths, `out`, the folder the exports go to, and `mindset` (or `my_mindset`, one of the user's own); `style`, `job`, `deliverable`, `hero` (the index of the hero, default 0) optional): opens ONLY the hero and plans it with the mindset as plan_edit does, and returns the set id, the plan and what to do next: edit the hero with the user's yes, plan_edit op=review it, then op=refit with the hero still open. op=refit (needs `set`): records the hero's measured result as the target, then for each other photo, one at a time, opens it, copies the hero's unmasked adjustment layers onto it, measures it, adds ONE exposure correction (more than 3 L* from the hero, at most 1.5 EV) and ONE warmth correction (more than 2 b* from the hero, a bounded change) where needed, measures again and records the residual, exports it to `out` and closes it. Masked edits are not copied (it lists them, to redo per photo); one pass per axis, no second chase; the subject's crop is never touched. It projects the time per photo from the slowest so far and returns `remaining` rather than start one that will not fit: call it again with the same set. A photo that fails is recorded and the run goes on. An original is never written over. op=review (needs `set`): the set critic. Every finished photo against the hero and the set median on key, contrast, saturation, warmth, tint and frame shape, outliers with the numbers and a fix, a one-line summary, and the files in order. op=status (needs `set`): which photos are done, waiting or failed.";

export const EDIT_SET_INPUT: ObjectSchema = {
  type: 'object',
  properties: {
    op: {
      type: 'string',
      enum: ['start', 'refit', 'review', 'status'],
      description: 'start, refit, review or status.',
    },
    sources: {
      type: 'array',
      items: {
        type: 'string',
        maxLength: 2000,
      },
      minItems: 2,
      maxItems: 20,
      description:
        'op=start: 2 to 20 photo files, absolute paths on this computer, in the order they should be delivered.',
    },
    out: {
      type: 'string',
      maxLength: 2000,
      description:
        'op=start: the folder the exports go to (an absolute path; made if missing). Each photo is written as <its place>-<its name>.jpg; an existing file is never written over.',
    },
    mindset: {
      type: 'string',
      enum: [
        'family_photographer',
        'darkroom_printer',
        'cinematographer',
        'documentarian',
        'art_director',
        'feed_creator',
        'romantic',
        'street_photographer',
        'explorer',
        'action_photographer',
        'retoucher',
        'hyperrealist',
      ],
      description: 'op=start: which mindset works the set.',
    },
    my_mindset: {
      type: 'string',
      pattern: '^[a-z0-9][a-z0-9-]{0,39}$',
      maxLength: 40,
      description:
        "op=start: one of the user's OWN mindsets (my_mindset op=list), by its name, in place of `mindset`.",
    },
    style: {
      type: 'string',
      enum: [
        'bright_natural',
        'warm_day',
        'soft_portrait',
        'full_color',
        'rich_bw',
        'platinum',
        'quiet_color',
        'golden_blockbuster',
        'noir',
        'bleach_bypass',
        'pastel_indie',
        'natural',
        'reportage_bw',
        'clean_editorial',
        'high_key',
        'luxury_low_key',
        'bright_clean',
        'dark_moody',
        'bold_color',
        'golden_glow',
        'film_pastel',
        'timeless_bw',
        'graphic_bw',
        'hard_light_color',
        'true_color',
        'deep_blue',
        'night_sky',
        'game_day',
        'stage_light',
        'gritty',
        'natural_polish',
        'studio_beauty',
        'picture_day',
        'hdr',
        'infrared',
        'glass_and_silk',
      ],
      description: "op=start: one of the mindset's own styles; default: its first.",
    },
    job: {
      type: 'string',
      enum: [
        'wedding',
        'portrait',
        'real_estate',
        'product',
        'food',
        'pet',
        'event',
        'travel',
        'tabletop',
      ],
      description: 'op=start: what the set is for.',
    },
    deliverable: {
      type: 'string',
      maxLength: 80,
      description: 'op=start: where it will run, in a few words.',
    },
    hero: {
      type: 'integer',
      minimum: 0,
      maximum: 19,
      description:
        'op=start: the index in `sources` of the photo to edit first and refit the rest to (default 0).',
    },
    set: {
      type: 'string',
      maxLength: 16,
      description: 'op=refit, review and status: the set id op=start returned.',
    },
  },
  required: ['op'],
};

export const WARP_LAYER_DESCRIPTION =
  'Warp the active layer. mode=style bends it with a named preset (Arc, Flag, Wave, Fisheye, …). mode=mesh holds one edge (pin_edge) and lifts, bends and tapers the far end: describe the bend with lift, bend_at, bend_sharpness and taper rather than typing a grid. mode=outline gives the layer the shape of the current selection, each edge following the matching side of the selection: select the target first (a marquee, a lasso, or select mode=object). To pin a flat picture onto a sign or a screen in perspective, use transform_layer op=distort with from_selection instead. The background layer is turned into a normal layer first.';

export const WARP_LAYER_INPUT: ObjectSchema = {
  type: 'object',
  properties: {
    mode: {
      type: 'string',
      enum: ['style', 'mesh', 'outline'],
      description:
        'style: a named preset warp over the whole layer. mesh: one edge held, the far end lifted and bent. outline: the layer takes the shape of the current selection.',
    },
    warp_style: {
      type: 'string',
      enum: [
        'warpArc',
        'warpArcUpper',
        'warpArcLower',
        'warpArch',
        'warpBulge',
        'warpShellLower',
        'warpShellUpper',
        'warpFlag',
        'warpWave',
        'warpFisheye',
        'warpInflate',
        'warpSqueeze',
        'warpTwist',
        'warpRise',
      ],
      description:
        'Preset warp shape. Captured-confirmed: warpArc, warpFlag, warpWave, warpFisheye, warpInflate, warpTwist. The others are Adobe-documented.',
    },
    bend: {
      type: 'number',
      description:
        'Bend amount (warpValue), roughly -100..100. Positive bends one way, negative the other. Default 0.',
      default: 0,
    },
    h_distort: {
      type: 'number',
      description: 'Horizontal distortion (warpPerspective), roughly -100..100. Default 0.',
      default: 0,
    },
    v_distort: {
      type: 'number',
      description: 'Vertical distortion (warpPerspectiveOther), roughly -100..100. Default 0.',
      default: 0,
    },
    orientation: {
      type: 'string',
      enum: ['horizontal', 'vertical'],
      description: 'Warp orientation axis. Default horizontal.',
      default: 'horizontal',
    },
    pin_edge: {
      type: 'string',
      enum: ['left', 'right', 'top', 'bottom'],
      description:
        'The edge WELDED in place (held at the home grid). The OPPOSITE edge is the far end that lifts to reach the target — pin the edge that stays attached to a subject or the ground. left/right = a horizontal run (the far end moves vertically to the target’s y); top/bottom = vertical (the far end moves horizontally to the target’s x).',
    },
    lift: {
      type: 'number',
      description:
        'High-level: how far the far end moves perpendicular to the run, in document pixels (signed). For pin_edge left/right the run is horizontal, so NEGATIVE lift raises the far end toward the top; for top/bottom, lift shifts it along x. Default 0.',
      default: 0,
    },
    bend_at: {
      type: 'number',
      minimum: 0,
      maximum: 1,
      default: 0.6,
      description:
        'Where along the pinned→far axis the bend concentrates (0 = at the pinned edge, 1 = at the far end). Flat up to here, then it turns. Default 0.6.',
    },
    bend_sharpness: {
      type: 'number',
      minimum: 0,
      maximum: 1,
      default: 0.5,
      description:
        '0 = a smooth rounded curve; 1 = a tight near-90° corner. Also drives internal mesh density. Default 0.5.',
    },
    taper: {
      type: 'number',
      minimum: 0.05,
      maximum: 1,
      description:
        'How much the far end narrows across its width (1 = none, 0.5 = half). Default 1.',
      default: 1,
    },
    cross_cells: {
      type: 'integer',
      minimum: 1,
      maximum: 8,
      default: 2,
      description: 'Mesh resolution ACROSS the run (parallel to the pinned edge). Default 2.',
    },
    cols_cells: {
      type: 'integer',
      minimum: 1,
      maximum: 12,
      description:
        'Raw path: number of mesh CELLS along the run; the control grid is (3*cols_cells+1) wide. Required when mesh_points is supplied.',
    },
    rows_cells: {
      type: 'integer',
      minimum: 1,
      maximum: 12,
      description:
        'Raw path: number of mesh CELLS across the run; the control grid is (3*rows_cells+1) tall. Required when mesh_points is supplied.',
    },
    mesh_points: {
      type: 'array',
      description:
        'Raw grid: every Bézier control point, row-major [x, y] in document pixels, (3*cols_cells+1)*(3*rows_cells+1) of them. Rarely needed: lift and bend_at describe a bend, and mode=outline fits a selected shape. To hold an edge, leave its points where they are.',
      items: {
        type: 'array',
        items: {
          type: 'number',
        },
        minItems: 2,
        maxItems: 2,
      },
    },
    cells: {
      type: 'integer',
      minimum: 2,
      maximum: 12,
      description:
        'mode=outline: mesh cells each way (default 6). More cells follow a wigglier outline more closely.',
    },
  },
  required: ['mode'],
};
