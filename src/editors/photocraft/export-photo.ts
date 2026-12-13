/** export_photo in PhotoCraft. */
import { mkdirSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { PhotoCraftError, type PhotoCraftBackend } from '../../backends/photocraft/backend.js';

export interface Exported {
  name: string;
  path: string;
  warnings: string[];
}

/**
 * Save a document. The extension picks the format: .psd/.psb/.pcraft keep layers (and the open
 * document becomes that file); any other format is a flattened copy. The path must be inside the
 * engine's PhotoCraft write root; a relative path is taken inside it.
 */
export async function exportPhoto(
  pc: PhotoCraftBackend,
  index: number,
  path: string,
  quality?: number
): Promise<Exported> {
  if (!pc.insideWriteRoot(path)) {
    throw new PhotoCraftError('path must be inside the PhotoCraft output folder.', 'bad_input');
  }
  const full = isAbsolute(path) ? path : pc.writePath(path);
  mkdirSync(dirname(full), { recursive: true });
  const doc = await pc.editing(index);
  const layered = /\.(psd|psb|pcraft)$/i.test(full);
  const r = await pc.call<{ path?: string; warnings?: string[] }>(
    layered ? 'doc_save' : 'doc_export',
    {
      path: full,
      // Bridge mode exports with the app's own settings and refuses a quality.
      ...(pc.config.mode === 'headless' && /\.(jpe?g|webp)$/i.test(full)
        ? { quality: quality ?? 92 }
        : {}),
    }
  );
  return { name: doc.name, path: r.data?.path ?? full, warnings: r.data?.warnings ?? [] };
}
