/**
 * The check of an edit against its list, for every edit. What can be measured is; the rest is named
 * for the AI to judge in the picture. It says what is off and corrects nothing itself.
 */
import type { Box, TextRead } from '../correct/read.js';
import {
  alike,
  changeIn,
  colorsIn,
  hueWord,
  meanLab,
  median,
  type Cells,
  type Lab,
} from './cells.js';
import { shapeIn, sizeIn, type Check, type Point } from './checklist.js';
import { sameSize, type Kept, type Size } from './keeper.js';

export type Verdict = 'met' | 'not_met' | 'look';
export interface Judged {
  goal: string;
  result: Verdict;
  found?: string;
  /** Where to look, in document pixels as they are now. */
  region?: Box;
}

export interface Facts {
  now?: Cells;
  size?: Size;
  /** The size of a file just written, which may be smaller than the document. */
  written?: Size;
  /** The editor can save a copy smaller than the document. */
  smallerCopies?: boolean;
  /** The live text of the document. */
  texts?: readonly TextRead[];
}

/** So little color, a white or gray thing reads as white or gray. */
const NEUTRAL = 5;
/** From here on a color is most likely a thing's own, and not that of the light on a white one. */
const OWN_COLOR = 36;
/** A strong color with at most this share of the light of what is beside it is another thing. */
const DARKER = 0.7;
/** The least share of a place that a white thing in it takes up. */
const LEAST = 0.25;
/** From this share of a place on, a strong color in it may be the thing itself. */
const A_PART = 0.1;
/** Up to here a color is slight; from here on a part of a white thing is seen to have one. */
const TINTED = 12;
/** From this share of it on, a white thing is colored in part. */
const IN_PART = 1 / 3;
/** What is this much darker than the light parts, in steps of lightness, is their shadow. */
const SHADOW = 15;
/** Up to here it can't be told that a part changed; after a crop its cells lie a little off. */
const FAINT = 0.03;
const FAINT_CROPPED = 0.5;
/** After a crop a change has to be this much plainer: fine detail alone can move the averages. */
const CROPPED_MORE = 1;
/** Up to here a part looks as it did. */
const SAME = 3;
/** A crop ends on whole pixels, so its shape is never exact. */
const SHAPE_SLACK = 0.01;

const clamp = (v: number): number => Math.min(1, Math.max(0, v));

/** Where a point's place is in the photo now, in shares of its sides. */
export function placeNow(p: Point, list: Kept): Box | undefined {
  const { frame } = list;
  if (!p.region || !frame || list.lost) return undefined;
  const [x1, y1, x2, y2] = p.region;
  const left = clamp((x1 - frame.x) / frame.width);
  const top = clamp((y1 - frame.y) / frame.height);
  const width = clamp((x2 - frame.x) / frame.width) - left;
  const height = clamp((y2 - frame.y) / frame.height) - top;
  return width > 0 && height > 0 ? { x: left, y: top, width, height } : undefined;
}

const colorOf = (l: Lab): number => Math.hypot(l[1], l[2]);
/** The light a lightness stands for, as a share of white's. */
const lightOf = (lightness: number): number => ((lightness + 16) / 116) ** 3;

/** The middle color of the light half of these, so without their shadows. */
function middleOfLight(all: readonly Lab[]): Lab {
  const middle = median(all.map((l) => l[0]));
  const light = all.filter((l) => l[0] >= middle);
  return [
    median(light.map((l) => l[0])),
    median(light.map((l) => l[1])),
    median(light.map((l) => l[2])),
  ];
}

/**
 * A place without the other things in it, such as the tea in a white cup and the table around it.
 * They have a strong color and are clearly darker. A strong color as light as what is beside it
 * stays: that is the yellow cup next to a white plate.
 */
function withoutOthers(all: readonly Lab[]): readonly Lab[] {
  const calm = all.filter((l) => colorOf(l) <= OWN_COLOR);
  if (calm.length < all.length * LEAST) return all;
  const most = DARKER * lightOf(middleOfLight(calm)[0]);
  return all.filter((l) => colorOf(l) <= OWN_COLOR || lightOf(l[0]) > most);
}

/** The colors that a place has a part of, the largest first. */
function partsOf(all: readonly Lab[]): string {
  const counts = new Map<string, number>();
  for (const [, a, b] of all.filter((l) => colorOf(l) > TINTED))
    counts.set(hueWord(a, b), (counts.get(hueWord(a, b)) ?? 0) + 1);
  const words = [...counts].sort((x, y) => y[1] - x[1]);
  const large = words.filter(([, n]) => n >= all.length * A_PART);
  return (large.length ? large : words.slice(0, 1)).map(([word]) => word).join(' and ');
}

/**
 * The color of the tinted part of these light cells, where the rest has none: a white thing in two
 * kinds of light looks like that, such as a cup that is lit by a lamp inside and by a window outside.
 */
function tintedPart(light: readonly Lab[]): string | undefined {
  const plain = light.filter((l) => colorOf(l) <= NEUTRAL);
  const tinted = light.filter((l) => colorOf(l) > TINTED && colorOf(l) <= OWN_COLOR);
  const both = Math.min(plain.length, tinted.length) >= light.length * LEAST;
  return both ? partsOf(tinted) : undefined;
}

/**
 * How a place reads as white or gray: its color in a word, or that it has none. With a colored part
 * in it the colors can't tell a white cup of tea from a red cup on a white table, or a white cup on
 * a yellow cloth from one that is yellow on a side, so that is one to look at. So is a place that
 * has a color only without its darker things: a small bright thing can then outweigh a white one.
 * `tinted`: the color of a part that may be the same thing in another light.
 */
export function whitenessOf(
  c: Cells,
  place: Box
): { result: Verdict; found: string; tinted?: string } {
  const all = colorsIn(c, place);
  const own = withoutOthers(all);
  const middle = middleOfLight(own);
  const color = colorOf(middle);
  const seen = own.filter((l) => l[0] >= middle[0] - SHADOW);
  const tinted = tintedPart(seen);
  const unsure = {
    result: 'look' as const,
    found: `partly ${partsOf(all)}`,
    ...(tinted ? { tinted } : {}),
  };
  if (color > NEUTRAL) {
    if (colorOf(middleOfLight(all)) <= NEUTRAL) return unsure;
    const slightly = color > TINTED ? '' : 'slightly ';
    return { result: 'not_met', found: `${slightly}${hueWord(middle[1], middle[2])}` };
  }
  const has = (cells: readonly Lab[], over: number, share: number): boolean =>
    cells.filter((l) => colorOf(l) > over).length >= cells.length * share;
  // Of all of it too: a dark, dull thing is no shadow of the light one beside it.
  if (has(seen, TINTED, IN_PART) || has(all, TINTED, IN_PART) || has(all, OWN_COLOR, A_PART))
    return unsure;
  return { result: 'met', found: 'without a color' };
}

/**
 * What a change is read from, of each cell and then on average, and from where on it is plain to
 * see. A photo with strong colors of its own hardly moves toward yellow, but it does toward orange.
 */
const LIGHT = { read: (l: Lab) => l[0], seen: 1.5, ofColor: false };
const WARMTH = { read: (l: Lab) => 0.9 * l[2] + 0.45 * l[1], seen: 1, ofColor: true };
const COLOR = { read: (l: Lab) => Math.hypot(l[1], l[2]), seen: 0.6, ofColor: true };
interface Way {
  read: (l: Lab) => number;
  seen: number;
  /** Read off the color, which more or less light changes too. */
  ofColor: boolean;
  up: boolean;
  word: string;
  /** The word for the other way. */
  other: string;
}
const WAYS: Partial<Record<Check, Way>> = {
  brighter: { ...LIGHT, up: true, word: 'brighter', other: 'darker' },
  darker: { ...LIGHT, up: false, word: 'darker', other: 'brighter' },
  warmer: { ...WARMTH, up: true, word: 'warmer', other: 'cooler' },
  cooler: { ...WARMTH, up: false, word: 'cooler', other: 'warmer' },
  more_color: { ...COLOR, up: true, word: 'more colorful', other: 'less colorful' },
  less_color: { ...COLOR, up: false, word: 'less colorful', other: 'more colorful' },
};

const plain = (s: string): string =>
  s
    .normalize('NFKC')
    // Joiners and soft hyphens, which nobody sees.
    .replace(/\p{Cf}/gu, '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    // Photoshop writes a line break inside a paragraph as a control character.
    .replace(/[\s\p{Cc}]+/gu, ' ')
    .trim()
    .toLowerCase();

/**
 * Whether `all` says `what` as words of their own: "$2" is not in "$25", "$2.50" or "$2,500", nor
 * "June 1" in "June 13", but it is in "June 1,2026".
 */
function says(all: string, what: string): boolean {
  const literal = what.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const before = /^\d/.test(what)
    ? `(?<![\\p{L}\\p{N}]|\\p{N}[.:]${/^\d{3}(?!\d)/.test(what) ? '|\\p{N},' : ''})`
    : '(?<![\\p{L}\\p{N}])';
  const after = /\d$/.test(what)
    ? '(?![\\p{L}\\p{N}]|[.:]\\p{N}|,\\p{N}{3}(?!\\p{N}))'
    : '(?![\\p{L}\\p{N}])';
  const edge = (c: string, at: string) => (/[\p{L}\p{N}]/u.test(c) ? at : '');
  return new RegExp(edge(what[0]!, before) + literal + edge(what.at(-1)!, after), 'u').test(all);
}

/** The phrases of a point the page does not say. `apart`: those whose words are there, not together. */
function wordsMissing(
  value: string,
  texts: readonly TextRead[]
): { gone: string[]; apart: string[] } {
  const all = plain(texts.map((t) => t.words ?? '').join(' '));
  const missing = value
    .split(/\r?\n|\s\|\s/)
    .map((s) => s.trim())
    .filter((s) => s && !says(all, plain(s)));
  const scattered = (s: string) =>
    plain(s)
      .split(' ')
      .every((w) => says(all, w));
  return { gone: missing.filter((s) => !scattered(s)), apart: missing.filter(scattered) };
}

/** Whether a save with the long side of `want` writes exactly `want`. */
function savesAs(size: Size, want: Size): boolean {
  const by = Math.max(want.width, want.height) / Math.max(size.width, size.height);
  return (
    by < 1 &&
    Math.round(size.width * by) === want.width &&
    Math.round(size.height * by) === want.height
  );
}

/** One point, held against the photo. */
export function judge(p: Point, list: Kept, facts: Facts): Judged {
  const { now, size } = facts;
  const place = placeNow(p, list);
  const region = place &&
    size && {
      x: Math.round(place.x * size.width),
      y: Math.round(place.y * size.height),
      width: Math.max(1, Math.round(place.width * size.width)),
      height: Math.max(1, Math.round(place.height * size.height)),
    };
  const said = (result: Verdict, found?: string): Judged => ({
    goal: p.goal,
    result,
    ...(found ? { found } : {}),
    ...(region && result !== 'met' ? { region } : {}),
  });
  const met = (ok: boolean, found: string): Judged => said(ok ? 'met' : 'not_met', found);

  if (p.check === 'shape') {
    const want = shapeIn(p.value ?? p.goal);
    const s = size ?? facts.written;
    if (!want || !s) return said('look');
    const off = Math.abs(s.width / s.height / want - 1);
    return met(off <= SHAPE_SLACK, `it is ${s.width} x ${s.height}`);
  }
  if (p.check === 'size') {
    const want = sizeIn(p.value ?? p.goal);
    // Where a file was written, that file is judged and not the document.
    const is = facts.written ?? size;
    if (!want || !is) return said('look');
    // The document can stay as large as it is where a save writes the copy smaller.
    if (!facts.written && facts.smallerCopies && savesAs(is, want))
      return said('look', `save it with long_edge_px ${Math.max(want.width, want.height)}`);
    return met(sameSize(is, want), `it is ${is.width} x ${is.height}`);
  }
  if (p.check === 'words') {
    // Words can be part of the picture, where nothing here reads them.
    const { texts = [] } = facts;
    if (!p.value || !texts.some((t) => t.words)) return said('look');
    const { gone, apart } = wordsMissing(p.value, texts);
    const quoted = (all: string[]) => all.map((m) => `"${m}"`).join(', ');
    const loose = apart.length ? `not together in one text: ${quoted(apart)}` : undefined;
    if (!gone.length) return loose ? said('look', loose) : said('met');
    const named = quoted(gone) + (loose ? `; ${loose}` : '');
    // What could not be read may say it.
    if (texts.some((t) => t.cut))
      return said('look', `not found in the text that could be read: ${named}`);
    return said('not_met', `not in the text layers: ${named}`);
  }
  if (!now || p.check === 'look' || (p.region && !place)) return said('look');
  if (p.check === 'neutral') {
    const { result, found, tinted } = whitenessOf(now, place!);
    if (tinted)
      return said(
        result,
        `part of its place is without a color and part is ${tinted}: if both are the thing itself, no change of the whole photo can fix it, so select the ${tinted} part and correct only that; it may also be something by it`
      );
    return result === 'look'
      ? said(result, `its place is ${found}: that may be the thing itself, or something by it`)
      : said(result, `it is ${found}`);
  }
  if (!list.base || list.lost) return said('look');
  if (p.check === 'kept') {
    const by = changeIn(list.base, now, place, list.cropped);
    if (by === undefined) return said('look');
    return met(by <= SAME, by <= SAME ? 'it looks as before' : 'it has changed');
  }
  const way = WAYS[p.check]!;
  const pair = alike(list.base, now, list.cropped);
  if (!pair) return said('look');
  const [from, to] = pair.map((c) => colorsIn(c, place)) as [Lab[], Lab[]];
  const level = (colors: readonly Lab[]): number =>
    colors.reduce((sum, l) => sum + way.read(l), 0) / colors.length;
  // The same colors in more light measure as stronger ones, by this much.
  const lit = way.ofColor ? (meanLab(to)[0] + 16) / (meanLab(from)[0] + 16) : 1;
  const steps = [1, lit].map((k) => (level(to) - level(from) * k) * (way.up ? 1 : -1));
  // It is met when both ways of reading it say so, and missing when neither sees a step.
  if (Math.min(...steps) >= way.seen + (list.cropped ? CROPPED_MORE : 0))
    return said('met', `it is ${way.word} than before`);
  // A small step may be all that was asked for: calling it missing would ask for a stronger edit.
  if (Math.max(...steps) > (list.cropped ? FAINT_CROPPED : FAINT))
    return said('look', `it is a little ${way.word} than before`);
  // The wrong way is said as such: more of the same edit would take it further off.
  const back = Math.max(...steps) <= -(way.seen + (list.cropped ? CROPPED_MORE : 0));
  return said('not_met', `it is ${back ? way.other : `not ${way.word}`} than before`);
}

/** What a soft edge may stand past the page unseen, in pixels. */
const SLACK = 2;
/** From this share of the smaller of two texts on, they lie on each other. A text's box has air. */
const ON_TOP = 0.25;
const MOST_FAULTS = 4;

/** The faults of a page that its layers show: a text cut off by an edge, or on top of another. */
export function pageFaults(texts: readonly TextRead[], size: Size | undefined): string[] {
  const out: string[] = [];
  const placed = texts.filter((t): t is TextRead & { at: Box } => t.at !== undefined);
  for (const { name, at } of size ? placed : []) {
    const past = Math.max(
      -at.x,
      -at.y,
      at.x + at.width - size!.width,
      at.y + at.height - size!.height
    );
    if (past > SLACK) out.push(`The text "${name}" runs ${Math.round(past)} px off the page.`);
  }
  placed.forEach((one, i) => {
    for (const two of placed.slice(i + 1)) {
      // The same words twice are a shadow or an outline of themselves.
      if (one.words !== undefined && one.words === two.words) continue;
      const [a, b] = [one.at, two.at];
      const across = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const down = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      if (across <= 0 || down <= 0) continue;
      const share = (across * down) / Math.min(a.width * a.height, b.width * b.height);
      if (share >= ON_TOP) out.push(`The texts "${one.name}" and "${two.name}" overlap.`);
    }
  });
  return out.slice(0, MOST_FAULTS);
}

/** From here on two photos of a set look apart side by side. */
const APART = 6;

/** A photo of a set held against the first, when they look apart. Two scenes may well do. */
export function besideFirst(now: Lab, first: Lab): Judged | undefined {
  const [light, , warm] = now.map((v, i) => v - first[i]!) as [number, number, number];
  const words = [
    ...(Math.abs(light) >= APART ? [light > 0 ? 'lighter' : 'darker'] : []),
    ...(Math.abs(warm) >= APART ? [warm > 0 ? 'warmer' : 'cooler'] : []),
  ];
  return words.length
    ? {
        goal: 'It goes with the first photo of the set.',
        result: 'look',
        found: `it is ${words.join(' and ')}, which is fine where the scenes differ`,
      }
    : undefined;
}

export interface Report {
  points: readonly Judged[];
  problems: readonly string[];
  /** No list was written, so only damage was looked for. */
  unlisted: boolean;
  /** The list was checked before, so a point still open may be as good as it gets. */
  again: boolean;
  /** At a save: the points for the eye are named only when they were not shown yet. */
  saving: boolean;
}

/** The report in words, and what to do about it. Undefined when there is nothing to say. */
export function told(r: Report): { said: string; next: string } | undefined {
  const by = (v: Verdict) => r.points.filter((p) => p.result === v);
  const [met, open, look] = [by('met'), by('not_met'), by('look')];
  const lines = [
    ...open.map((p) => `- Not met: ${p.goal}${p.found ? ` (${p.found})` : ''}`),
    ...look.map((p) => `- Judge by eye: ${p.goal}${p.found ? ` (${p.found})` : ''}`),
    ...r.problems.map((p) => `- ${p}`),
  ];
  const measured = met.length + open.length;
  if (!measured && !lines.length) return undefined;
  const head = measured
    ? `${met.length} of ${measured} measured points met.`
    : r.points.length
      ? 'these points need your eye.'
      : 'something may be off.';
  const next = [
    ...(open.length || r.problems.length
      ? [
          `Fix what is off, gently, unless the person asked for it${r.saving ? ', then save again' : ''}.`,
          ...(r.again
            ? [
                'This was checked before: leave a point that is as good as it gets, and tell the person.',
              ]
            : []),
        ]
      : []),
    ...(look.length ? ['For a point by eye, look at the picture; if it is not so, fix it.'] : []),
    ...(r.unlisted ? ['No checklist was written: compare the photo with each thing asked.'] : []),
  ].join('\n');
  return { said: [head, ...lines].join('\n'), next };
}
