/**
 * The check of an edit against its list, for every edit. What can be measured is; the rest is named
 * for the AI to judge in the picture. It says what is off and corrects nothing itself.
 */
import type { DocReader, Box } from '../correct/read.js';
import { changeIn, colorsIn, hueWord, meanLab, median, type Cells, type Lab } from './cells.js';
import { shapeIn, sizeIn, type Check, type Point } from './checklist.js';
import type { Kept, Size } from './keeper.js';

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
  /** The live text of the document, a string for each layer. */
  words?: readonly string[];
}

/** So little color, a white or gray thing reads as white or gray. */
const NEUTRAL = 5;
/** The least change, of lightness or of color, that can be seen. */
const SEEN = 1.5;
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

/** The color of the light half of a place: what is white or gray there, without its shadows. */
function whiteOf(c: Cells, place: Box): Lab {
  const all = colorsIn(c, place);
  const middle = median(all.map((l) => l[0]));
  const light = all.filter((l) => l[0] >= middle);
  return [
    median(light.map((l) => l[0])),
    median(light.map((l) => l[1])),
    median(light.map((l) => l[2])),
  ];
}

/** How a place reads as white or gray: its color in a word, or that it has none. */
export function whitenessOf(c: Cells, place: Box): { neutral: boolean; found: string } {
  const [, a, b] = whiteOf(c, place);
  const color = Math.hypot(a, b);
  if (color <= NEUTRAL) return { neutral: true, found: 'without a color' };
  return { neutral: false, found: `${color > 12 ? '' : 'slightly '}${hueWord(a, b)}` };
}

const WAYS: Partial<Record<Check, { read: (l: Lab) => number; up: boolean; word: string }>> = {
  brighter: { read: (l) => l[0], up: true, word: 'brighter' },
  darker: { read: (l) => l[0], up: false, word: 'darker' },
  warmer: { read: (l) => l[2], up: true, word: 'warmer' },
  cooler: { read: (l) => l[2], up: false, word: 'cooler' },
  more_color: { read: (l) => Math.hypot(l[1], l[2]), up: true, word: 'more colorful' },
  less_color: { read: (l) => Math.hypot(l[1], l[2]), up: false, word: 'less colorful' },
};

const plain = (s: string): string =>
  s
    .normalize('NFKC')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

function wordsMissing(value: string, words: readonly string[]): string[] {
  const all = plain(words.join(' '));
  return value
    .split(/\r?\n|\s\|\s/)
    .map((s) => s.trim())
    .filter((s) => s && !all.includes(plain(s)));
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
    const sizes = [facts.written, size].filter((s): s is Size => s !== undefined);
    if (!want || !sizes.length) return said('look');
    const ok = sizes.some((s) => s.width === want.width && s.height === want.height);
    return met(ok, `it is ${sizes[0]!.width} x ${sizes[0]!.height}`);
  }
  if (p.check === 'words') {
    // Words can be part of the picture, where nothing here reads them.
    if (!facts.words?.length || !p.value) return said('look');
    const missing = wordsMissing(p.value, facts.words);
    return missing.length
      ? said('not_met', `not in the text layers: ${missing.map((m) => `"${m}"`).join(', ')}`)
      : said('met');
  }
  if (!now || p.check === 'look' || (p.region && !place)) return said('look');
  if (p.check === 'neutral') {
    const { neutral, found } = whitenessOf(now, place!);
    return met(neutral, `it is ${found}`);
  }
  if (!list.base) return said('look');
  if (p.check === 'kept') {
    const by = changeIn(list.base, now, place, list.cropped);
    if (by === undefined) return said('look');
    return met(by <= SAME, by <= SAME ? 'it looks as before' : 'it has changed');
  }
  const way = WAYS[p.check]!;
  const by =
    way.read(meanLab(colorsIn(now, place))) - way.read(meanLab(colorsIn(list.base, place)));
  const ok = way.up ? by >= SEEN : by <= -SEEN;
  return met(ok, ok ? `it is ${way.word} than before` : `it is not ${way.word} than before`);
}

export interface TextLayer {
  name: string;
  words?: string;
  at?: Box;
}

/** The most text layers read for one check. */
const MOST_TEXTS = 24;

/** The visible text layers with what they say and where they are. */
export async function textLayers(read: DocReader): Promise<TextLayer[]> {
  const layers = ((await read.layers()) ?? []).filter((l) => l.kind === 'text' && l.visible);
  const out: TextLayer[] = [];
  const names = layers.map((l) => l.name);
  // Two layers of one name can't be told apart by it.
  const alone = names.filter((n) => names.indexOf(n) === names.lastIndexOf(n));
  for (const name of alone.slice(0, MOST_TEXTS)) {
    const [words, at] = [await read.wordsOf(name), await read.placeOf(name)];
    out.push({ name, ...(words !== undefined ? { words } : {}), ...(at ? { at } : {}) });
  }
  return out;
}

/** What a soft edge may stand past the page unseen, in pixels. */
const SLACK = 2;
/** From this share of the smaller of two texts on, they lie on each other. A text's box has air. */
const ON_TOP = 0.25;
const MOST_FAULTS = 4;

/** The faults of a page that its layers show: a text cut off by an edge, or on top of another. */
export function pageFaults(texts: readonly TextLayer[], size: Size | undefined): string[] {
  const out: string[] = [];
  const placed = texts.filter((t): t is TextLayer & { at: Box } => t.at !== undefined);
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

/** How a photo of a set differs from the first, when it can be seen. */
export function besideFirst(now: Lab, first: Lab): string | undefined {
  const [light, , warm] = now.map((v, i) => v - first[i]!) as [number, number, number];
  const words = [
    ...(Math.abs(light) >= APART ? [light > 0 ? 'lighter' : 'darker'] : []),
    ...(Math.abs(warm) >= APART ? [warm > 0 ? 'warmer' : 'cooler'] : []),
  ];
  return words.length
    ? `Next to the first photo of the set this one is ${words.join(' and ')}.`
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

/** The report in words, or undefined when there is nothing to say. */
export function told(r: Report): string | undefined {
  const by = (v: Verdict) => r.points.filter((p) => p.result === v);
  const [met, open, look] = [by('met'), by('not_met'), by('look')];
  const lines = [
    ...open.map((p) => `- Not met: ${p.goal}${p.found ? ` (${p.found})` : ''}`),
    ...look.map((p) => `- Judge by eye: ${p.goal}${p.found ? ` (${p.found})` : ''}`),
    ...r.problems.map((p) => `- ${p}`),
  ];
  const measured = met.length + open.length;
  const head = measured
    ? `Critic: ${met.length} of ${measured} measured points met.`
    : r.points.length
      ? 'Critic: these points need your eye.'
      : r.problems.length
        ? 'Critic:'
        : undefined;
  if (!head) return undefined;
  const then = [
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
  ];
  return [head, ...lines, ...then].join('\n');
}
