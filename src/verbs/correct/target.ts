/**
 * An edit that names what it is for (`on`, `not_on`): the thing is selected for that one call, and
 * the person's own selection is put back after it. A thing that isn't found stops the call before
 * anything changes: the edit never lands on the main subject, or on the whole photo, instead.
 */
import { knownObject } from '../../detection/object-labels.js';
import { VerbError, type EditorId } from '../types.js';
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
  typeof v === 'string' ? v.trim().replace(/^(the|a|an|my|this|that)\s+/i, '') : '';

/** The field a call names its target with. */
function named(args: Args): Field | undefined {
  return TARGET_FIELDS.find((f) => words(args[f]) !== '');
}

/** Whether the call names what it is for, so its document has to be looked at first. */
export const aims = (args: Args): boolean => named(args) !== undefined;

/** `invert_mask` beside a target turns the target around: said with the other field instead. */
export function settleTarget(w: Work): void {
  const field = named(w.args);
  if (!field || w.args.invert_mask !== true) return;
  const to = other(field);
  w.replace(
    { ...without(w.args, [field, to, 'invert_mask']), [to]: w.args[field] },
    `${field} with invert_mask read as ${to}`
  );
}

/** What the call was confined to, for its answer. */
export interface Aimed {
  field: Field;
  thing: string;
  box?: Box;
}

const NOTHING = 'Nothing was changed: ';

/** What to do about a thing the editor didn't find. */
const elsewise = (field: Field): string =>
  ` Look at a preview, box it with select mode=object region={x, y, width, height}${field === 'not_on' ? ' invert=true' : ''}, then send this call without ${field}.`;

/** The selecting call for a thing; `asked` is what the finder is asked for when it isn't the thing itself. */
function finding(
  thing: string,
  editor: EditorId | undefined
): { op: string; args: Args; asked?: string; turned?: true } {
  if (SUBJECT.test(thing)) return { op: 'subject', args: {} };
  if (BACKGROUND.test(thing)) return { op: 'subject', args: {}, turned: true };
  if (SKY.test(thing)) return { op: 'sky', args: {} };
  // Photoshop's finder goes by plain names, so "red car" is looked for as "car".
  const last = thing.split(/\s+/).at(-1) ?? '';
  if (editor === 'photoshop' && !knownObject(thing) && knownObject(last)) {
    return { op: 'named_object', args: { label: last }, asked: last };
  }
  return { op: 'named_object', args: { label: thing } };
}

/**
 * Puts the selecting call before the edit, and takes the target out of the edit's own fields.
 * Undefined when the call names none.
 */
export async function aim(
  verb: string,
  w: Work,
  read: DocReader,
  editor: EditorId | undefined
): Promise<Aimed | undefined> {
  const field = named(w.args);
  if (!field) return undefined;
  const thing = words(w.args[field]);
  const aimed: Aimed = { field, thing };
  const { op, args, asked, turned } = finding(thing, editor);
  const invert = (field === 'not_on') !== (turned === true);
  if (!read.can('select', op)) {
    const other = op === 'subject' ? `Name the thing instead, like "dog" or "person".` : '';
    throw new VerbError(
      `${NOTHING}this editor can't find ${op === 'named_object' ? 'things by name' : `the ${op}`} itself. ${other}${elsewise(field)}`,
      'unsupported_field',
      { fields: [field] }
    );
  }
  const refuse = (why: string): string =>
    `${NOTHING}${thing} could not be selected.${why ? ` ${why.trim()}` : ''}${elsewise(field)}`;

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
      const found = Number(result.found);
      if (asked && found > 1) {
        return `There are ${found} of them (${asked}), and which one is ${thing} can't be told here.`;
      }
      const selected = await now.selection();
      if (selected && !selected.has) return 'Nothing was found.';
      if (!invert && selected?.box) aimed.box = selected.box;
      return undefined;
    },
  };
  w.before.push(select);
  return aimed;
}

/** What the answer says of the target: the words, and where it was found. */
export function toldOf({ field, thing, box }: Aimed): { text: string; target: Args } {
  const where = box ? `, found at x ${box.x}, y ${box.y}, ${box.width} x ${box.height} px` : '';
  return {
    text:
      field === 'on'
        ? `Only on: ${thing}${where}. What was selected before is as it was.`
        : `On everything but: ${thing}. What was selected before is as it was.`,
    target: { [field]: thing, ...(box ? { box } : {}) },
  };
}
