/** The person's selection set aside for a call that needs none, or another one, and put back after. */
import { freeName, type DocReader } from './read.js';
import type { Work } from './work.js';

/** The selection's name while it is set aside. */
export const ASIDE = 'Selection set aside';

/** Saves the selection, and loads it again once the call is over. False when it can't be read. */
async function save(w: Work, read: DocReader): Promise<{ load: { name: string } } | undefined> {
  const taken = await read.savedSelections();
  if (!taken) return undefined;
  const name = freeName(ASIDE, taken);
  w.before.push({
    verb: 'saved_selection',
    op: 'save',
    args: { name },
    undo: { verb: 'saved_selection', op: 'delete', args: { name } },
  });
  return { load: { name } };
}

/** Runs the call with nothing selected. */
export async function withoutSelection(w: Work, read: DocReader): Promise<boolean> {
  const saved = await save(w, read);
  if (!saved) return false;
  w.before.push({
    verb: 'select',
    op: 'none',
    args: {},
    undo: { verb: 'saved_selection', op: 'load', args: saved.load },
  });
  w.adjusted.push('the selection was set aside for this');
  return true;
}

/** Runs the call with the path as the selection. */
export async function withPathSelected(w: Work, read: DocReader): Promise<boolean> {
  const selected = await read.selection();
  if (!selected) return false;
  const saved = selected.has ? await save(w, read) : undefined;
  if (selected.has && !saved) return false;
  const paths = await read.paths();
  w.before.push({
    verb: 'path',
    op: 'to_selection',
    // A saved path goes by its name; without one it is the path being drawn.
    args: paths?.length === 1 ? { path: paths[0] } : {},
    undo: saved
      ? { verb: 'saved_selection', op: 'load', args: saved.load }
      : { verb: 'select', op: 'none', args: {} },
  });
  return true;
}
