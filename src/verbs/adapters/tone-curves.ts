/**
 * Shared adjustments written as curves, for an editor whose own control for that adjustment
 * looks different from the shared definition (reference/ops.ts). The curves come from the
 * reference's own math, so the editor reaches the same look.
 */
import {
  brightnessContrastLut,
  colorBalanceShift,
  colorBalanceWeight,
  toLinear,
  toSrgb,
  type AdjustmentArgs,
} from '../reference/ops.js';

/** Inputs sampled for a curve: every 16 levels plus the white end. */
const XS = [...Array.from({ length: 16 }, (_, i) => i * 16), 255];

const level = (v: number) => Math.min(255, Math.max(0, Math.round(v)));

/** Brightness/contrast as one value curve: exactly the reference's tone table. */
export function brightnessContrastPoints(brightness: number, contrast: number): [number, number][] {
  const lut = brightnessContrastLut(brightness, contrast);
  return XS.map((x) => [x, level(lut[x])]);
}

export type RgbChannel = 'red' | 'green' | 'blue';

/**
 * Color balance as one curve per channel that moves. Each channel gets the reference's linear
 * shift, weighted by the channel's own tone (the reference weights by the pixel's luma, which a
 * per-channel curve can't see). Preserving luminosity takes the luma change out of all three
 * channels equally. Measured against the reference on the kit's photos: p95 about 3.8.
 */
export function colorBalanceCurves(
  args: AdjustmentArgs
): { channel: RgbChannel; points: [number, number][] }[] {
  const range = typeof args.range === 'string' ? args.range : 'midtones';
  const shift = colorBalanceShift(args);
  const dy =
    args.preserve_luminosity === false
      ? 0
      : 0.2126 * shift[0] + 0.7152 * shift[1] + 0.0722 * shift[2];
  const channels: RgbChannel[] = ['red', 'green', 'blue'];
  return channels.flatMap((channel, c) => {
    const s = shift[c] - dy;
    if (Math.abs(s) < 1e-6) return [];
    const points = XS.map(
      (x) =>
        [x, level(toSrgb(Math.max(0, toLinear(x) + s * colorBalanceWeight(range, x / 255))))] as [
          number,
          number,
        ]
    );
    return [{ channel, points }];
  });
}
