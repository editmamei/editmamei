/**
 * match_layer's arithmetic, shared by the editors that measure the layer themselves: a mean and
 * spread transfer per channel at a strength, the ring around a layer it is measured against, and
 * the Curves points that carry it. The same numbers as GIMP's match.
 */
import { PC_CURVE_POINTS, PS_CURVE_POINTS } from './curve-points.js';

/** Pixels as an editor renders them: RGBA, 4 bytes a pixel, row by row. */
export interface Pixels {
  width: number;
  height: number;
  data: Uint8Array | Uint8ClampedArray;
}

export const MATCH_DEFAULT_STRENGTH = 70;
export const MATCH_MIN_PIXELS = 500;
const GAIN_MIN = 0.5;
const GAIN_MAX = 2.0;
const FLAT_SD = 0.5;
const SURROUND_MIN = 16;
const SURROUND_MAX = 400;
const MAX_POINTS = Math.min(PS_CURVE_POINTS, PC_CURVE_POINTS);

export type MatchMode = 'both' | 'color' | 'tone';
export type MatchReference = 'surround' | 'below';

/** About 12% of the layer's longer side, 16-400 px. */
export function defaultSurround(width: number, height: number): number {
  return Math.max(SURROUND_MIN, Math.min(SURROUND_MAX, Math.round(0.12 * Math.max(width, height))));
}

export interface Transfer {
  gain: number;
  shift: number;
  meanAfter: number;
  sdAfter: number;
}

/**
 * The linear map moving the source's mean and spread toward the reference's, by `s` (0-1):
 * out = (in - muSrc) * gain + muSrc + shift. A flat source or reference keeps gain 1.
 */
export function matchTransfer(
  muSrc: number,
  sdSrc: number,
  muRef: number,
  sdRef: number,
  s: number
): Transfer {
  const ratio = sdSrc < FLAT_SD || sdRef < FLAT_SD ? 1 : sdRef / sdSrc;
  const gain = Math.max(GAIN_MIN, Math.min(GAIN_MAX, 1 + (ratio - 1) * s));
  const shift = (muRef - muSrc) * s;
  return { gain, shift, meanAfter: muSrc + shift, sdAfter: sdSrc * gain };
}

/**
 * The map as Curves points, clamped to 0-255. Unclamped it is its two endpoints; where it meets
 * the clamp, a point goes there and helpers along the sloped part keep the spline straight.
 */
export function matchCurvePoints(muSrc: number, gain: number, shift: number): number[][] {
  const yAt = (x: number) => gain * (x - muSrc) + muSrc + shift;
  const clamp = (y: number) => Math.max(0, Math.min(255, y));
  const [y0, y1] = [yAt(0), yAt(255)];
  const build = (stepPx: number) => {
    const xs = new Set([0, 255]);
    if (y0 < 0 || y1 > 255) {
      const low = y0 >= 0 ? 0 : muSrc - (muSrc + shift) / gain;
      const high = y1 <= 255 ? 255 : muSrc + (255 - muSrc - shift) / gain;
      for (const k of [low, high]) if (k > stepPx / 4 && k < 255 - stepPx / 4) xs.add(k);
      for (let x = stepPx * (Math.floor(low / stepPx) + 1); x < 255; x += stepPx) {
        if (x > low + stepPx / 4 && x < high - stepPx / 4 && x > stepPx / 4) xs.add(x);
      }
    }
    return [...xs]
      .sort((a, b) => a - b)
      .map((x) => [Math.round(x * 100) / 100, Math.round(clamp(yAt(x)) * 100) / 100]);
  };
  let stepPx = 16;
  let points = build(stepPx);
  while (points.length > MAX_POINTS) points = build((stepPx += 4));
  return points;
}

export type Channel = 'red' | 'green' | 'blue' | 'value';

/** Mean and spread of a channel over the pixels `take` keeps; and how many it kept. */
export function channelStats(
  img: Pixels,
  take: (i: number) => boolean,
  channel: Channel
): { mean: number; sd: number; n: number } {
  let n = 0,
    sum = 0,
    sq = 0;
  const d = img.data;
  const at = { red: 0, green: 1, blue: 2 } as const;
  for (let i = 0, p = 0; i < img.width * img.height; i++, p += 4) {
    if (!take(i)) continue;
    const v = channel === 'value' ? Math.max(d[p], d[p + 1], d[p + 2]) : d[p + at[channel]];
    n++;
    sum += v;
    sq += v * v;
  }
  const mean = n ? sum / n : 0;
  return { mean, sd: n ? Math.sqrt(Math.max(0, sq / n - mean * mean)) : 0, n };
}

/**
 * The pixels within `radius` of `inside` and not in it: a ring around it. Distances by a two-pass
 * chamfer (1 and 1.4), close to round.
 */
export function ringAround(
  inside: Uint8Array,
  width: number,
  height: number,
  radius: number
): Uint8Array {
  const far = 1e9;
  const dist = new Float32Array(width * height);
  for (let i = 0; i < dist.length; i++) dist[i] = inside[i] ? 0 : far;
  const D = 1.4;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      let v = dist[i];
      if (x > 0) v = Math.min(v, dist[i - 1] + 1);
      if (y > 0) {
        v = Math.min(v, dist[i - width] + 1);
        if (x > 0) v = Math.min(v, dist[i - width - 1] + D);
        if (x < width - 1) v = Math.min(v, dist[i - width + 1] + D);
      }
      dist[i] = v;
    }
  }
  for (let y = height - 1; y >= 0; y--) {
    for (let x = width - 1; x >= 0; x--) {
      const i = y * width + x;
      let v = dist[i];
      if (x < width - 1) v = Math.min(v, dist[i + 1] + 1);
      if (y < height - 1) {
        v = Math.min(v, dist[i + width] + 1);
        if (x < width - 1) v = Math.min(v, dist[i + width + 1] + D);
        if (x > 0) v = Math.min(v, dist[i + width - 1] + D);
      }
      dist[i] = v;
    }
  }
  const ring = new Uint8Array(width * height);
  for (let i = 0; i < ring.length; i++) ring[i] = !inside[i] && dist[i] <= radius ? 1 : 0;
  return ring;
}

/** What a match_layer call asks for, with the defaults filled in. */
export interface MatchRequest {
  layer?: string;
  reference: MatchReference;
  match: MatchMode;
  /** 0-100. */
  strength: number;
  surroundPx?: number;
  edgeContractPx: number;
  edgeFeatherPx: number;
}

export interface ChannelMatch {
  before: { mean: number; std: number };
  after: { mean: number; std: number };
  reference: { mean: number; std: number };
  gain: number;
}

export interface Matched {
  layer: string;
  curves: string;
  replaced: boolean;
  surroundPx: number | null;
  measured: { layer_pixels: number; reference_pixels: number };
  channels: Record<string, ChannelMatch>;
  edge: { contract_px: number; feather_px: number } | null;
}

/** The name of the Curves layer a match makes, by which a later match finds and replaces it. */
export const matchName = (layer: string) => `Match (${layer})`;

export interface Computed {
  /** Curves points by channel: red, green and blue, or value alone. */
  curves: Partial<Record<Channel, number[][]>>;
  channels: Record<string, ChannelMatch>;
  measured: Matched['measured'];
  /** Set when too few pixels were there to measure: what to tell the caller. */
  problem?: string;
}

/**
 * The curves that pull `source` (the layer alone, transparent around it) toward `reference` (what
 * shows below it). `bounds` is the layer's box [x, y, w, h] and `surround` the ring's width, both
 * in the pictures' pixels; `scale` is how many of those pixels make one of the document's, along a
 * side, so the counts come back in document pixels.
 */
export function computeMatch(
  source: Pixels,
  reference: Pixels,
  r: Pick<MatchRequest, 'reference' | 'match' | 'strength'>,
  bounds: readonly number[],
  surround: number,
  scale = 1
): Computed {
  const { width: w, height: h } = source;
  const visible = new Uint8Array(w * h);
  for (let i = 0; i < visible.length; i++) visible[i] = source.data[i * 4 + 3] >= 128 ? 1 : 0;
  let area: Uint8Array;
  if (r.reference === 'surround') {
    area = ringAround(visible, w, h, surround);
  } else {
    area = new Uint8Array(visible.length);
    const [bx, by, bw, bh] = bounds;
    for (let y = Math.max(0, by); y < Math.min(h, by + bh); y++) {
      for (let x = Math.max(0, bx); x < Math.min(w, bx + bw); x++) area[y * w + x] = 1;
    }
  }
  // What shows below can be see-through: a pixel with nothing in it is no reference.
  const shown = (i: number) => area[i] === 1 && reference.data[i * 4 + 3] >= 128;
  const curves: Computed['curves'] = {};
  const channels: Computed['channels'] = {};
  let layerPixels = Infinity;
  let refPixels = Infinity;
  const two = (v: number) => Math.round(v * 100) / 100;
  for (const c of r.match === 'tone' ? (['value'] as const) : (['red', 'green', 'blue'] as const)) {
    const src = channelStats(source, (i) => visible[i] === 1, c);
    const ref = channelStats(reference, shown, c);
    layerPixels = Math.min(layerPixels, src.n);
    refPixels = Math.min(refPixels, ref.n);
    const t = matchTransfer(src.mean, src.sd, ref.mean, ref.sd, r.strength / 100);
    curves[c] = matchCurvePoints(src.mean, t.gain, t.shift);
    channels[c] = {
      before: { mean: two(src.mean), std: two(src.sd) },
      after: { mean: two(t.meanAfter), std: two(t.sdAfter) },
      reference: { mean: two(ref.mean), std: two(ref.sd) },
      gain: Math.round(t.gain * 1000) / 1000,
    };
  }
  const real = (n: number) => Math.round(n / (scale * scale));
  const measured = { layer_pixels: real(layerPixels), reference_pixels: real(refPixels) };
  const problem =
    measured.layer_pixels < MATCH_MIN_PIXELS
      ? `The layer has only ${measured.layer_pixels} visible pixels to measure (need at least ${MATCH_MIN_PIXELS}).`
      : measured.reference_pixels < MATCH_MIN_PIXELS
        ? `Only ${measured.reference_pixels} reference pixels were found around the layer (need at least ${MATCH_MIN_PIXELS}); ` +
          "raise surround_px or use reference 'below'."
        : undefined;
  return { curves, channels, measured, ...(problem ? { problem } : {}) };
}
