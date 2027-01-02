/**
 * The look family's results, built the same way in every editor: the same keys, the same text.
 */
import type { ToolResult } from '../../../core/tool-registry.js';
import { ok } from '../../adapters/util.js';
import {
  averageColor,
  difference,
  inSteps,
  statsLine,
  type ChannelStats,
  type LuminanceWeights,
} from './stats.js';

type Region = { x: number; y: number; width: number; height: number };

export function histogramResult(
  stats: Record<string, ChannelStats>,
  bins: Record<string, number[]>,
  weights: LuminanceWeights,
  region: unknown,
  /** How many counts each channel is given in: 256 is one per level. */
  steps: unknown = 256
): ToolResult {
  const count = steps === 32 ? 32 : 256;
  const channels: Record<string, unknown> = {};
  for (const [ch, s] of Object.entries(stats)) {
    const { pixels: _pixels, ...rest } = s;
    channels[ch] = { ...rest, bins: inSteps(bins[ch] ?? [], count) };
  }
  const pixels = Object.values(stats)[0]?.pixels ?? 0;
  const color = averageColor(stats);
  return ok(
    `Histogram of ${pixels} pixels${region ? ' in the region' : ''}. ${statsLine(stats)}.${color ? ` Average color ${color}.` : ''}`,
    {
      pixels,
      ...(region ? { region } : {}),
      ...(color ? { average_color: color } : {}),
      bin_levels: 256 / count,
      luminance_weights: weights,
      channels,
    }
  );
}

function side(stats: Record<string, ChannelStats>, region?: unknown) {
  const pixels = Object.values(stats)[0]?.pixels ?? 0;
  const channels: Record<string, unknown> = {};
  for (const [ch, s] of Object.entries(stats)) {
    const { pixels: _p, ...rest } = s;
    channels[ch] = rest;
  }
  return { ...(region ? { region } : {}), pixels, channels };
}

export function regionsResult(
  a: Record<string, ChannelStats>,
  b: Record<string, ChannelStats>,
  weights: LuminanceWeights,
  ra: Region,
  rb: Region
): ToolResult {
  const diff = difference(a, b);
  const lum = diff.luminance?.mean;
  return ok(
    `a: ${statsLine(a)}.\nb: ${statsLine(b)}.` +
      (lum !== undefined ? `\nLuminance mean, b minus a: ${lum}.` : ''),
    { a: side(a, ra), b: side(b, rb), difference: diff, luminance_weights: weights }
  );
}

export function beforeAfterResult(
  before: Record<string, ChannelStats>,
  after: Record<string, ChannelStats>,
  weights: LuminanceWeights,
  region: unknown
): ToolResult {
  const diff = difference(before, after);
  const lum = diff.luminance?.mean;
  return ok(
    `Before: ${statsLine(before)}.\nAfter: ${statsLine(after)}.` +
      (lum !== undefined ? `\nLuminance mean, after minus before: ${lum}.` : ''),
    {
      ...(region ? { region } : {}),
      before: side(before),
      after: side(after),
      difference: diff,
      luminance_weights: weights,
    }
  );
}

/** What a before_after read turned off: the live edits, by the names of their layers. */
export interface LiveEdits {
  adjustment_layers: string[];
  smart_filters: string[];
}

const IN_THE_PIXELS =
  'Edits made in the pixels themselves, as a retouch, a crop or a baked effect, show on both sides.';

/**
 * A before_after result with its pictures (JPEG, before then after) and the live edits that make
 * the difference. Without any, both sides are the same image, and the text says so first.
 */
export function withLiveEdits(
  out: ToolResult,
  live: LiveEdits,
  pictures: string[],
  warning?: string
): ToolResult {
  const none = !live.adjustment_layers.length && !live.smart_filters.length;
  const lead = none
    ? 'No visible adjustment layer or enabled Smart Filter: before and after are the same image.\n'
    : '';
  const text = out.content?.find((c) => c.type === 'text');
  const said = text && 'text' in text ? String(text.text) : '';
  return {
    content: [
      ...pictures.map((data) => ({ type: 'image' as const, data, mimeType: 'image/jpeg' })),
      {
        type: 'text' as const,
        text: `${lead}${said}\n${IN_THE_PIXELS}${warning ? `\n${warning}` : ''}`,
      },
    ],
    structuredContent: {
      ...out.structuredContent,
      live_filters: live,
      note: IN_THE_PIXELS,
      ...(warning ? { warning } : {}),
    },
  };
}

/** What each view of selection_preview shows, in every editor. */
export const VIEW_TEXT: Record<string, string> = {
  overlay: 'The selection: the SELECTED area is washed red; the rest of the image shows as it is.',
  mask: 'The selection as a mask: black is the selected area, white is not selected.',
};

export const nothingSelected = (): ToolResult =>
  ok('Nothing is selected: edits apply to the whole layer.', { has_selection: false });

/** A share of the photo as a percentage, with enough digits to tell a speck from nothing. */
export function percentOf(share: number): number {
  const p = Math.min(1, Math.max(0, share)) * 100;
  return Number(p.toFixed(p < 1 ? 3 : 1));
}

/**
 * The selection images an editor rendered, under the shared text. `share` is how much of the
 * photo is selected, 0 to 1. GIMP counts pixels selected at half or more; the others weigh soft edges.
 */
export function selectionImages(result: ToolResult, view: string, share?: number): ToolResult {
  const images = (result.content ?? []).filter((c) => c.type === 'image');
  const structuredContent = {
    has_selection: true,
    view,
    ...(share !== undefined ? { selected_percent: percentOf(share) } : {}),
  };
  // No image (previews withheld by a privacy setting): keep the editor's own explanation.
  if (!images.length) return { ...result, structuredContent };
  return { content: [{ type: 'text', text: VIEW_TEXT[view] }, ...images], structuredContent };
}
