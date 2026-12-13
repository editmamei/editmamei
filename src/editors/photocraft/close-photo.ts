/** close_photo in PhotoCraft. */
import type { PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import { file } from './steps.js';

/**
 * Close a document without saving; returns its name. Closing renumbers the documents after it,
 * so every document's undo marks are dropped (undo by steps restarts from the next edit).
 */
export async function closePhoto(pc: PhotoCraftBackend, index: number): Promise<{ name: string }> {
  const doc = await pc.editing(index);
  const close = file.close(doc.index);
  pc.requireCommands([close.id]);
  await pc.command(close.id, close.params);
  pc.forgetHistory();
  return { name: doc.name };
}
