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

/**
 * Open a file as a document of its own, to read from and then close. Refused when PhotoCraft
 * shows a document that was already open instead (the same file opened twice comes back as its
 * open document): closing that one would throw away the person's work.
 */
export async function openNew(pc: PhotoCraftBackend, path: string): Promise<Opened> {
  const before = (await pc.session()).documents.length;
  const opened = await openPhoto(pc, path);
  const after = (await pc.session()).documents.length;
  if (after !== before + 1 || opened.index < before) {
    throw new PhotoCraftError(
      `${opened.name} is already open in PhotoCraft, so it can't be opened again to read from. Save and close it there first, or use a copy of the file. Nothing was changed.`,
      'bad_input'
    );
  }
  return opened;
}
