/**
 * Row-brightness profile for the horizon facet. Pure pixel math with no editor imports, so any
 * editor's scene read can use it.
 */
import type { DecodedImage } from '../detection/runtime.js';

/**
 * Reduce the already-decoded export to R top→bottom row-strip mean luminances.
 * Pure JS over the pixels detectActiveDoc already decoded — no extra PS round
 * trip, no extra decode. Returns undefined when the export was undecodable or
 * absent, which is what makes the horizon facet refuse rather than estimate.
 */
export function rowBrightnessProfile(
  decoded: DecodedImage | undefined,
  strips = 64
): number[] | undefined {
  if (!decoded) return undefined;
  const { width: w, height: h, data } = decoded;
  if (w <= 0 || h <= 0) return undefined;
  const R = Math.max(1, Math.min(strips, h));
  const sums = new Array(R).fill(0);
  const counts = new Array(R).fill(0);
  for (let y = 0; y < h; y++) {
    const strip = Math.min(R - 1, Math.floor((y / h) * R));
    let rowSum = 0;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      // Rec. 601 luma — matches PS's perceptual luminance closely enough for a
      // sky/ground split.
      rowSum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    }
    sums[strip] += rowSum;
    counts[strip] += w;
  }
  return sums.map((s, i) => (counts[i] > 0 ? s / counts[i] : 0));
}
