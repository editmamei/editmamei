/** export_photo in PhotoCraft. */
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { PhotoCraftError, type PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import { pathPlatform, windowsNameProblem } from '../../utils/local-path.js';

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
  quality?: number,
  opts: { overwrite?: boolean } = {}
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
  // A bare name gets the file-name rule every other path gets (no stream or device names).
  const nameProblem = windowsNameProblem(full, pathPlatform());
  if (nameProblem)
    throw new PhotoCraftError(`file_path ${nameProblem}, got "${path}".`, 'bad_input');
  // PhotoCraft replaces a file without asking: check here, as the other editors do.
  if (!opts.overwrite && existsSync(full)) {
    throw new PhotoCraftError(
      `${full} exists. Pass overwrite true to replace it, or pick another name.`,
      'bad_input'
    );
  }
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
