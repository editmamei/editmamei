/**
 * The checklist of an edit: what the person asked, one point each. The AI writes it before the first
 * change, and every point says how it can be checked. A point that can't be read as written is kept
 * as one to judge by eye: a list is never refused for its form.
 */
import type { Schema } from '../schema-check.js';
import { VerbError } from '../types.js';

export const CHECKS = [
  'look',
  'neutral',
  'brighter',
  'darker',
  'warmer',
  'cooler',
  'more_color',
  'less_color',
  'kept',
  'shape',
  'size',
  'words',
] as const;
export type Check = (typeof CHECKS)[number];

export interface Point {
  goal: string;
  check: Check;
  /** [x1, y1, x2, y2] in the pixels the photo had when the list was written. */
  region?: readonly [number, number, number, number];
  value?: string;
  /** The check that was named, where only a place would make it measurable: it is still a wish. */
  wanted?: Check;
}

/** What a point asks for, also when it has no place to measure that in. */
export const wishOf = (p: Point): Check => p.wanted ?? p.check;

/** The most points a list has. */
export const MOST_POINTS = 12;
const LONGEST_GOAL = 200;
const LONGEST_VALUE = 1000;

export const CHECKLIST_FIELD: Schema = {
  type: 'array',
  maxItems: MOST_POINTS,
  description:
    'op=plan: what the person asked for, one point each, before the first change of any edit. Nothing they did not ask for.',
  items: {
    type: 'object',
    properties: {
      goal: {
        type: 'string',
        maxLength: LONGEST_GOAL,
        description: 'What must be true at the end.',
      },
      check: {
        type: 'string',
        enum: [...CHECKS],
        description:
          'How to check it. brighter, darker, warmer, cooler, more_color, less_color: only for a change that was asked for. neutral: white or gray without a color. kept: looks as before. look (default): judged by eye, as in "looks natural".',
      },
      region: {
        type: 'array',
        items: { type: 'number' },
        minItems: 4,
        maxItems: 4,
        description:
          'Where: [x1, y1, x2, y2] in the pixels of the photo itself, not of a smaller preview. Give it for a part of the photo.',
      },
      value: {
        type: 'string',
        maxLength: LONGEST_VALUE,
        description: 'shape: "4:5". size: "1080x1350". words: the exact words.',
      },
    },
    required: ['goal'],
  },
} as Schema;

const SHAPE = /(\d+(?:\.\d+)?)\s*(?::|\bby\b|\/)\s*(\d+(?:\.\d+)?)/i;
const SIZE = /(\d{2,5})\s*(?:px)?\s*[x×]\s*(\d{2,5})/i;

export function shapeIn(text: string): number | undefined {
  if (/\bsquare\b/i.test(text)) return 1;
  const m = SHAPE.exec(text);
  return m && Number(m[2]) > 0 ? Number(m[1]) / Number(m[2]) : undefined;
}

export function sizeIn(text: string): { width: number; height: number } | undefined {
  const m = SIZE.exec(text);
  return m ? { width: Number(m[1]), height: Number(m[2]) } : undefined;
}

const text = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : undefined;

/** A box as two corners, also when it came as a corner with a width and a height. */
function boxIn(v: unknown): Point['region'] {
  const raw = Array.isArray(v)
    ? v
    : typeof v === 'object' && v !== null
      ? (({ x, y, width, height }) => [
          x,
          y,
          Number(x) + Number(width),
          Number(y) + Number(height),
        ])(v as Record<string, unknown>)
      : [];
  const n = raw.map(Number);
  if (n.length !== 4 || !n.every(Number.isFinite)) return undefined;
  const box = [
    Math.min(n[0]!, n[2]!),
    Math.min(n[1]!, n[3]!),
    Math.max(n[0]!, n[2]!),
    Math.max(n[1]!, n[3]!),
  ] as const;
  return box[2] > box[0] && box[3] > box[1] ? box : undefined;
}

/** Of the whole photo, "white" or "as it was" says nothing that can be measured. */
const needsPlace = (p: Point): boolean =>
  (p.check === 'neutral' || p.check === 'kept') && p.region === undefined;

/** What a check needs to be measured. Without it, the point is judged by eye. */
function measurable(p: Point): boolean {
  if (p.check === 'shape') return shapeIn(p.value ?? p.goal) !== undefined;
  if (p.check === 'size') return sizeIn(p.value ?? p.goal) !== undefined;
  if (p.check === 'words') return p.value !== undefined;
  return !needsPlace(p);
}

function pointOf(v: unknown): Point | undefined {
  const o = typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : { goal: v };
  const goal = text(o.goal)?.slice(0, LONGEST_GOAL);
  if (!goal) return undefined;
  const region = boxIn(o.region);
  const value = text(o.value)?.slice(0, LONGEST_VALUE);
  const named = CHECKS.find((c) => c === o.check);
  const point: Point = {
    goal,
    check: named ?? 'look',
    ...(region ? { region } : {}),
    ...(value ? { value } : {}),
  };
  if (measurable(point)) return point;
  return { ...point, check: 'look', ...(needsPlace(point) ? { wanted: point.check } : {}) };
}

const DIRECTIONS: readonly Check[] = [
  'brighter',
  'darker',
  'warmer',
  'cooler',
  'more_color',
  'less_color',
];

/** The points of a page that starts empty: it has no look yet that it could be brighter than. */
export const forEmptyPage = (points: readonly Point[]): Point[] =>
  points.map((p) => (DIRECTIONS.includes(p.check) ? { ...p, check: 'look' } : p));

/** The long side of a preview, unless another was asked for. */
const PREVIEW = 1024;
/** From this many times the preview on, a place read off it is far from the one that was meant. */
const FAR_LARGER = 1.5;
/** A place with this share of both sides is the whole photo. */
const WHOLE = 0.9;

/**
 * What to say when every place of a list lies where a preview's pixels would put it: they may well
 * have been read off the preview. A place that is the whole photo tells nothing of the others.
 */
export function placesOfPreview(
  points: readonly Point[],
  size: { width: number; height: number }
): string | undefined {
  const by = Math.max(size.width, size.height) / PREVIEW;
  const whole = (r: NonNullable<Point['region']>): boolean =>
    r[2] - r[0] >= WHOLE * size.width && r[3] - r[1] >= WHOLE * size.height;
  const places = points.flatMap((p) => (p.region && !whole(p.region) ? [p.region] : []));
  if (by < FAR_LARGER || !places.length) return undefined;
  if (!places.every((r) => r[2] * by <= size.width + by && r[3] * by <= size.height + by)) {
    return undefined;
  }
  return `The photo is ${size.width} x ${size.height} pixels, and every ${places.length === points.filter((p) => p.region).length ? '' : 'other '}region lies in its first ${Math.round(size.width / by)} x ${Math.round(size.height / by)}. If you read them off a preview, multiply them by the photo's width over the preview's, and send the checklist again before you edit. If they are the photo's own pixels, go on.`;
}

/** The points of a list as they were sent: an array, one point, JSON, or a line for each. */
export function pointsSent(given: unknown): unknown[] {
  let list = given;
  if (typeof list === 'string') {
    const said = list;
    try {
      list = JSON.parse(said);
    } catch {
      list = said.split(/\r?\n/).filter((line) => line.trim());
    }
  }
  return Array.isArray(list) ? list : [list];
}

/** The list as it is kept. Refused only when nothing in it says what is wanted. */
export function readChecklist(given: unknown): Point[] {
  const points = pointsSent(given).flatMap((v) => pointOf(v) ?? []);
  if (!points.length) {
    throw new VerbError(
      'The checklist is empty. Give one point for each thing the person asked: {"goal": "The cup is white", "check": "neutral", "region": [x1, y1, x2, y2]}.',
      'bad_input',
      { fields: ['checklist'] }
    );
  }
  return points.slice(0, MOST_POINTS);
}
