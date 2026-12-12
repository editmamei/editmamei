/** close_photo in PhotoCraft. */
import type { PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import { file } from './steps.js';

/** Close a document without saving; returns its name. */
export async function closePhoto(pc: PhotoCraftBackend, index: number): Promise<{ name: string }> {
  const doc = await pc.editing(index);
  await pc.run(`Close ${doc.name}`, [file.close(doc.index)]);
  return { name: doc.name };
}
