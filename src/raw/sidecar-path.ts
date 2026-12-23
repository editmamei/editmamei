import { readdir } from 'node:fs/promises';
import { basename, dirname, extname, join } from 'node:path';

/**
 * Where Camera Raw looks for the sidecar: the basename with its extension
 * replaced by `.xmp` (NOT the full filename plus `.xmp`).
 *
 * An existing sidecar's case is matched exactly rather than assumed. On a
 * case-sensitive volume, writing `26.xmp` next to an existing `26.XMP` would
 * leave the old one authoritative and the new one ignored — the edit would
 * appear to do nothing.
 */
export async function resolveSidecarPath(rawPath: string): Promise<string> {
  const dir = dirname(rawPath);
  const stem = basename(rawPath, extname(rawPath));
  const preferred = join(dir, `${stem}.xmp`);
  try {
    const entries = await readdir(dir);
    const match = entries.find((e) => e.toLowerCase() === `${stem}.xmp`.toLowerCase());
    if (match) return join(dir, match);
  } catch {
    // Unreadable directory: fall through to the conventional name and let the
    // write itself produce the real error.
  }
  return preferred;
}
