/**
 * How far an editor's result is from the reference: CIEDE2000 color difference per pixel, in
 * CIELAB (D65), summarized as mean, 95th percentile and max. A ΔE00 near 1 is at the edge of what
 * people see side by side; above 3 or so a difference is plain to most viewers.
 */
import type { RgbaImage } from './image.js';
import { toLinear } from './ops.js';

const LIN = Float64Array.from({ length: 256 }, (_, i) => toLinear(i));

export function srgbToLab(r: number, g: number, b: number): [number, number, number] {
  const R = LIN[r];
  const G = LIN[g];
  const B = LIN[b];
  const x = (0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / 0.95047;
  const y = 0.2126729 * R + 0.7151522 * G + 0.072175 * B;
  const z = (0.0193339 * R + 0.119192 * G + 0.9503041 * B) / 1.08883;
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

const rad = Math.PI / 180;

/** CIEDE2000 (Sharma, Wu and Dalal's formulation, kL = kC = kH = 1). */
export function deltaE00(a: [number, number, number], b: [number, number, number]): number {
  const [L1, a1, b1] = a;
  const [L2, a2, b2] = b;
  const C1 = Math.hypot(a1, b1);
  const C2 = Math.hypot(a2, b2);
  const Cm = (C1 + C2) / 2;
  const G = 0.5 * (1 - Math.sqrt(Math.pow(Cm, 7) / (Math.pow(Cm, 7) + Math.pow(25, 7))));
  const a1p = (1 + G) * a1;
  const a2p = (1 + G) * a2;
  const C1p = Math.hypot(a1p, b1);
  const C2p = Math.hypot(a2p, b2);
  const hp = (x: number, y: number) => {
    if (x === 0 && y === 0) return 0;
    const h = Math.atan2(y, x) / rad;
    return h < 0 ? h + 360 : h;
  };
  const h1p = hp(a1p, b1);
  const h2p = hp(a2p, b2);
  const dLp = L2 - L1;
  const dCp = C2p - C1p;
  let dhp = 0;
  if (C1p * C2p !== 0) {
    dhp = h2p - h1p;
    if (dhp > 180) dhp -= 360;
    else if (dhp < -180) dhp += 360;
  }
  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin((dhp / 2) * rad);
  const Lmp = (L1 + L2) / 2;
  const Cmp = (C1p + C2p) / 2;
  let hmp = h1p + h2p;
  if (C1p * C2p !== 0) {
    if (Math.abs(h1p - h2p) > 180)
      hmp = h1p + h2p < 360 ? (h1p + h2p + 360) / 2 : (h1p + h2p - 360) / 2;
    else hmp = (h1p + h2p) / 2;
  }
  const T =
    1 -
    0.17 * Math.cos((hmp - 30) * rad) +
    0.24 * Math.cos(2 * hmp * rad) +
    0.32 * Math.cos((3 * hmp + 6) * rad) -
    0.2 * Math.cos((4 * hmp - 63) * rad);
  const dTheta = 30 * Math.exp(-Math.pow((hmp - 275) / 25, 2));
  const Rc = 2 * Math.sqrt(Math.pow(Cmp, 7) / (Math.pow(Cmp, 7) + Math.pow(25, 7)));
  const Sl = 1 + (0.015 * Math.pow(Lmp - 50, 2)) / Math.sqrt(20 + Math.pow(Lmp - 50, 2));
  const Sc = 1 + 0.045 * Cmp;
  const Sh = 1 + 0.015 * Cmp * T;
  const Rt = -Math.sin(2 * dTheta * rad) * Rc;
  return Math.sqrt(
    Math.pow(dLp / Sl, 2) +
      Math.pow(dCp / Sc, 2) +
      Math.pow(dHp / Sh, 2) +
      Rt * (dCp / Sc) * (dHp / Sh)
  );
}

export interface Difference {
  /** False when the two images differ in size: the color numbers are then left at -1. */
  sameSize: boolean;
  width: [number, number];
  height: [number, number];
  mean: number;
  p95: number;
  max: number;
  /** Share of pixels with ΔE00 above 3. */
  visible: number;
}

/** ΔE00 per pixel between two images of the same size (alpha ignored). */
export function deltaMap(reference: RgbaImage, actual: RgbaImage): Float64Array {
  const n = reference.width * reference.height;
  const d = new Float64Array(n);
  const cache = new Map<number, [number, number, number]>();
  const lab = (img: RgbaImage, p: number) => {
    const key = (img.data[p * 4] << 16) | (img.data[p * 4 + 1] << 8) | img.data[p * 4 + 2];
    let v = cache.get(key);
    if (!v) {
      v = srgbToLab(img.data[p * 4], img.data[p * 4 + 1], img.data[p * 4 + 2]);
      cache.set(key, v);
    }
    return v;
  };
  for (let p = 0; p < n; p++) d[p] = deltaE00(lab(reference, p), lab(actual, p));
  return d;
}

/** A heat map of a ΔE00 map: black where the images agree, yellow near 3, red from 10 up. */
export function heatMap(width: number, height: number, d: Float64Array): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let p = 0; p < d.length; p++) {
    const t = Math.min(1, d[p] / 10);
    data[p * 4] = 255 * Math.min(1, t * 3);
    data[p * 4 + 1] = 255 * Math.max(0, Math.min(1, t * 3) - Math.max(0, (t - 0.3) / 0.7));
    data[p * 4 + 2] = 0;
    data[p * 4 + 3] = 255;
  }
  return { width, height, data };
}

/** Compare two images pixel by pixel (alpha ignored). */
export function compare(reference: RgbaImage, actual: RgbaImage): Difference {
  const base = {
    width: [reference.width, actual.width] as [number, number],
    height: [reference.height, actual.height] as [number, number],
  };
  if (reference.width !== actual.width || reference.height !== actual.height) {
    return { sameSize: false, ...base, mean: -1, p95: -1, max: -1, visible: -1 };
  }
  const n = reference.width * reference.height;
  const d = deltaMap(reference, actual);
  let sum = 0;
  let max = 0;
  let visible = 0;
  for (const e of d) {
    sum += e;
    if (e > max) max = e;
    if (e > 3) visible++;
  }
  d.sort();
  return {
    sameSize: true,
    ...base,
    mean: sum / n,
    p95: d[Math.min(n - 1, Math.floor(n * 0.95))],
    max,
    visible: visible / n,
  };
}
