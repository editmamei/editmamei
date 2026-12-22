/** close_photo in PhotoCraft. */
import {
  PhotoCraftUnansweredError,
  type PhotoCraftBackend,
} from '../../backends/photocraft/backend.js';
import { file } from './steps.js';

/**
 * Close a document without saving; returns its name. Closing renumbers the documents after it,
 * so every document's undo marks are dropped (undo by steps restarts from the next edit).
 */
export async function closePhoto(pc: PhotoCraftBackend, index: number): Promise<{ name: string }> {
  const doc = await pc.editing(index);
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
  return { name: doc.name };
}
