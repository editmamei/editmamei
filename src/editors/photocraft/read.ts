/** inspect's reads in PhotoCraft beyond the document and layer list: one layer, metadata, fonts. */
import type { PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import { readActive } from './inspect.js';
import { findLayer, type FoundLayer } from './layers.js';

/** One layer, with the size of its document (Smart Filter settings are read against it). */
export async function readLayer(
  pc: PhotoCraftBackend,
  index: number,
  name: string | undefined
): Promise<{ layer: FoundLayer; width: number; height: number }> {
  const layer = await findLayer(pc, index, name);
  const d = (await readActive(pc)) as { width?: number; height?: number };
  return { layer, width: Number(d.width ?? 0), height: Number(d.height ?? 0) };
}

export interface Metadata {
  width: number;
  height: number;
  resolution: number | null;
  mode: string;
  depth: number;
  path: string | null;
  /** File Info: title, author, description, keywords, copyright, camera (EXIF), history. */
  info: Record<string, unknown>;
}

export async function readMetadata(pc: PhotoCraftBackend, index: number): Promise<Metadata> {
  await pc.editing(index);
  const d = (await readActive(pc)) as Record<string, unknown>;
  const info = (await pc.command<Record<string, unknown>>('file.fileInfo', {})) ?? {};
  return {
    width: Number(d.width ?? 0),
    height: Number(d.height ?? 0),
    resolution: typeof d.resolution === 'number' ? d.resolution : null,
    mode: String(d.mode ?? ''),
    depth: Number(d.depth ?? 0),
    path: typeof d.path === 'string' ? d.path : null,
    info,
  };
}

/** Families listed with their faces only up to this many matches. */
const FACES_UP_TO = 25;

/** Installed font families, those containing `filter` (any case); their faces when few match. */
export async function listFonts(
  pc: PhotoCraftBackend,
  filter: string | undefined
): Promise<Array<{ family: string; styles?: string[] }>> {
  const all = (await pc.command<{ families?: string[] }>('type.fonts', {}))?.families ?? [];
  const want = filter?.toLowerCase();
  const families = want ? all.filter((f) => f.toLowerCase().includes(want)) : all;
  if (!want || families.length > FACES_UP_TO) return families.map((family) => ({ family }));
  const out: Array<{ family: string; styles?: string[] }> = [];
  for (const family of families) {
    const r = await pc.command<{ faces?: Array<{ style: string }> }>('type.fonts', { family });
    out.push({ family, styles: (r?.faces ?? []).map((f) => f.style) });
  }
  return out;
}
