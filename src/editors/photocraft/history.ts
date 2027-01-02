/**
 * history in PhotoCraft. Undo and redo count verb calls, not History rows: the backend records how
 * many rows each call added, and undo steps back over the last calls' rows in one step
 * (`history.selectState`, which keeps the later rows redoable). Checkpoints are PhotoCraft
 * snapshots.
 */
import { PhotoCraftError, type PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import { history } from './steps.js';

export interface Moved {
  /** How many verb calls were undone or redone. */
  count: number;
  /** The History row the document is at now. */
  state: string;
}

const CHANGED =
  "PhotoCraft's History has changed since the last Editmamei edit (edited by hand), so undo by " +
  'steps would take back the wrong work. Use history checkpoint and restore instead. Nothing was changed.';

const sum = (a: number[]) => a.reduce((t, n) => t + n, 0);

export async function undo(pc: PhotoCraftBackend, index: number, steps = 1): Promise<Moved> {
  await pc.editing(index);
  const { calls, changed } = await pc.callHistory(index);
  if (changed) throw new PhotoCraftError(CHANGED, 'bad_input');
  if (!calls?.done.length || !calls.last) {
    throw new PhotoCraftError(
      calls?.lost
        ? "PhotoCraft's History is full of rows with the same names, so Editmamei can't tell " +
            'which rows the last edit made. Use history checkpoint and restore instead. Nothing was changed.'
        : calls?.unanswered
          ? "PhotoCraft didn't answer in time during an Editmamei edit, so how much of it was made " +
            "is unknown and undo by steps can't go back past it. Check the document, or use history " +
            'checkpoint and restore. Nothing was changed.'
          : 'Nothing to undo: no edit made through Editmamei in this document this session.',
      'bad_input'
    );
  }
  const n = Math.min(steps, calls.done.length);
  const to = calls.last.names.length - 1 - sum(calls.done.slice(-n));
  if (to < 0) {
    throw new PhotoCraftError(
      'Those edits are older than the 50 states PhotoCraft keeps in its History. Use history ' +
        'checkpoint and restore instead. Nothing was changed.',
      'bad_input'
    );
  }
  const s = history.selectState(to);
  await pc.command(s.id, s.params);
  calls.undone.push(...calls.done.splice(-n).reverse());
  calls.last = await pc.readHistory();
  return { count: n, state: calls.last.names[calls.last.names.length - 1] ?? '' };
}

export async function redo(pc: PhotoCraftBackend, index: number, steps = 1): Promise<Moved> {
  await pc.editing(index);
  const { calls, changed } = await pc.callHistory(index);
  if (changed) throw new PhotoCraftError(CHANGED, 'bad_input');
  if (!calls?.undone.length || !calls.last) {
    throw new PhotoCraftError('Nothing to redo.', 'bad_input');
  }
  const n = Math.min(steps, calls.undone.length);
  const back = calls.undone.splice(-n).reverse();
  const s = history.selectState(calls.last.names.length - 1 + sum(back));
  await pc.command(s.id, s.params);
  calls.done.push(...back);
  calls.last = await pc.readHistory();
  return { count: n, state: calls.last.names[calls.last.names.length - 1] ?? '' };
}

/** A checkpoint id: `editmamei-<snapshot>`, the form the other editors' checkpoints take. */
const CHECKPOINT = /^editmamei-(\d+)$/;

/** A snapshot of the document now; its id restores it. */
export async function checkpoint(pc: PhotoCraftBackend, index: number): Promise<{ id: string }> {
  const doc = await pc.editing(index);
  const s = history.newSnapshot(`Editmamei checkpoint ${new Date().toISOString().slice(11, 19)}`);
  const r = await pc.command<{ snapshot: number }>(s.id, s.params);
  const id = `editmamei-${r.snapshot}`;
  pc.keepCheckpoint(doc, id);
  return { id };
}

function snapshotId(id: string): number {
  const m = CHECKPOINT.exec(id);
  if (!m) {
    throw new PhotoCraftError(
      `${id} is not a PhotoCraft checkpoint id (they look like editmamei-3).`,
      'bad_input'
    );
  }
  return Number(m[1]);
}

/** Return the document to a checkpoint, as a new History row (undo takes it back). */
export async function restore(pc: PhotoCraftBackend, index: number, id: string): Promise<void> {
  await pc.editing(index);
  await pc.run('Restore checkpoint', [history.selectSnapshot(snapshotId(id))]);
}

export async function deleteCheckpoint(
  pc: PhotoCraftBackend,
  index: number,
  id: string
): Promise<void> {
  const doc = await pc.editing(index);
  const s = history.deleteSnapshot(snapshotId(id));
  await pc.command(s.id, s.params);
  pc.dropCheckpoint(doc, id);
}
