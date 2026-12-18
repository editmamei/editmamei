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
  // Connected first: the folder PhotoCraft grants is known only then (see writeRoot).
  await pc.connect();
  if (!pc.insideWriteRoot(path)) {
    throw new PhotoCraftError(
      `path must be inside the PhotoCraft output folder (${pc.writeRoot || 'none granted'}).`,
      'bad_input'
    );
  }
  const full = isAbsolute(path) ? path : pc.writePath(path);
  mkdirSync(dirname(full), { recursive: true });
  const doc = await pc.editing(index);
  const layered = /\.(psd|psb|pcraft)$/i.test(full);
  const lossy = /\.(jpe?g|webp)$/i.test(full);
  const { outcome: r, qualityApplied } = await pc.exportCall<{
    path?: string;
    warnings?: string[];
  }>(layered ? 'doc_save' : 'doc_export', { path: full }, lossy ? (quality ?? 92) : undefined);
  const warnings = [...(r.data?.warnings ?? [])];
  if (lossy && quality !== undefined && !qualityApplied) {
    warnings.push(
      `PhotoCraft exported with its own quality setting, not ${quality}: the PhotoCraft window uses its export settings.`
    );
  }
  return { name: doc.name, path: r.data?.path ?? full, warnings };
}
