/**
 * An edit that names what it is for (`on`, `not_on`): the thing is selected for that one call, and
 * the person's own selection is put back after it. A thing that isn't found stops the call before
 * anything changes: the edit never lands on the main subject, or on the whole photo, instead.
 */
import { knownObject } from '../../detection/object-labels.js';
import { VerbError } from '../types.js';
import { setAside } from './aside.js';
import type { Box, DocReader } from './read.js';
import { without, type Args, type SideCall, type Work } from './work.js';

/** The engine's own fields: no editor's binding ever gets them. */
export const TARGET_FIELDS = ['on', 'not_on'] as const;
type Field = (typeof TARGET_FIELDS)[number];

const SUBJECT = /^(main )?(subject|object|thing|foreground)$/i;
const BACKGROUND = /^(background|backdrop|surroundings)$/i;
const SKY = /^(sky|skies)$/i;

const other = (f: Field): Field => (f === 'on' ? 'not_on' : 'on');

const words = (v: unknown): string =>
  typeof v === 'string' ? v.trim().replace(/^(the|a|an|my|this|that)(\s+|$)/i, '') : '';

/** The field a call names its target with. */
function named(args: Args): Field | undefined {
  return TARGET_FIELDS.find((f) => words(args[f]) !== '');
}

/** What the call names, and which way: the same words for the same target. */
export function thingIn(args: Args): string | undefined {
  const field = named(args);
  return field && words(args[field]);
}

/** Whether the call names what it is for, so its document has to be looked at first. */
export const aims = (args: Args): boolean => named(args) !== undefined;

/**
 * Puts right what a call says of its target before the rules see it. A field naming nothing is left
 * out, and `invert_mask` turns the target around: said with the other field instead.
 */
export function settleTarget(w: Work): void {
  for (const f of TARGET_FIELDS) {
    if (w.args[f] === undefined || words(w.args[f])) continue;
    w.replace(without(w.args, [f]), `${f} left out (it names nothing)`);
  }
  if (words(w.args.on) && words(w.args.not_on)) {
    throw new VerbError(
      `${NOTHING}on and not_on together say two things. Give one of them, or select the part with select (combine=subtract takes a thing out) and send this call without either.`,
      'bad_input',
      { fields: [...TARGET_FIELDS] }
    );
  }
  const field = named(w.args);
  if (!field || w.args.invert_mask !== true) return;
  const to = other(field);
  w.replace(
    { ...without(w.args, [field, 'invert_mask']), [to]: w.args[field] },
    `${field} with invert_mask read as ${to}`
  );
}

/** What the call was confined to, for its answer. */
export interface Aimed {
  field: Field;
  thing: string;
  /** The plainer name the finder was asked for. */
  lookedFor?: string;
  box?: Box;
}

const NOTHING = 'Nothing was changed: ';

/** What to do about a thing the editor didn't find. */
const elsewise = (field: Field): string =>
  ` Look at a preview, box it with select mode=object region={x, y, width, height}${field === 'not_on' ? ' invert=true' : ''}, then send this call without ${field}.`;

const WHICH: Readonly<Record<string, string>> = {
  left: 'leftmost',
  leftmost: 'leftmost',
  right: 'rightmost',
  rightmost: 'rightmost',
  top: 'topmost',
  topmost: 'topmost',
  upper: 'topmost',
  bottom: 'bottommost',
  bottommost: 'bottommost',
  lower: 'bottommost',
  biggest: 'largest',
  largest: 'largest',
  smallest: 'smallest',
};
const SIDE = /^(.+?),? (?:on|at|to) the (left|right|top|bottom)(?: side)?$/i;
const ALL_BUT = /^(?:everything|anything|all)(?: else)? (?:but|except|besides)(?: for)? (.+)$/i;
/** Words that tie one thing to another: the last word is then not the thing that is meant. */
const JOINED =
  /['’]s?\s|\b(of|on|in|at|to|by|with|without|and|or|but|except|not|from|under|over|above|below|behind|before|beside|near|next|around|between|against|inside|outside)\b/i;

interface Finding {
  op: string;
  args: Args;
  /** Everything but what the finder finds is meant. */
  turned?: true;
  lookedFor?: string;
}

/** The selecting call for a thing. `phrases`: the editor's finder takes any words, not only names it knows. */
function finding(thing: string, phrases: boolean): Finding {
  const but = ALL_BUT.exec(thing);
  if (but) {
    const f = finding(words(but[1]), phrases);
    const { turned, ...rest } = f;
    return turned ? rest : { ...rest, turned: true };
  }
  if (SUBJECT.test(thing)) return { op: 'subject', args: {} };
  if (BACKGROUND.test(thing)) return { op: 'subject', args: {}, turned: true };
  if (SKY.test(thing)) return { op: 'sky', args: {} };
  let label = thing;
  let which: string | undefined;
  const side = SIDE.exec(thing);
  const first = /^(\S+)\s+(.+)$/.exec(thing);
  if (side) {
    label = side[1]!;
    which = WHICH[side[2]!.toLowerCase()];
  } else if (first && Object.hasOwn(WHICH, first[1]!.toLowerCase())) {
    label = first[2]!;
    which = WHICH[first[1]!.toLowerCase()];
  }
  let lookedFor: string | undefined;
  const last = label.split(/\s+/).at(-1)!;
  // "red car" is looked for as "car"; "shadow of the dog" is no dog.
  if (!phrases && !knownObject(label) && !JOINED.test(label) && knownObject(last)) {
    label = lookedFor = last;
  }
  return {
    op: 'named_object',
    args: { label, ...(which ? { which } : {}) },
    ...(lookedFor ? { lookedFor } : {}),
  };
}

/** How many of the thing the finder saw: editors say it as a number, or beside the one they took. */
function countOf(found: unknown): number {
  const n = Number(typeof found === 'object' && found ? (found as Args).of : found);
  return Number.isFinite(n) ? n : 1;
}

/**
 * Puts the selecting call before the edit, and takes the target out of the edit's own fields.
 * Undefined when the call names none.
 */
export async function aim(
  verb: string,
  w: Work,
  read: DocReader,
  phrases = false
): Promise<Aimed | undefined> {
  const field = named(w.args);
  if (!field) return undefined;
  const thing = words(w.args[field]);
  const { op, args, lookedFor, turned } = finding(thing, phrases);
  const aimed: Aimed = { field, thing, ...(lookedFor ? { lookedFor } : {}) };
  const invert = (field === 'not_on') !== (turned === true);
  if (!read.can('select', op)) {
    const instead = op === 'subject' ? `Name the thing instead, like "dog" or "person".` : '';
    throw new VerbError(
      `${NOTHING}this editor can't find ${op === 'named_object' ? 'things by name' : `the ${op}`} itself. ${instead}${elsewise(field)}`,
      'unsupported_field',
      { fields: [field] }
    );
  }
  // A reason that names another way to select knows more than the general advice does.
  const refuse = (why: string): string =>
    `${NOTHING}${thing} could not be selected.${why ? ` ${why.trim()}` : ''}${
      why.includes('mode=')
        ? ` Then send this call without ${field}${field === 'not_on' ? ', with the thing left out of the selection' : ''}.`
        : elsewise(field)
    }`;

  w.asked ??= w.args;
  w.args = {
    ...without(w.args, [...TARGET_FIELDS]),
    ...(verb === 'layer_mask' ? { source: 'selection' } : {}),
  };
  const back = await setAside(w, read);
  const select: SideCall = {
    verb: 'select',
    op,
    args: {
      ...args,
      combine: 'replace',
      // A hard edge shows; a pixel of softness is what a photo has.
      feather_px: 1,
      ...(invert ? { invert: true } : {}),
    },
    undo: back ?? { verb: 'select', op: 'none', args: {} },
    // One that found nothing may have dropped the selection all the same.
    undoAlways: true,
    refuse,
    async check(result, now) {
      const count = op === 'named_object' ? countOf(result.found) : 1;
      if (count > 1 && args.which === undefined) {
        const label = String(args.label);
        return `There are ${count} (${label}), and ${field} takes one. Say which, like ${field}="left ${label}" or "largest ${label}", or select them one by one with select mode=named_object which=0, 1 and so on, combine=add.`;
      }
      const selected = await now.selection();
      if (!selected) return "What is selected now can't be read.";
      if (!selected.has) return 'Nothing was found.';
      if (!invert && selected.box) aimed.box = selected.box;
      return undefined;
    },
  };
  w.before.push(select);
  return aimed;
}

/** What the answer says of the target. `restored`: the selection there was is back. */
export function toldOf(
  { field, thing, lookedFor, box }: Aimed,
  restored: boolean
): { text: string; target: Args } {
  const as = lookedFor ? ` (looked for as "${lookedFor}")` : '';
  const where = box ? `, found at x ${box.x}, y ${box.y}, ${box.width} x ${box.height} px` : '';
  const back = restored ? ' What was selected before is as it was.' : '';
  return {
    text:
      field === 'on'
        ? `Only on: ${thing}${as}${where}.${back}`
        : `On everything but: ${thing}${as}.${back}`,
    target: {
      [field]: thing,
      ...(lookedFor ? { looked_for: lookedFor } : {}),
      ...(box ? { box } : {}),
    },
  };
}
