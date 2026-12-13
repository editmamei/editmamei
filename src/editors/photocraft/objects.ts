/** Objects in a PhotoCraft document, found on this computer from its composite (document pixels). */
import type { PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import { detectObjects } from '../../detection/object-detector.js';
import { compositeOf } from './image.js';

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
  const img = await compositeOf(pc);
  const det = await detectObjects('', { threshold: minConfidence }, img);
  // The composite is exported at full size, so its pixels are the document's.
  return {
    width: det.width,
    height: det.height,
    objects: det.objects.map((o) => ({
      label: o.label,
      bbox: o.bbox.map(Number) as [number, number, number, number],
      confidence: o.confidence,
    })),
  };
}
