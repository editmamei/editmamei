/** preview in PhotoCraft. */
import type { PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import { jpegBase64 } from './image.js';
import type { Rect } from './look.js';
import { renderPicture } from './render.js';

export interface Preview {
  name: string;
  width: number;
  height: number;
  /** The document's own size. */
  document: { width: number; height: number };
  /** What the picture shows, in document pixels. */
  area: Rect;
  /** Base64 JPEG. */
  jpeg: string;
}

/** The flattened image, or a region of it, long side at most `maxSide`; `quality` is the JPEG's. */
export async function previewImage(
  pc: PhotoCraftBackend,
  index: number,
  maxSide = 1024,
  region?: Rect,
  quality?: number
): Promise<Preview> {
  const doc = await pc.target(index);
  const p = await renderPicture(pc, index, { maxSide, ...(region ? { region } : {}) });
  return {
    name: doc.name,
    width: p.image.width,
    height: p.image.height,
    document: p.document,
    area: p.area,
    jpeg: jpegBase64(p.image, quality),
  };
}
