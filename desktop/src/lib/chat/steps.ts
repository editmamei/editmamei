// How the conversation is laid out: each message on its own, except a run of tool calls, which folds into one row of
// steps that opens to show each card. A reply with nothing in it but its calls shows nothing, so it does not break a run;
// neither does a call held back while its tools loaded.
import { CHECK_TOOL, LIST_TOOL, photosOf } from './checklist';
import { LOAD_TOOLS } from './families';
import { GENERAL_PLAN_TOOL, MINDSET_TOOL, PLAN_VERB } from './preplan';
import { toVerbCall } from './small-tools';
import { ADD_PHOTO_TOOL, FIND_PHOTOS_TOOL, GET_PHOTO_TOOL } from './tools';
import type { ChatMsg, ImagePart, ToolCall } from './types';

type Tool = Extract<ChatMsg, { role: 'tool' }>;

/** A tool call and where it is in the conversation. */
export interface Step {
  m: Tool;
  i: number;
}

export type ConversationItem = { kind: 'message'; m: ChatMsg; i: number } | { kind: 'steps'; steps: Step[] };

/** Fewer calls than this in a row show as cards of their own. */
export const FOLD_FROM = 2;

/** A reply that shows nothing: no text, no error, only its calls. */
const silent = (m: ChatMsg) => m.role === 'assistant' && !m.text && !m.error;

/**
 * A call held back while its tools loaded (families.ts): the model calls again at once, and that call is the step, so
 * this one shows nothing and is not counted as one that didn't work.
 */
export const heldWhileLoading = (m: ChatMsg): boolean =>
  m.role === 'tool' && !m.pending && m.isError && m.loaded !== undefined;

export function conversationItems(messages: readonly ChatMsg[]): ConversationItem[] {
  const out: ConversationItem[] = [];
  let run: Step[] = [];
  const flush = () => {
    if (run.length >= FOLD_FROM) out.push({ kind: 'steps', steps: run });
    else for (const s of run) out.push({ kind: 'message', m: s.m, i: s.i });
    run = [];
  };
  messages.forEach((m, i) => {
    if (heldWhileLoading(m) || silent(m)) return;
    if (m.role === 'tool') run.push({ m, i });
    else {
      flush();
      out.push({ kind: 'message', m, i });
    }
  });
  flush();
  return out;
}

/** Calls that ask the person to choose by eye: which letters they like. The last three are the small tools for the first. */
const TO_CHOOSE_FROM: ReadonlySet<string> = new Set(['make_font', 'draw_font', 'font_from_photo', 'change_font']);

/** The verb whose pictures are the answer: the photo before and after its edits. */
const COMPARE = 'compare';

/** A picture shown in full, and what it is when there are two. */
export interface ShownPicture {
  image: ImagePart;
  caption?: 'Before' | 'After';
}

/**
 * The pictures an answer is about, which show in full and stay in view when their row of steps is folded. A preview is
 * not one: the model takes many to check its own work.
 */
export function picturesToShow(m: Tool): ShownPicture[] {
  if (m.pending || m.isError) return [];
  if (TO_CHOOSE_FROM.has(m.name)) return m.images.slice(0, 1).map((image) => ({ image }));
  if (m.name !== COMPARE) return [];
  const [before, after] = m.images;
  return m.images.length === 2
    ? [{ image: before, caption: 'Before' }, { image: after, caption: 'After' }]
    : m.images.map((image) => ({ image }));
}

/**
 * The verbs whose answer shows the whole photo or design as the call left it. A test holds this against the engine's own
 * list (src/verbs/correct/looks.ts): a verb of that list is here or in NOT_WHOLE.
 */
export const SHOW_THE_WHOLE: ReadonlySet<string> = new Set([
  'open_photo',
  'history',
  'crop',
  'canvas_size',
  'transform_image',
  'convert_mode',
  'add_adjustment',
  'add_effect',
  'manage_filters',
  'develop',
  'match_layer',
  'layer',
  'layer_mask',
  'layer_style',
  'smart_object',
  'transform_layer',
  'warp_layer',
  'place_image',
  'apply_image',
  'relight',
  'replace_sky',
  'text',
  'shape',
  'path',
  'paint',
  'fill',
  'apply_look',
  'remove_object',
  'recolor',
  'crop_for_platform',
  'product_shot'
]);

/** The engine's other verbs that change the look, and why their picture is not the result. */
export const NOT_WHOLE: Readonly<Record<string, string>> = {
  retouch: 'shows the repaired part',
  mark_up: 'its panel shows the photo',
  actions: 'never runs in the chat'
};

/** The calls that leave the look as it was: a picture taken before one is still the photo. Their own pictures show something else. */
export const SAME_LOOK: ReadonlySet<string> = new Set([
  'status',
  'tool_guide',
  'list_folder',
  'inspect',
  'get_histogram',
  'compare',
  'selection_preview',
  'find_objects',
  'read_scene',
  'select',
  'modify_selection',
  'saved_selection',
  'guides',
  'resize',
  'bake',
  'export_photo',
  'close_photo',
  'my_mindset',
  'my_looks',
  'check_listing',
  'make_font',
  'make_sound',
  'report_problem',
  'request_upload',
  'my_photos',
  'share_edit',
  // The app's own tools.
  LOAD_TOOLS,
  LIST_TOOL,
  GENERAL_PLAN_TOOL,
  FIND_PHOTOS_TOOL,
  GET_PHOTO_TOOL,
  ADD_PHOTO_TOOL
]);

/** The same for single ops of the verbs in SHOW_THE_WHOLE, as `verb op`. */
export const SAME_LOOK_OPS: ReadonlySet<string> = new Set([
  'apply_image calculations',
  'layer merge_visible',
  'layer stamp_visible',
  'layer flatten',
  'layer rasterize',
  'layer copy_selection',
  'layer_mask apply',
  'smart_object convert',
  'path create',
  'path from_selection',
  'path to_selection',
  'path clip',
  'path delete',
  'path list',
  'history checkpoint',
  'history delete',
  'layer_style list',
  'manage_filters list',
  'develop read_layer',
  'relight preview',
  'replace_sky list_skies',
  'develop read_file',
  'develop list_presets'
]);

/**
 * Ops that leave the look as it was while a call sets nothing but these fields: a rename. Any other field counts as a
 * change, as the engine takes other names for its own ("blend" for blend_mode) and the call here is as the model sent it.
 */
export const SAME_LOOK_FIELDS: Readonly<Record<string, readonly string[]>> = {
  'layer create': ['name', 'opacity', 'blend_mode', 'width_px', 'height_px'],
  'layer set': ['layer', 'name', 'locked'],
  'layer_mask set': ['layer', 'kind', 'linked'],
  'convert_mode default': ['bit_depth', 'screen_lpi', 'screen_angle_degrees', 'dot_shape']
};

/** The fields that only say which call this is, and where. */
const WHERE = ['op', 'document', 'editor'];

/** Whether a call sets nothing but `fields`. A transparent fill is none. */
const setsOnly = (args: Record<string, unknown>, fields: readonly string[]): boolean =>
  Object.entries(args).every(([k, v]) => v === undefined || WHERE.includes(k) || fields.includes(k) || (k === 'fill' && v === 'transparent'));

/** The calls that look at the whole photo or design and change nothing. */
const LOOKS_AT_IT: ReadonlySet<string> = new Set(['preview', 'make_graphic', PLAN_VERB, CHECK_TOOL, MINDSET_TOOL]);

/** What a call says of the look: whether it may have changed it, and its pictures of the whole photo or design. */
interface Look {
  changed: boolean;
  whole: ImagePart[];
}

const SAME: Look = { changed: false, whole: [] };

function lookOf({ name, args }: ToolCall, images: readonly ImagePart[]): Look {
  const op = typeof args.op === 'string' ? args.op : 'default';
  const first = images.slice(0, 1);
  if (LOOKS_AT_IT.has(name)) {
    if (name === 'preview') return setsOnly(args, ['max_px', 'quality']) ? { changed: false, whole: first } : SAME;
    if (name === 'make_graphic') return op === 'preview' ? { changed: false, whole: first } : { changed: true, whole: [] };
    if (name !== CHECK_TOOL && op !== 'review') return SAME;
    // A review of one photo shows it and then parts of it; one of several shows each.
    const { documents } = photosOf(args) ?? {};
    return { changed: false, whole: Array.isArray(documents) && new Set(documents).size > 1 ? [...images] : first };
  }
  const key = `${name} ${op}`;
  if (SAME_LOOK.has(name) || SAME_LOOK_OPS.has(key)) return SAME;
  const harmless = Object.prototype.hasOwnProperty.call(SAME_LOOK_FIELDS, key) ? SAME_LOOK_FIELDS[key] : undefined;
  if (harmless && setsOnly(args, harmless)) return SAME;
  // Only a relight that was carried out shows the photo: a try of it keeps nothing.
  const shows = name === 'relight' ? op === 'render' : SHOW_THE_WHOLE.has(name);
  return { changed: true, whole: shows ? first : [] };
}

/** A failed call that says it did nothing: refused by the chat or by the engine. */
const DID_NOTHING = /^Not run\b|^Plan mode is on\b|^The user declined\b|\bis not available in the chat\.|\bNothing was (?:changed|done)\b/;
/** The engine did something around the call, and may not have undone it, whatever else the text says. */
const DID_SOMETHING = /\btaken back\b|\bputting things back failed\b/;
/** Verbs that run several steps: one that says it did nothing can follow one that worked. */
const SEVERAL_STEPS: ReadonlySet<string> = new Set([
  'run_steps',
  'batch',
  'apply_look',
  'product_shot',
  'crop_for_platform',
  'recolor',
  'remove_object'
]);

/**
 * Whether a failed call may have changed the photo all the same: an editor that stopped answering can have done the work.
 * Only a call that says it did nothing, or one that changes nothing anyway, is sure to have left it.
 */
function mayHaveChanged(m: Tool, call: ToolCall): boolean {
  if (m.approval?.state === 'denied' || heldWhileLoading(m) || !lookOf(call, []).changed) return false;
  return SEVERAL_STEPS.has(call.name) || DID_SOMETHING.test(m.text) || !DID_NOTHING.test(m.text);
}

/** Whether a comparison showed the whole photo as it is now. */
const comparedWhole = (m: Tool): boolean => m.name === COMPARE && setsOnly(m.args, ['channels', 'max_px', 'include_previews']) && picturesToShow(m).length > 0;

/** The result of the calls of one turn, newest first: none when it is not known, or in full view already. */
function resultOf(calls: readonly Tool[]): ImagePart[] | undefined {
  let found: ImagePart[] | undefined;
  /** What was found is not the photo a comparison shows: a layout, or several photos. */
  let apart = false;
  for (const m of calls) {
    if (m.pending) return undefined;
    const call = toVerbCall({ id: m.callId, name: m.name, args: m.args });
    if (m.isError) {
      if (mayHaveChanged(m, call)) return found;
      continue;
    }
    if (comparedWhole(m)) return apart ? found : undefined;
    if (!found && TO_CHOOSE_FROM.has(m.name) && m.images.length) return undefined;
    const look = lookOf(call, m.images);
    if (!found && look.whole.length) {
      found = look.whole;
      apart = call.name === 'make_graphic' || found.length > 1;
    }
    // What came before a change shows another look: it is no result, and no repeat of this one.
    if (look.changed) return found;
  }
  return found;
}

/**
 * The finished result of each turn, by the index of the reply it shows above: the newest picture of the whole photo or
 * design. Nothing when the look may have changed since, or when it shows in full already. The app decides this, so it is
 * the same with every model. `running`: the last turn is not over, so its result is not known.
 */
export function finishedPictures(messages: readonly ChatMsg[], running: boolean): Map<number, ImagePart[]> {
  const out = new Map<number, ImagePart[]>();
  let reply = -1;
  let over = !running;
  let calls: Tool[] = [];
  const close = () => {
    const shown = reply < 0 ? undefined : resultOf(calls);
    if (shown) out.set(reply, shown);
    reply = -1;
    calls = [];
  };
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'user') {
      close();
      over = true;
    } else if (m.role === 'assistant') {
      // The reply that ends a turn is the last of it, with words and no calls.
      if (over && m.text && !m.error && !m.toolCalls.length) reply = i;
      if (!silent(m)) over = false;
    } else if (m.role === 'tool') {
      over = false;
      if (reply >= 0) calls.push(m);
    }
  }
  close();
  return out;
}

/** The small picture of a call: of a comparison, the photo as it is now. */
export const thumbnail = (m: Tool): ImagePart | undefined => m.images.at(m.name === COMPARE ? -1 : 0);

/** What a folded row shows. */
export interface StepsSummary {
  count: number;
  failed: number;
  /** A call is still running. */
  running: boolean;
  /** A call waits for the person's answer: the row stays open, so the question shows. */
  asking: boolean;
  /** The newest call, which the row names. */
  newest: Tool;
  /** The newest picture a call returned. */
  image?: ImagePart;
}

export function stepsSummary(steps: readonly Step[]): StepsSummary {
  const tools = steps.map((s) => s.m);
  const done = tools.filter((t) => !t.pending);
  const pictured = [...tools].reverse().find((t) => t.images.length);
  return {
    count: tools.length,
    failed: done.filter((t) => t.isError && t.approval?.state !== 'denied').length,
    running: tools.some((t) => t.pending),
    asking: tools.some((t) => t.approval?.state === 'asking'),
    newest: tools[tools.length - 1],
    image: pictured && thumbnail(pictured)
  };
}

/**
 * Whether a row of steps shows open. A call waiting for the person's answer always opens it, so the question shows.
 * Otherwise the person's own choice holds while new calls arrive; a row they never touched stays folded.
 */
export const stepsOpen = (own: boolean | undefined, asking: boolean): boolean => asking || (own ?? false);

/** How close to the end, in pixels, still counts as reading the newest message. */
export const FOLLOW_SLACK = 48;

/** A scrolling view's position. */
export interface ScrollPlace {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

/** Whether the view is at (or within FOLLOW_SLACK of) the end. */
export const atEnd = (v: ScrollPlace): boolean => v.scrollHeight - v.scrollTop - v.clientHeight <= FOLLOW_SLACK;

/**
 * After a scroll, whether the view keeps up with new messages. Any move up leaves the end, even a small one still
 * inside FOLLOW_SLACK, so a reply that streams fast can't pull the person back down; reaching the end again follows.
 * A move up that leaves the view at the very end is the content getting shorter (a row folded), not the person.
 * `was`: whether it kept up before this scroll. It then still does without a move up: the content can have grown (a
 * picture that loaded) between the move to the end and the word of it.
 */
export function follows(lastTop: number, v: ScrollPlace, was = false): boolean {
  const atVeryEnd = v.scrollHeight - v.scrollTop - v.clientHeight < 1;
  const movedUp = v.scrollTop < lastTop;
  return atVeryEnd || (!movedUp && (was || atEnd(v)));
}

/** The row's count: "3 steps", "3 steps · 1 didn't work". */
export function stepsCountText(s: Pick<StepsSummary, 'count' | 'failed'>): string {
  const n = `${s.count} step${s.count === 1 ? '' : 's'}`;
  return s.failed ? `${n} · ${s.failed} didn't work` : n;
}
