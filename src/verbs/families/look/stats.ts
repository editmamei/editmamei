/**
 * One set of numbers for a channel's histogram, computed here from the 256 counts every editor
 * returns, so get_histogram and compare give the same keys and the same arithmetic everywhere.
 * Percentiles are the first value whose running count reaches that share of the pixels, as GIMP's
 * own bridge computes them.
 */
import { VerbError } from '../../types.js';

export const CHANNELS = ['luminance', 'red', 'green', 'blue'] as const;
export type Channel = (typeof CHANNELS)[number];

export interface ChannelStats {
  pixels: number;
  mean: number;
  stdev: number;
  median: number;
  p1: number;
  p5: number;
  p95: number;
  p99: number;
  /** Share of pixels at 0, in percent. */
  clipped_low_pct: number;
  /** Share of pixels at 255, in percent. */
  clipped_high_pct: number;
}

/** How an editor weighs red, green and blue into its luminance channel. */
export interface LuminanceWeights {
  red: number;
  green: number;
  blue: number;
  applied_to: string;
}

export const PHOTOSHOP_LUMINANCE: LuminanceWeights = {
  red: 0.3,
  green: 0.59,
  blue: 0.11,
  applied_to: 'the gamma-encoded values (Photoshop luminosity)',
};

export const GIMP_LUMINANCE: LuminanceWeights = {
  red: 0.2225,
  green: 0.7169,
  blue: 0.0606,
  applied_to: 'linear light, then encoded with the sRGB curve (babl Y′, D50)',
};

/** PhotoCraft has no histogram of its own: Editmamei counts its composite with Photoshop's weights. */
export const PHOTOCRAFT_LUMINANCE: LuminanceWeights = {
  ...PHOTOSHOP_LUMINANCE,
  applied_to: 'the gamma-encoded values (Photoshop luminosity), counted by Editmamei',
};

const round3 = (v: number) => Math.round(v * 1000) / 1000;

/** The stats of one channel from its 256 counts. Throws when no pixel was counted. */
export function channelStats(bins: readonly number[]): ChannelStats {
  if (!Array.isArray(bins) || bins.length !== 256) {
    throw new VerbError('The editor returned no 256-value histogram.', 'edit_failed');
  }
  const counts = bins.map((c) => Number(c) || 0);
  const n = counts.reduce((s, c) => s + c, 0);
  if (n <= 0) throw new VerbError('No pixels were measured.', 'edit_failed');
  let sum = 0;
  for (let v = 0; v < 256; v++) sum += v * counts[v];
  const mean = sum / n;
  let sq = 0;
  for (let v = 0; v < 256; v++) sq += counts[v] * (v - mean) ** 2;
  const pct = (p: number) => {
    const target = p * n;
    let acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += counts[v];
      if (acc >= target) return v;
    }
    return 255;
  };
  return {
    pixels: n,
    mean: round3(mean),
    stdev: round3(Math.sqrt(sq / n)),
    median: pct(0.5),
    p1: pct(0.01),
    p5: pct(0.05),
    p95: pct(0.95),
    p99: pct(0.99),
    clipped_low_pct: round3((counts[0] / n) * 100),
    clipped_high_pct: round3((counts[255] / n) * 100),
  };
}

const NUMBERS = [
  'mean',
  'stdev',
  'median',
  'p1',
  'p5',
  'p95',
  'p99',
  'clipped_low_pct',
  'clipped_high_pct',
] as const;

/** `b` minus `a`, stat by stat, for each channel both have. */
export function difference(
  a: Record<string, ChannelStats>,
  b: Record<string, ChannelStats>
): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  for (const ch of Object.keys(a)) {
    if (!b[ch]) continue;
    out[ch] = Object.fromEntries(NUMBERS.map((k) => [k, round3(b[ch][k] - a[ch][k])]));
  }
  return out;
}

/** Each channel's stats from an editor's `{channel: {bins}}` reply, in the order asked. */
export function statsOf(reply: unknown, channels: readonly string[]): Record<string, ChannelStats> {
  const r = (reply ?? {}) as Record<string, { bins?: number[] } | number[] | undefined>;
  const out: Record<string, ChannelStats> = {};
  for (const ch of channels) {
    const v = r[ch];
    const bins = Array.isArray(v) ? v : v?.bins;
    if (!bins) throw new VerbError(`The editor returned no ${ch} histogram.`, 'edit_failed');
    out[ch] = channelStats(bins);
  }
  return out;
}

/** 256 counts as `count` steps of the same width: 32 show the shape and are short enough to send. */
export const inSteps = (bins: readonly number[], count: number): number[] => {
  const wide = 256 / count;
  return Array.from({ length: count }, (_, i) =>
    bins.slice(i * wide, (i + 1) * wide).reduce((s, c) => s + c, 0)
  );
};

/** The average color as "#rrggbb", when red, green and blue were all measured. */
export function averageColor(stats: Record<string, ChannelStats>): string | undefined {
  const rgb = [stats.red, stats.green, stats.blue].map((s) => s?.mean);
  if (rgb.some((v) => v === undefined)) return undefined;
  return `#${rgb.map((v) => Math.round(v!).toString(16).padStart(2, '0')).join('')}`;
}

/** The 256 counts of each channel, for get_histogram's result. */
export function binsOf(reply: unknown, channels: readonly string[]): Record<string, number[]> {
  const r = (reply ?? {}) as Record<string, { bins?: number[] } | number[] | undefined>;
  const out: Record<string, number[]> = {};
  for (const ch of channels) {
    const v = r[ch];
    out[ch] = ((Array.isArray(v) ? v : v?.bins) ?? []).map((c) => Number(c) || 0);
  }
  return out;
}

/** One line per channel, for the result text. */
export function statsLine(stats: Record<string, ChannelStats>): string {
  return Object.entries(stats)
    .map(
      ([ch, s]) =>
        `${ch}: mean ${s.mean}, median ${s.median}, p1 ${s.p1}, p99 ${s.p99}, clipped ${s.clipped_low_pct}% at 0 and ${s.clipped_high_pct}% at 255`
    )
    .join('; ');
}
