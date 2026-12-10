/**
 * Field shapes the layers family adds to the shared ones (families/fields.ts). Candidates for
 * promotion at merge: an anchor is the same nine points wherever a verb takes one.
 */
import { VerbError } from '../../types.js';

/** The nine points of a box, as a transform's fixed point or the point a move places. */
export const ANCHORS = [
  'top_left',
  'top',
  'top_right',
  'left',
  'center',
  'right',
  'bottom_left',
  'bottom',
  'bottom_right',
] as const;

export type Anchor = (typeof ANCHORS)[number];

export const ANCHOR = {
  type: 'string',
  enum: ANCHORS,
  description: 'One of the nine points of the layer’s box.',
} as const;

const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;

/** The width and height percentages a transform_layer scale call means. */
export function scalePercents(a: Record<string, unknown>): { x: number; y: number } {
  const even = num(a.percent);
  if (even === undefined && a.width_percent === undefined && a.height_percent === undefined) {
    throw new VerbError('scale needs percent, or width_percent and height_percent.', 'bad_input');
  }
  return { x: num(a.width_percent) ?? even ?? 100, y: num(a.height_percent) ?? even ?? 100 };
}

/** A free transform's parts: scale percents, a clockwise angle and a move, each defaulting to none. */
export function freeParts(a: Record<string, unknown>): {
  x: number;
  y: number;
  angle: number;
  dx: number;
  dy: number;
} {
  const scaled =
    a.percent !== undefined || a.width_percent !== undefined || a.height_percent !== undefined;
  if (!scaled && a.angle_degrees === undefined && a.by === undefined) {
    throw new VerbError(
      'free needs a scale (percent, or width_percent and height_percent), angle_degrees or by.',
      'bad_input'
    );
  }
  const { x, y } = scaled ? scalePercents(a) : { x: 100, y: 100 };
  const by = a.by as unknown[] | undefined;
  if (
    by !== undefined &&
    (!Array.isArray(by) || by.length !== 2 || by.some((v) => typeof v !== 'number'))
  ) {
    throw new VerbError('by is [dx, dy] in pixels.', 'bad_input', { fields: ['by'] });
  }
  return {
    x,
    y,
    angle: num(a.angle_degrees) ?? 0,
    dx: (by?.[0] as number | undefined) ?? 0,
    dy: (by?.[1] as number | undefined) ?? 0,
  };
}

/** Where an anchor sits in a box, as fractions of its width and height from the top-left. */
export function anchorFraction(anchor: unknown): [number, number] {
  const a = String(anchor ?? 'center');
  const fx = a.endsWith('left') ? 0 : a.endsWith('right') ? 1 : 0.5;
  const fy = a.startsWith('top') ? 0 : a.startsWith('bottom') ? 1 : 0.5;
  return [fx, fy];
}
