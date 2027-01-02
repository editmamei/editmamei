/** close_photo in PhotoCraft. */
import {
  PhotoCraftUnansweredError,
  type PhotoCraftBackend,
} from '../../backends/photocraft/backend.js';
import { file } from './steps.js';

/** A document that took a new number. */
export interface MovedPhoto {
  name: string;
  from: number;
  to: number;
}

/**
 * Close a document without saving; returns its name, and the documents that took a new number
 * ('unknown' when they may have and the list does not show it). Closing renumbers the documents
 * after it, so every document's undo marks are dropped (undo by steps restarts from the next edit).
 */
export async function closePhoto(
  pc: PhotoCraftBackend,
  index: number
): Promise<{ name: string; moved: MovedPhoto[] | 'unknown' }> {
  const doc = await pc.editing(index);
  const before = (await pc.session()).documents;
  const close = file.close(doc.index);
  pc.requireCommands([close.id]);
  try {
    await pc.command(close.id, close.params);
  } catch (e) {
    // It may still close, and renumber the rest.
    if (e instanceof PhotoCraftUnansweredError) pc.forgetHistory();
    throw e;
  }
  pc.forgetHistory();
  const later = before.filter((d) => d.index > doc.index);
  if (!later.length) return { name: doc.name, moved: [] };
  const now = (await pc.session().catch(() => undefined))?.documents;
  const moved = later.map((d) => ({ name: d.name, from: d.index, to: d.index - 1 }));
  const shown =
    now?.length === before.length - 1 &&
    moved.every((m) => now.find((d) => d.index === m.to)?.name === m.name);
  return { name: doc.name, moved: shown ? moved : 'unknown' };
}
