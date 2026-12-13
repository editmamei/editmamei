/**
 * What a PhotoCraft document shows, measured on this computer: faces and objects (the same
 * detectors as Photoshop's), and the scene read (horizon and tonal zones, the same facets). One
 * lossless export feeds all of it; boxes come back in document pixels.
 */
import type { PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import {
  mapDetectionToDoc,
  OnnxDetectionClient,
  type DetectionResult,
  type DetectOptions,
} from '../../detection/detection-client.js';
import type { DecodedImage } from '../../detection/runtime.js';
import {
  boxArea,
  computeTonalZones,
  estimateHorizon,
  pickThresholdLevel,
  toLumaHistogram,
} from '../../perception/facets.js';
import { rowBrightnessProfile } from '../../perception/row-brightness.js';
import {
  annotationThickness,
  ANNOTATION_RGB,
  drawBoxOutline,
  drawHLine,
} from '../../perception/overlay.js';
import { downscale, exactComposite, jpegBase64 } from './image.js';
import { histogramBins } from './look.js';

export interface Detected {
  /** Boxes in document pixels. */
  mapped: DetectionResult;
  /** Boxes in the measured image's pixels, for drawing on it. */
  raw: DetectionResult;
  /** The image the detectors ran on. */
  measured: DecodedImage;
  full: DecodedImage;
}

/** Run the detectors on document `index`, its long side scaled to `maxPx` (default 1024). */
export async function detectIn(
  pc: PhotoCraftBackend,
  index: number,
  opts: DetectOptions & { maxPx?: number }
): Promise<Detected> {
  await pc.editing(index);
  const full = await exactComposite(pc);
  const measured = downscale(full, opts.maxPx ?? 1024);
  const raw = await new OnnxDetectionClient().detect('', opts, measured);
  return { mapped: mapDetectionToDoc(raw, full.width, full.height), raw, measured, full };
}

/**
 * The measured image with objects (magenta), faces (cyan) and a horizon (yellow) drawn, as a
 * JPEG; the image itself is not changed.
 */
export function boxesImage(d: Detected, horizonDocY: number | null = null): string {
  const out = { ...d.measured, data: Uint8Array.from(d.measured.data) };
  const thickness = annotationThickness(out);
  for (const o of d.raw.objects ?? [])
    drawBoxOutline(out, o.bbox, ANNOTATION_RGB.object, thickness);
  for (const f of d.raw.faces ?? []) drawBoxOutline(out, f.bbox, ANNOTATION_RGB.face, thickness);
  if (horizonDocY !== null) {
    const y = Math.round(horizonDocY * (d.measured.height / d.full.height));
    if (y >= 0 && y < out.height) drawHLine(out, y, ANNOTATION_RGB.horizon, thickness);
  }
  return jpegBase64(out, 85);
}

/**
 * The scene read in ps_read_scene's shape (subjects, faces, horizon, tonal zones), so one result
 * builder serves both editors.
 */
export async function readSceneIn(
  pc: PhotoCraftBackend,
  index: number,
  o: { maxPx?: number; annotate?: boolean }
): Promise<{ structured: Record<string, unknown>; image?: string }> {
  const d = await detectIn(pc, index, { faces: true, objects: true, maxPx: o.maxPx });
  const objects = d.mapped.objects ?? [];
  let main = -1;
  objects.forEach((ob, i) => {
    if (main < 0 || boxArea(ob.bbox) > boxArea(objects[main].bbox)) main = i;
  });
  const faces = d.mapped.faces ?? [];
  let primary = -1;
  faces.forEach((f, i) => {
    if (primary < 0 || f.confidence > faces[primary].confidence) primary = i;
  });
  const bins = histogramBins(d.full).luminance;
  const total = bins.reduce((s, c) => s + c, 0);
  let acc = 0;
  let median = 0;
  for (let v = 0; v < 256; v++) {
    acc += bins[v];
    if (acc >= total / 2) {
      median = v;
      break;
    }
  }
  const hist = toLumaHistogram({
    bins,
    total_pixels: total,
    mean: total ? bins.reduce((s, c, v) => s + c * v, 0) / total : 0,
    median,
  });
  const pick = pickThresholdLevel(hist);
  const horizon = estimateHorizon(
    rowBrightnessProfile(d.measured),
    d.full.height,
    pick,
    main >= 0 ? objects[main].bbox : null,
    primary >= 0 ? faces[primary].bbox : null
  );
  return {
    structured: {
      doc: { width: d.full.width, height: d.full.height },
      subjects: objects.map((ob, i) => ({ ...ob, is_main: i === main })),
      faces: faces.map((f, i) => ({ ...f, is_primary: i === primary })),
      horizon,
      tonal_zones: computeTonalZones(hist),
    },
    ...(o.annotate ? { image: boxesImage(d, horizon.detected ? horizon.y : null) } : {}),
  };
}
