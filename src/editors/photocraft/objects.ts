/** Objects in a PhotoCraft document, found on this computer from its composite (document pixels). */
import type { PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import { detectObjects } from '../../detection/object-detector.js';
import { renderPicture } from './render.js';

export interface FoundObject {
  label: string;
  /** [x1, y1, x2, y2] in document pixels. */
  bbox: [number, number, number, number];
  confidence: number;
}

export async function findObjectsIn(
  pc: PhotoCraftBackend,
  index: number,
  minConfidence = 0.4
): Promise<{ width: number; height: number; objects: FoundObject[] }> {
  await pc.editing(index);
  const { image: img, document } = await renderPicture(pc, index);
  const det = await detectObjects('', { threshold: minConfidence }, img);
  const [sx, sy] = [document.width / img.width, document.height / img.height];
  return {
    ...document,
    objects: det.objects.map((o) => ({
      label: o.label,
      bbox: o.bbox.map((v, i) => Number(v) * (i % 2 ? sy : sx)) as [number, number, number, number],
      confidence: o.confidence,
    })),
  };
}
