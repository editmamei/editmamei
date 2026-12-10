/**
 * The look family's results, built the same way in every editor: the same keys, the same text.
 */
import type { ToolResult } from '../../../core/tool-registry.js';
import { ok } from '../../adapters/util.js';
import { difference, statsLine, type ChannelStats, type LuminanceWeights } from './stats.js';

type Region = { x: number; y: number; width: number; height: number };

export function histogramResult(
  stats: Record<string, ChannelStats>,
  bins: Record<string, number[]>,
  weights: LuminanceWeights,
  region: unknown
): ToolResult {
  const channels: Record<string, unknown> = {};
  for (const [ch, s] of Object.entries(stats)) {
    const { pixels: _pixels, ...rest } = s;
    channels[ch] = { ...rest, bins: bins[ch] };
  }
  const pixels = Object.values(stats)[0]?.pixels ?? 0;
  return ok(
    `Histogram of ${pixels} pixels${region ? ' in the region' : ''}. ${statsLine(stats)}.`,
    {
      pixels,
      ...(region ? { region } : {}),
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

/** What each view of selection_preview shows, in every editor. */
export const VIEW_TEXT: Record<string, string> = {
  overlay: 'The selection: the SELECTED area is washed red; the rest of the image shows as it is.',
  mask: 'The selection as a mask: black is the selected area, white is not selected.',
};

export const nothingSelected = (): ToolResult =>
  ok('Nothing is selected: edits apply to the whole layer.', { has_selection: false });

/** The selection images an editor rendered, under the shared text. */
export function selectionImages(result: ToolResult, view: string): ToolResult {
  const images = (result.content ?? []).filter((c) => c.type === 'image');
  // No image (previews withheld by a privacy setting): keep the editor's own explanation.
  if (!images.length) return { ...result, structuredContent: { has_selection: true, view } };
  return {
    content: [{ type: 'text', text: VIEW_TEXT[view] }, ...images],
    structuredContent: { has_selection: true, view },
  };
}
