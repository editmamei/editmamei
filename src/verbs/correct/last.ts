/**
 * `replace_last`: an edit made again with other settings, in one call. The call takes back the last
 * edit on the photo and makes this one in its place, but only when that last edit was made by the
 * same verb, in the same conversation, with nothing after it. Anything else is refused, so it never
 * takes back work it didn't make.
 */
import type { EditorAdapter } from '../types.js';

/** The verbs whose edits get tried again with other values. */
export const REPLACING: ReadonlySet<string> = new Set([
  'add_adjustment',
  'add_effect',
  'crop',
  'fill',
  'layer_mask',
  'place_image',
  'retouch',
  'shape',
  'text',
  'transform_layer',
]);

/** Verbs with ops that change what the last edit made: with one of those it has to stay. */
export const SAME_OP_ONLY: ReadonlySet<string> = new Set(['text', 'layer_mask']);

export const REPLACE_LAST = 'replace_last';

export const replaceLastField = {
  type: 'boolean',
  description:
    'true takes back the last edit, when it was this same tool, and makes this one in its place: one call instead of history op=undo and another. Give every field; positions are in the photo as it was before that edit. Default false.',
} as const;

/** Whether an editor has an undo the engine can count, which replacing needs. */
export const canReplace = (a: EditorAdapter | undefined): boolean =>
  a?.undoable !== undefined && a.bindings.history?.undo !== undefined;

/** Photos kept: the longest unused go first. */
const MOST = 100;

export interface LastEdit {
  /** The conversation that made it. */
  by: string | undefined;
  verb: string;
  op: string;
  /** How many calls could be undone once it was made. */
  count: number;
  /** An undo has taken it back since. */
  undone?: true;
}

/** The last edit on each photo, as long as nothing came after it. */
export class LastEdits {
  private readonly photos = new Map<string, LastEdit>();

  get(document: string): LastEdit | undefined {
    return this.photos.get(document);
  }

  /** `count` calls can be undone now, `before` could before this one. */
  made(document: string, edit: LastEdit, before: number | undefined): void {
    this.photos.delete(document);
    // One that left nothing to undo can't be taken back, and what is under it isn't it.
    if (edit.count <= (before ?? 0)) return;
    this.photos.set(document, edit);
    if (this.photos.size > MOST) this.photos.delete(this.photos.keys().next().value as string);
  }

  /** After an undo, redo or restore. */
  moved(document: string, op: string, steps: unknown): void {
    const last = this.photos.get(document);
    if (!last) return;
    if (op === 'undo' && !last.undone && (Number(steps) || 1) === 1) last.undone = true;
    else if (op === 'undo' || op === 'redo' || op === 'restore') this.photos.delete(document);
  }

  forget(document: string): void {
    this.photos.delete(document);
  }
}

/** "add_adjustment type=curves", as the caller wrote it. */
export const editName = (verb: string, opField: string | undefined, op: string): string =>
  opField ? `${verb} ${opField}=${op}` : verb;
