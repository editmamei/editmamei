/** open_photo in PhotoCraft. */
import { PhotoCraftError, type PhotoCraftBackend } from '../../backends/photocraft/backend.js';

export interface Opened {
  index: number;
  name: string;
  width: number;
  height: number;
  warnings: string[];
}

/** Open a file and return the document it became (the active one). */
export async function openPhoto(pc: PhotoCraftBackend, path: string): Promise<Opened> {
  await pc.ensureNoDialog();
  const r = await pc.call<{ warnings?: string[] }>('doc_open', { path });
  const s = await pc.session();
  const doc = s.documents.find((d) => d.index === s.active);
  if (!doc) {
    throw new PhotoCraftError(
      `PhotoCraft opened ${path} but lists no active document.`,
      'command_failed'
    );
  }
  return {
    index: doc.index,
    name: doc.name,
    width: doc.width,
    height: doc.height,
    warnings: r.data?.warnings ?? [],
  };
}
