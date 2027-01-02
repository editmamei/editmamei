// Mindset planning for Editmamei AI. The planning tools take an `op` with different fields per op, and the open models
// behind Editmamei AI loop on them. So for Editmamei AI the chat hides them and offers one plain tool instead: the model
// only decides whether an edit should be planned, and the app finds the mindset and makes the plan itself. The engine's own
// texts still name plan_edit for marking a subject (a crop needs one) and for the review, so this tool does those two as well,
// and refuses a field it doesn't know: a field dropped without a word reads to the model as done.
import { outcomeFromResult, type Outcome } from './results';
import type { ToolSpec } from './types';
import { MINDSET_VERBS } from './verbs';

export const MINDSET_TOOL = 'plan_with_mindset';

/** The planning tools the model doesn't see while the app plans for it. */
export const HIDDEN_FOR_APP_PLANNING = new Set(['ps_plan_edit', 'ps_my_mindset', 'gimp_plan_edit', 'gimp_my_mindset', ...MINDSET_VERBS]);

/** The planning verb of the engine's verb surface: it routes to an editor itself. */
export const PLAN_VERB = 'plan_edit';

const DEFAULT_MINDSET = { mindset: 'family_photographer', name: 'The Family Photographer' };

/** The engine's job for a page of words and shapes, and whose work one is when the words name no mindset. */
const DESIGN_JOB = 'design';
const DEFAULT_DESIGNER = { mindset: 'art_director', name: 'The Art Director', job: DESIGN_JOB };

/** Whose work each kind of design is. The model says the kind: it reads the request better than a list of words does. */
const DESIGNERS: Record<string, Pick> = {
  event: { mindset: 'headliner', name: 'The Headliner', job: DESIGN_JOB },
  keepsake: { mindset: 'typographer', name: 'The Typographer', job: DESIGN_JOB },
  business: { mindset: 'brand_keeper', name: 'The Brand Keeper', job: DESIGN_JOB },
  information: { mindset: 'wayfinder', name: 'The Wayfinder', job: DESIGN_JOB }
};

/** A value as the engine's lists write it: a model also sends a mindset by its name, "Brand Keeper". */
const listed = (v: unknown): string => (typeof v === 'string' ? v.trim().toLowerCase().replace(/[\s-]+/g, '_') : '');

/** Whether a plan_edit call plans a design: it says so, or names a mindset that makes nothing else. The engine has the same rule. */
export const plansDesign = (args: Record<string, unknown>): boolean =>
  listed(args.job) === DESIGN_JOB || (args.job === undefined && Object.values(DESIGNERS).some((d) => d.mindset === listed(args.mindset)));

/**
 * The planning tool: the plan_edit verb when the engine has verbs, else that of the editor the engine drives, or null
 * when it has none (no Pro module). Photoshop only when ps_ping is there, the rule the tool lists use: a GIMP-only
 * engine can still register a few ps_ tools.
 */
export function plannerOf(has: (name: string) => boolean): string | null {
  if (has(PLAN_VERB)) return PLAN_VERB;
  if (has('ps_ping')) return has('ps_plan_edit') ? 'ps_plan_edit' : null;
  return has('gimp_plan_edit') ? 'gimp_plan_edit' : null;
}

/** The fields both surfaces have besides the one that names the photo. */
const BOX = { type: 'array', items: { type: 'number' }, minItems: 4, maxItems: 4 } as const;
const SHARED_PROPS = {
  design: {
    type: 'boolean',
    description: 'true for a design: a poster, a flyer, a menu, a book cover or another page of words and shapes. A new one needs no open photo, and can be made around one.'
  },
  design_kind: {
    type: 'string',
    enum: Object.keys(DESIGNERS),
    description:
      'With design true, what it is for. event: a poster or flyer for something that happens or is on now (a gig, a fair, a sale). keepsake: something kept or held (a cover, an invitation, a card, a program). ' +
      'business: it sells or speaks for a business (an ad, a launch, a social post, a banner, a business card). information: people look something up on it (a menu, prices, a schedule, opening hours, instructions). Leave out when none fits.'
  },
  subject: {
    ...BOX,
    description: "Optional: marks the photo's subject, [x1, y1, x2, y2] in pixels. A crop needs it marked. Pass the same request as before."
  },
  story: {
    type: 'array',
    maxItems: 6,
    items: {
      type: 'object',
      properties: { label: { type: 'string' }, box: { ...BOX, description: '[x1, y1, x2, y2] in pixels.' } },
      required: ['label', 'box']
    },
    description: 'Optional: other parts of the photo a crop must keep.'
  },
  op: {
    type: 'string',
    enum: ['plan', 'review'],
    description: 'Default plan. review checks the finished edit of a planned photo against its mindset.'
  }
} as const;

export const MINDSET_TOOL_SPEC: ToolSpec = {
  name: MINDSET_TOOL,
  description:
    "Plan an open-ended photo edit, or a design, with a mindset: a professional's way of working. Call it once, before " +
    'editing, when the user asks to improve or edit a photo without saying how, and before you make a new poster, flyer, ' +
    'book cover or other layout (design true), also one they spelled out or want around a photo. Pass their own ' +
    'words. It picks the mindset that fits and returns its plan: follow that plan. Call it again only to mark the subject or for op=review. Not for a change the user spelled out to a photo, or to a design ' +
    'that is there already.',
  inputSchema: {
    type: 'object',
    properties: {
      request: { type: 'string', description: "The user's own words about the edit, in English." },
      sees: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional: what you see in the photo, a few words each.'
      },
      image: {
        type: 'integer',
        description:
          'GIMP only, and needed there except for a new design: the image id, as gimp_overview or the open result shows it. Photoshop plans the active document.'
      },
      ...SHARED_PROPS
    },
    required: ['request']
  }
};

/** The same tool on the verb surface: a document (not a GIMP image id) says which photo, when more than one editor has one open. */
const SPEC_PROPS = MINDSET_TOOL_SPEC.inputSchema.properties as Record<string, unknown>;
export const MINDSET_TOOL_SPEC_VERBS: ToolSpec = {
  ...MINDSET_TOOL_SPEC,
  inputSchema: {
    type: 'object',
    properties: {
      request: SPEC_PROPS.request,
      sees: SPEC_PROPS.sees,
      document: {
        type: 'string',
        description: 'Optional: the id of the photo to plan, as inspect with what=documents lists it (like "ps:1234"). Leave out when only one is open, and for a new design.'
      },
      ...SHARED_PROPS
    },
    required: ['request']
  }
};

/** The line the system prompt gets when the tool is offered. */
export const MINDSET_PROMPT =
  `For an open-ended photo edit that doesn't say how ("make it better", "edit this photo"), call ${MINDSET_TOOL} ` +
  'first with the user\'s words, follow the plan it returns, and say in one line which mindset you used. Do the same, ' +
  'with design true, before you make a new poster, flyer, book cover or other layout, also when the user ' +
  'spells it out or wants it around a photo. Where a plan or ' +
  `a tool result says plan_edit, call ${MINDSET_TOOL}: its subject, story and op=review work the same way. For a ` +
  'specific change to a photo or a design, or anything else, do exactly what was asked.';

/**
 * Without Pro the engine's plan_edit answers with a general plan. Its own schema is about mindsets, which the person does
 * not have, so the model gets the general plan as a tool of its own, with nothing to fill in for a photo.
 */
export const GENERAL_PLAN_TOOL = 'general_plan';

export const GENERAL_PLAN_SPEC: ToolSpec = {
  name: GENERAL_PLAN_TOOL,
  description:
    'The plan for a good photo edit, or for a new design: what to look at and measure, the order to work in, and what to check at ' +
    'the end. Call it once, before editing, when the user asks to improve or edit a photo without saying how, and before you make ' +
    'a new poster, flyer, card or other page (design true). Not for a change the user spelled out.',
  inputSchema: {
    type: 'object',
    properties: {
      design: { type: 'boolean', description: 'true for a new design: a poster, a flyer, a menu or another page of words and shapes.' },
      document: { type: 'string', description: 'Optional: the id of the photo, like "ps:1234". Leave out when only one is open, and for a new design.' }
    },
    required: []
  }
};

export const GENERAL_PLAN_PROMPT =
  `For an open-ended photo edit that doesn't say how ("make it better", "edit this photo"), call ${GENERAL_PLAN_TOOL} first and ` +
  'follow the plan it returns. Do the same, with design true, before you make a new poster, flyer or other page. When the user asks ' +
  'for a mindset, say in one line that mindsets need Editmamei Pro, and work from this plan. For a specific change, do exactly what was asked.';

/** What the engine says after a list of its own; beside a plan it is this. */
const NEXT_IN_PLAN = 'This list is handed in. The user asked for these points, so each has to be met; the plan says how to do the rest.';

const LIST_NOT_KEPT = 'The checklist was NOT kept, so nothing checks this edit yet: hand it in with edit_checklist before the first change.';

/** Runs the tool above. `list`: what the person asked for, which the engine keeps and checks. */
export async function generalPlan(args: Record<string, unknown>, call: Call, list?: unknown): Promise<Outcome> {
  const design = args.design === true || args.design === 'true';
  const document = str(args.document)?.slice(0, 80);
  const photo = document ? { document } : {};
  const checklist = isEmpty(list) ? {} : { checklist: list };
  const raw = await call(PLAN_VERB, { op: 'plan', ...(design ? { job: DESIGN_JOB, ...checklist } : {}), ...photo });
  const plan = outcomeFromResult(raw);
  if (plan.isError) return plan;
  const text = fullText(raw) || plan.text;
  if (design || isEmpty(list)) return { ...plan, text };
  // The engine takes a photo's list as a call of its own, and then says to make these edits and nothing else.
  const listed = await call(PLAN_VERB, { op: 'plan', ...checklist, ...photo });
  const next = (listed.structuredContent as { next?: unknown } | undefined)?.next;
  const said = fullText(listed) || outcomeFromResult(listed).text;
  if (listed.isError) return { ...plan, text: `${LIST_NOT_KEPT} ${said}\n\n${text}` };
  return { ...plan, text: `${typeof next === 'string' ? said.replace(next, () => NEXT_IN_PLAN) : said}\n\n${text}` };
}

export type Raw = { content?: unknown; structuredContent?: unknown; isError?: boolean };
export type Call = (name: string, args: Record<string, unknown>) => Promise<Raw>;

interface Pick {
  mindset: string;
  name: string;
  style?: string;
  job?: string;
  /** The name of a mindset the person built. */
  own?: string;
}

/** Words that may choose a mindset, whichever there are ("by the Headliner", "Brand Keeper style"). */
const CHOOSES_MINDSET = /\b(?:by|like|use|using) the\b|\b(?:style|mindset)\b/i;

interface Planned {
  request: string;
  document?: string;
  image?: number;
  pick: Pick;
  photo: unknown;
  goAhead?: boolean;
  /** The checklist handed in last. */
  list?: unknown;
}

/** The conversation's last plan, so that marking a subject keeps its mindset and doesn't repeat the whole plan. */
export class LastPlan {
  private last: Planned | undefined;
  /** The person sent a message after that plan. */
  private earlier = false;

  clear(): void {
    this.last = undefined;
  }

  /** The person sends a message: other words may now be another request. Each chat that plans with this has to say so. */
  newMessage(): void {
    this.earlier = true;
  }

  set(plan: Planned): void {
    this.last = plan;
    this.earlier = false;
  }

  /**
   * The plan a call that marks something is about: of the same photo, as far as the call says. A model often words one
   * request in a new way, so within one message only words that choose a mindset are planned afresh. After the next
   * message, all other words are.
   */
  matching(request: string, document: string | undefined, image: number | undefined) {
    const l = this.last;
    if (!l || l.image !== image) return undefined;
    if (l.request === request) return document && l.document && document !== l.document ? undefined : l;
    return this.earlier || CHOOSES_MINDSET.test(request) || (document && document !== (l.document ?? l.photo)) ? undefined : l;
  }
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** A field left empty ("", null, [] or {}), as some models fill in what they don't use: the same as not given. */
export const isEmpty = (v: unknown) => v === undefined || v === null || v === '' || (typeof v === 'object' && Object.keys(v as object).length === 0);

const refuse = (text: string): Outcome => ({ text, images: [], isError: true });

/** The id of the planned photo, from a plan's structured content. */
function photoOf(structured: unknown): unknown {
  const s = structured && typeof structured === 'object' ? (structured as { document?: unknown; image?: unknown }) : {};
  return s.image ?? s.document;
}

/** The first suggestion of a find answer (its structured content), or undefined. */
export function firstSuggestion(structured: unknown): Pick | undefined {
  if (!structured || typeof structured !== 'object') return undefined;
  const s = structured as { suggestions?: unknown; job?: unknown };
  const first = Array.isArray(s.suggestions) ? (s.suggestions[0] as Record<string, unknown> | undefined) : undefined;
  const mindset = str(first?.mindset);
  if (!first || !mindset) return undefined;
  return { mindset, name: str(first.name) ?? mindset, style: str(first.style), job: str(first.job) ?? str(s.job) };
}

/** The mindset the person wants tried first (the Director's setting: a built-in one's id, or `mine-<name>`). */
function firstPick(setting: string): Pick {
  const own = /^mine-(.+)$/.exec(setting)?.[1];
  return own ? { mindset: setting, name: `your own mindset "${own}"`, own } : { mindset: setting, name: 'your first choice' };
}

/** Whether the request chooses this mindset ("by the Headliner", "Brand Keeper style"). A name alone can be who the design is for ("a flyer for a family photographer"). */
function isNamed(pick: Pick, request: string): boolean {
  const name = pick.name.replace(/^The /, '').replace(/[^\p{L}\p{N} ]/gu, '\\$&');
  return new RegExp(`\\b(?:by|like|use|using) the ${name}\\b|\\bin the style of (?:the )?${name}\\b|\\b${name}(?:['’]s)? (?:style|mindset|look|way)\\b`, 'iu').test(request);
}

/** Asks for a plan with `go_ahead`. A planner that does not know the field refuses it: its plan, check-in and all, is better than none. */
async function planGoingAhead(planner: string, args: Record<string, unknown>, call: Call): Promise<Raw> {
  const raw = await call(planner, { ...args, go_ahead: true });
  const plan = outcomeFromResult(raw);
  return plan.isError && plan.text.includes('go_ahead') ? call(planner, args) : raw;
}

/**
 * Sends a planner call the model made itself. While the person lets the chat edit, a plan with a mindset carries on without a
 * check-in, unless the model said otherwise; while they don't, it always checks in.
 */
export function callPlanner(planner: string, given: Record<string, unknown>, call: Call, editing: boolean): Promise<Raw> {
  const { go_ahead: said, ...args } = given;
  if (!editing) return call(planner, args);
  const plans = (args.op ?? 'plan') === 'plan' && !(isEmpty(args.mindset) && isEmpty(args.my_mindset));
  return plans && isEmpty(said) ? planGoingAhead(planner, args, call) : call(planner, given);
}

/**
 * Runs the app-side tool: find the mindset for the user's words, then plan the open photo with it. With `subject` or
 * `story` on a photo `lastPlan` already planned, it only marks them. op=review reviews the edit.
 * A design is planned without a photo unless one is named: then that document is the design, already open.
 * Where a photo's words ask for no mindset, `first` is the one that plans, if the person set one.
 * `list`: what the person asked for; it goes with the plan, and with a mark only when it is not the one handed in before.
 * With `goAhead` (Edit mode: the person asked for the edit) the plan carries on where it would first wait for a yes.
 */
export async function planWithMindset(
  given: Record<string, unknown>,
  planner: string,
  call: Call,
  lastPlan: LastPlan,
  goAhead = false,
  first?: string,
  list?: unknown
): Promise<Outcome> {
  const verb = planner === PLAN_VERB;
  const fields = Object.keys((verb ? MINDSET_TOOL_SPEC_VERBS : MINDSET_TOOL_SPEC).inputSchema.properties as object);
  // A switch that this tool does not have and that is off asks for nothing.
  const args = Object.fromEntries(Object.entries(given).filter(([k, v]) => !isEmpty(v) && (v !== false || fields.includes(k))));
  const nothing = args.op === 'review' ? 'nothing was reviewed' : 'nothing was planned';
  const unknown = Object.keys(args).filter((k) => !fields.includes(k));
  if (unknown.length) {
    return refuse(
      `${MINDSET_TOOL} has no ${unknown.map((k) => `"${k.slice(0, 40)}"`).join(', ')}, so ${nothing}. It takes ${fields.join(', ')}. ` +
        "The mindset and its style come from the request: say there what the user wants."
    );
  }
  const op = args.op ?? 'plan';
  if (op !== 'plan' && op !== 'review') return refuse('"op" must be plan or review.');
  // GIMP has no active image: the call needs the one to work on, checked before anything runs.
  const gimp = planner.startsWith('gimp_');
  // A bare number is passed on for the engine to resolve. Anything else is refused: dropped, the call would run on
  // whichever photo is active.
  const named = typeof args.document === 'number' ? String(args.document) : args.document;
  if (named !== undefined && !str(named)) {
    return refuse(`"document" must be the id of the photo, like "ps:1234", so ${nothing}.`);
  }
  const document = str(named)?.slice(0, 80);
  const image = gimp && Number.isInteger(args.image) && (args.image as number) > 0 ? (args.image as number) : undefined;
  // Some models send a boolean as text.
  const design = args.design === true || args.design === 'true';
  if (gimp && image === undefined && !design) {
    return refuse('"image" is needed in GIMP: the id of the image to plan, as gimp_overview or the open result shows it. For a new design leave it out and set "design" to true.');
  }
  const photoArgs: Record<string, unknown> = { ...(image !== undefined ? { image } : {}), ...(document ? { document } : {}) };
  const marks: Record<string, unknown> = {
    ...(args.subject !== undefined ? { subject: args.subject } : {}),
    ...(args.story !== undefined ? { story: args.story } : {})
  };
  const marking = Object.keys(marks).length > 0;

  if (op === 'review') {
    if (marking) return refuse('op=review takes no subject or story, so nothing was reviewed. Mark them first with op=plan, then review.');
    const raw = await call(planner, { op: 'review', ...photoArgs });
    const review = outcomeFromResult(raw);
    return review.isError ? review : { ...review, text: fullText(raw) || review.text };
  }

  const request = str(args.request)?.slice(0, 300);
  if (!request) return refuse('"request" is needed: the user\'s own words about the edit.');
  if (args.sees !== undefined && !Array.isArray(args.sees)) {
    return refuse('"sees" must be a list of what you see in the photo, a few words each, like ["waterfall", "hills"], so nothing was planned.');
  }

  const planned = marking ? lastPlan.matching(request, document, image) : undefined;
  // Planned as a photo and now said to be a design: that plan is not the one to mark.
  const before = design && planned?.pick.job !== DESIGN_JOB ? undefined : planned;
  let pick: Pick;
  let second: Pick | undefined;
  if (before) {
    pick = before.pick;
  } else {
    const findArgs: Record<string, unknown> = { op: 'find', request, count: 2 };
    if (Array.isArray(args.sees)) {
      const sees = args.sees.flatMap((v) => (str(v) ? [str(v)!.slice(0, 40)] : [])).slice(0, 6);
      if (sees.length) findArgs.sees = sees;
    }
    const found = await call(planner, findArgs);
    if (found.isError) return outcomeFromResult(found);
    pick = firstSuggestion(found.structuredContent) ?? DEFAULT_MINDSET;
    const openWords = (found.structuredContent as { basis?: unknown } | undefined)?.basis === 'default';
    if (first && openWords && !design && pick.job !== DESIGN_JOB) {
      second = pick;
      pick = firstPick(first);
    }
    // Words that ask for a design name it as the job. Where only the model says it is one, a mindset found for a photo is used only when the person chose it.
    if (design && pick.job !== DESIGN_JOB) pick = isNamed(pick, request) ? { mindset: pick.mindset, name: pick.name, job: DESIGN_JOB } : DEFAULT_DESIGNER;
    const byKind = design && typeof args.design_kind === 'string' && Object.hasOwn(DESIGNERS, args.design_kind) ? DESIGNERS[args.design_kind] : undefined;
    // A mindset the person named is theirs to choose. The same one keeps the style its words found.
    if (byKind && byKind.mindset !== pick.mindset && !isNamed(pick, request)) {
      second = pick;
      pick = byKind;
    }
  }

  const listed = !isEmpty(list) && !(before && JSON.stringify(before.list) === JSON.stringify(list));
  const planWith = ({ mindset, style, job, own }: Pick): Promise<Raw> => {
    const planArgs: Record<string, unknown> = { op: 'plan', ...(own ? { my_mindset: own } : { mindset }), ...photoArgs, ...marks };
    if (listed) planArgs.checklist = list;
    if (style) planArgs.style = style;
    if (job) planArgs.job = job;
    return goAhead ? planGoingAhead(planner, planArgs, call) : call(planner, planArgs);
  };
  let raw = await planWith(pick);
  // An Editmamei Pro from before the design mindsets doesn't know the one this app chose: the one it found itself plans then.
  // The one the person set to be first may be gone, too.
  const setFirst = first !== undefined && pick.mindset === first;
  if (second && raw.isError && (setFirst || outcomeFromResult(raw).text.includes('"mindset" must be one of'))) {
    pick = second;
    raw = await planWith(pick);
  }
  const plan = outcomeFromResult(raw);
  if (plan.isError) return plan;
  const photo = photoOf(raw.structuredContent);
  if (before && before.request !== request && photo !== before.photo) {
    // Another photo is open now, and the words are not those of that plan either: its mindset was not meant for this one.
    lastPlan.clear();
    return planWithMindset(given, planner, call, lastPlan, goAhead, first, list);
  }
  lastPlan.set({ request, document, image, pick, photo, goAhead, list: listed ? list : before?.list });
  // A plan that still waits for a yes does not hold once the person lets the chat edit.
  if (before && !!before.goAhead === goAhead && photo !== undefined && photo === before.photo) {
    const what = [marks.subject !== undefined ? 'subject' : '', marks.story !== undefined ? 'story elements' : ''].filter(Boolean).join(' and ');
    return {
      ...plan,
      text:
        `Marked the ${what}. The plan you already have (${pick.name}) still holds: carry on with it. ` +
        'To read the whole plan again, call this without subject and story.' +
        (listed ? `\n\n${lastText(raw)}` : '')
    };
  }
  // The whole plan, not the usual cut at MAX_RESULT_TEXT: its later stages (color, sharpening with the settings each
  // filter needs) are the part the model follows last, and a cut plan left it guessing (spike, 12-03).
  const text = fullText(raw) || plan.text;
  return {
    ...plan,
    text: `Mindset: ${pick.name} (${pick.mindset}). Follow this plan for what the user asked.\n\n${text}`
  };
}

/** Most plan text passed on; real plans run about 10 to 15 thousand characters. */
export const MAX_PLAN_TEXT = 40_000;

/** A result's last text part: where a checklist came with a plan, what the engine says of the list. */
const lastText = (raw: Raw): string => fullText({ content: Array.isArray(raw.content) ? raw.content.filter((c) => c?.type === 'text').slice(-1) : [] });

/** A result's text parts joined, cut only at MAX_PLAN_TEXT. */
export function fullText(raw: Raw): string {
  const content = Array.isArray(raw.content) ? (raw.content as Record<string, unknown>[]) : [];
  const text = content
    .map((c) => (c?.type === 'text' && typeof c.text === 'string' ? c.text : ''))
    .filter(Boolean)
    .join('\n');
  return text.length > MAX_PLAN_TEXT ? text.slice(0, MAX_PLAN_TEXT) + '\n[truncated]' : text;
}
