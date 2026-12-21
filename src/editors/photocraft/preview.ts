/** preview in PhotoCraft. */
import type { PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import { compositeOf, downscale, jpegBase64 } from './image.js';

export interface Preview {
  name: string;
  width: number;
  height: number;
  /** The document's own size. */
  document: { width: number; height: number };
  /** Base64 JPEG. */
  jpeg: string;
}

/** The flattened image, long side at most `maxSide`. */
export async function previewImage(
  pc: PhotoCraftBackend,
  index: number,
  maxSide = 1024
): Promise<Preview> {
  const doc = await pc.target(index);
  const full = await compositeOf(pc);
  const img = downscale(full, maxSide);
  return {
    name: doc.name,
    width: img.width,
    height: img.height,
    document: { width: full.width, height: full.height },
    jpeg: jpegBase64(img),
  };
}
