/**
 * Finds files by the words a person uses for them. A word is looked for in the file's name, in the names of its folders,
 * in its type and date, and in what the photo says of itself.
 */
import { extOf, isRaw, kindOf, VECTOR_EXTENSIONS, type EntryKind } from './kinds.js';
import type { PhotoFacts } from './photo-facts.js';
import type { Found } from './walk.js';

/** Words around the ones that matter. */
const FILLER = new Set(
  (
    'a an the my our your his her their its of from in on at to for with and or by as is it this that these those one ' +
    'ones some any all please find open show get me i we was were taken made shot shots photo photos picture pictures ' +
    'pic pics image images file files folder folders called named newest latest recent recently last new ' +
    // What is to be done with it, for a whole request given as it was said.
    'make give put edit change turn use want need can could would you same look looks like more less bit so just'
  ).split(' ')
);

const MONTHS = [
  ...['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september'],
  ...['october', 'november', 'december'],
];

/** Words for a type of file, as they are said. */
const TYPES = new Map<string, (name: string) => boolean>(
  Object.entries({
    raw: isRaw,
    photoshop: (n: string) => ['psd', 'psb'].includes(extOf(n)),
    layered: (n: string) => ['psd', 'psb', 'xcf', 'tif', 'tiff'].includes(extOf(n)),
    vector: (n: string) => VECTOR_EXTENSIONS.includes(extOf(n)),
    jpeg: (n: string) => ['jpg', 'jpeg'].includes(extOf(n)),
    jpg: (n: string) => ['jpg', 'jpeg'].includes(extOf(n)),
    tiff: (n: string) => ['tif', 'tiff'].includes(extOf(n)),
    heic: (n: string) => ['heic', 'heif', 'hif'].includes(extOf(n)),
  })
);
const KIND_WORDS = new Map<string, EntryKind>([
  ['font', 'font'],
  ['video', 'video'],
  ['movie', 'video'],
  ['clip', 'video'],
  ['audio', 'audio'],
  ['music', 'audio'],
  ['song', 'audio'],
]);

const SHAPES = new Map<string, (w: number, h: number) => boolean>(
  Object.entries({
    portrait: (w: number, h: number) => h > w * 1.05,
    vertical: (w: number, h: number) => h > w * 1.05,
    upright: (w: number, h: number) => h > w * 1.05,
    landscape: (w: number, h: number) => w > h * 1.05,
    horizontal: (w: number, h: number) => w > h * 1.05,
    square: (w: number, h: number) => Math.abs(w / h - 1) <= 0.05,
    panorama: (w: number, h: number) => w >= h * 2,
  })
);

/** A size, as in "1200 pixels wide": what a photo is to become, not what it is called. */
const SIZE =
  /\b\d+\s*(?:(?:x|by)\s*\d+\s*)?(?:px|pixels?|inch(?:es)?|cm|mm)\b(?:\s+(?:wide|tall|high|long))?/gi;

type Word =
  | { is: 'text'; text: string }
  /** The beginning of a YYYY-MM-DD, or "-MM-" for a month of any year. */
  | { is: 'date'; text: string; date: string }
  | { is: 'stars'; text: string; stars: number };

export interface Query {
  words: Word[];
  oldest: boolean;
}

/** Lower case, without accents, split where a name is: at signs, at a new capital, and between letters and digits. */
export function partsOf(text: string): string[] {
  return text
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
    .replace(/(\p{L})(\p{N})/gu, '$1 $2')
    .replace(/(\p{N})(\p{L})/gu, '$1 $2')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

export function readQuery(find: string): Query {
  const words: Word[] = [];
  let rest = ` ${find.slice(0, 200).replace(SIZE, ' ')} `;
  const take = (re: RegExp, make: (m: RegExpExecArray) => Word) => {
    for (let m = re.exec(rest); m; m = re.exec(rest)) {
      words.push(make(m));
      rest = `${rest.slice(0, m.index)} ${rest.slice(m.index + m[0].length)}`;
    }
  };
  take(
    /(?<!\d)((?:19|20)\d\d)[-./ ](0[1-9]|1[0-2])(?:[-./ ](0[1-9]|[12]\d|3[01]))?(?!\d)/,
    (m) => ({
      is: 'date',
      text: m[0].trim(),
      date: m.slice(1).filter(Boolean).join('-'),
    })
  );
  take(/\b([1-5])[ -]?stars?\b/i, (m) => ({
    is: 'stars',
    text: m[0].trim(),
    stars: Number(m[1]),
  }));
  const parts = partsOf(rest);
  const oldest = parts.some((p) => p === 'oldest' || p === 'earliest');
  for (const text of parts) {
    if (FILLER.has(text) || text === 'oldest' || text === 'earliest') continue;
    const month = text.length >= 3 ? MONTHS.findIndex((m) => m.startsWith(text)) : -1;
    if (/^(?:19|20)\d\d$/.test(text)) words.push({ is: 'date', text, date: text });
    else if (month >= 0)
      words.push({ is: 'date', text, date: `-${String(month + 1).padStart(2, '0')}-` });
    else words.push({ is: 'text', text });
  }
  return { words: words.slice(0, 12), oldest };
}

/** Whether two words differ by one slip of a finger, or by two in a long word. */
function nearly(a: string, b: string): boolean {
  const most = Math.min(a.length, b.length) >= 8 ? 2 : 1;
  if (Math.min(a.length, b.length) < 4 || Math.abs(a.length - b.length) > most) return false;
  if (/\d/.test(a + b)) return false;
  let before: number[] = [];
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1];
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (same ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        next[j] = Math.min(next[j], before[j - 2] + 1);
    }
    [before, row] = [row, next];
  }
  return row[b.length] <= most;
}

const single = (w: string) =>
  w.length > 4 && w.endsWith('ies')
    ? `${w.slice(0, -3)}y`
    : w.length > 3 && w.endsWith('s') && !w.endsWith('ss')
      ? w.slice(0, -1)
      : w;

/** How well a word fits one of the parts of a name: 1 is the word itself. */
export function fit(word: string, parts: readonly string[]): number {
  let best = 0;
  // Scripts without spaces between words come as one long part, so a short piece of one counts too.
  const long = word.length >= 3 || /[^\p{Script=Latin}\p{N}]/u.test(word);
  for (const part of parts) {
    if (part === word) return 1;
    if (single(part) === single(word)) best = Math.max(best, 0.95);
    else if (long && part.startsWith(word)) best = Math.max(best, 0.85);
    else if (long && part.includes(word)) best = Math.max(best, 0.7);
    else if (nearly(word, part)) best = Math.max(best, 0.6);
  }
  return best;
}

/** A time as YYYY-MM-DD, by this computer's clock. */
export const dayOf = (ms: number): string => {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, '0');
  return Number.isNaN(d.getTime())
    ? ''
    : `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};

const inDate = (date: string, said: string) =>
  said.startsWith('-') ? date.slice(4, 8) === said : date.startsWith(said);

export interface Seen {
  file: Pick<Found, 'name' | 'modified'>;
  /** The names of the folders it is in, the nearest first, from inside the one that was asked for. */
  inside: readonly string[];
  /** Left out while the file has not been read. */
  facts?: PhotoFacts;
}

/** How well each word of a query fits a file, 0 to 1. */
export function wordFits(query: Query, seen: Seen): number[] {
  const { file, inside, facts } = seen;
  const name = partsOf(file.name);
  const run = file.name.replace(/\D+/g, ' ');
  const nearest = inside.length ? partsOf(inside[0]) : [];
  const outer = inside.slice(1).flatMap(partsOf);
  const said = facts
    ? partsOf([facts.title, facts.camera, ...(facts.keywords ?? [])].filter(Boolean).join(' '))
    : [];
  return query.words.map((w) => {
    if (w.is === 'stars') return facts?.stars === w.stars ? 1 : 0;
    if (w.is === 'date') {
      const named = w.date.startsWith('-')
        ? 0
        : new RegExp(`(?<!\\d)${w.date.replace(/-/g, '[-_. ]?')}`).test(run)
          ? 1
          : 0;
      const folder = Math.max(fit(w.text, nearest), fit(w.text, outer)) === 1 ? 0.8 : 0;
      const when = facts?.taken
        ? inDate(facts.taken, w.date)
          ? 1
          : 0
        : inDate(dayOf(file.modified), w.date)
          ? 0.6
          : 0;
      return Math.max(named, folder, when, fit(w.text, name) === 1 ? 1 : 0);
    }
    const { text } = w;
    const type = TYPES.get(single(text)) ?? TYPES.get(text);
    const kind = KIND_WORDS.get(single(text));
    const shape = facts?.width && facts.height && SHAPES.get(text)?.(facts.width, facts.height);
    return Math.max(
      fit(text, name),
      type?.(file.name) || (kind && kindOf(file.name) === kind) || shape ? 1 : 0,
      text === 'transparent' && facts?.transparent ? 1 : 0,
      0.9 * fit(text, said),
      0.8 * fit(text, nearest),
      0.6 * fit(text, outer)
    );
  });
}

export const average = (fits: readonly number[]): number =>
  fits.length ? fits.reduce((a, b) => a + b, 0) / fits.length : 0;

/** Whether a word is one that only the photo itself can answer. */
export const needsFacts = (query: Query): boolean =>
  query.words.some((w) => w.is !== 'text' || SHAPES.has(w.text) || w.text === 'transparent');
