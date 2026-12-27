/** Which files and folders an answer names, in what order, and how much is said of each. */
import {
  average,
  dayOf,
  needsFacts,
  readQuery,
  wordFits,
  fit,
  partsOf,
  type Query,
} from './find.js';
import { extOf, isRaw, type EntryKind } from './kinds.js';
import { photoFacts, type PhotoFacts } from './photo-facts.js';
import { atOnce, type Found, type FoundFolder, type Walk } from './walk.js';

/** How many files one answer names. */
export const PAGE = 30;
/** The same when what was looked for is not there: enough to see what is. */
export const PAGE_AFTER_NOTHING = 12;
/** How many folders one answer names. */
export const MAX_FOLDERS = 24;
/** How many photos are read to find one by what it says of itself, and for how long. */
export const MAX_READ = 1500;
const READ_MS = 4_000;
/** What fits this much less than the best one is not named. */
const NEAR_BEST = 0.8;
const LEAST = 0.35;
/** A word that fits less than this may still be answered by the photo itself. */
const SURE = 0.75;

export interface Listed extends Found {
  facts?: PhotoFacts;
  /** The raw file of the same shot, beside it. */
  raw?: string;
}

export interface Choice {
  files: Listed[];
  folders: FoundFolder[];
  /** The words nothing here fits. All of them: `files` is then everything there is. */
  unknown: string[];
  nothing: boolean;
  /** Not every photo was read to look for a word in it. */
  someUnread: boolean;
}

export interface ChooseOptions {
  find?: string;
  kind: 'all' | EntryKind;
  /** The path that was asked for: what is straight in it comes first. */
  own: boolean;
  /** Whether a file is one that was saved here before, not a photo to start from. */
  saved: (path: string) => boolean;
  /** The names of the folders between the one asked for and this one, the nearest first. */
  inside: (folder: string) => string[];
  read?: (path: string) => Promise<PhotoFacts>;
  now?: () => number;
}

const natural = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/** A photo and its raw file are one shot: the raw is named on the photo's line. */
function paired(files: readonly Found[]): Listed[] {
  const key = (f: Found) =>
    `${f.folder}\n${f.name.slice(0, f.name.length - extOf(f.name).length).toLowerCase()}`;
  const raws = new Map(files.filter((f) => isRaw(f.name)).map((f) => [key(f), f]));
  const out: Listed[] = [];
  const taken = new Set<Found>();
  for (const f of files) {
    const raw = ['jpg', 'jpeg', 'heic', 'hif'].includes(extOf(f.name))
      ? raws.get(key(f))
      : undefined;
    if (raw) taken.add(raw);
    out.push(raw ? { ...f, raw: raw.path } : f);
  }
  return out.filter((f) => !taken.has(f));
}

const wantsRaw = (query: Query) =>
  query.words.some((w) => w.is === 'text' && (/^raws?$/.test(w.text) || isRaw(`x.${w.text}`)));

export async function choose(walk: Walk, o: ChooseOptions): Promise<Choice> {
  const query = readQuery(o.find ?? '');
  const byTime = (a: Found, b: Found) =>
    (query.oldest ? a.modified - b.modified : b.modified - a.modified) ||
    natural.compare(a.path, b.path);
  const wanted = walk.files.filter((f) => o.kind === 'all' || f.kind === o.kind);
  // "cr2" is split like a name is, so a raw type is looked for in the words as they were given.
  const rawAsked =
    wantsRaw(query) ||
    (o.find ?? '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .some((w) => isRaw(`x.${w}`));
  const files = rawAsked ? [...wanted] : paired(wanted);
  const folders = walk.folders.filter((f) => f.depth >= 0);

  const plain = (unknown: string[], someUnread = false): Choice => ({
    files: files
      .filter((f) => o.own || !o.saved(f.path))
      .sort(
        (a, b) =>
          Number(a.kind === 'other') - Number(b.kind === 'other') ||
          (o.own ? Number(a.depth > 0) - Number(b.depth > 0) : 0) ||
          byTime(a, b)
      ),
    folders: folders
      .filter((f) => f.depth <= 2 && (o.own || !o.saved(f.path)))
      .sort((a, b) => b.newest - a.newest || natural.compare(a.path, b.path)),
    unknown,
    nothing: unknown.length > 0,
    someUnread,
  });
  // A whole file name is that file, also one made of words that are otherwise passed over.
  const said = ` ${(o.find ?? '').toLowerCase().replace(/["']/g, ' ')} `;
  const exact = wanted.filter(
    (f) => f.name.includes('.') && said.includes(` ${f.name.toLowerCase()} `)
  );
  if (exact.length)
    return {
      files: exact.sort(
        (a, b) => Number(o.saved(a.path)) - Number(o.saved(b.path)) || byTime(a, b)
      ),
      folders: [],
      unknown: [],
      nothing: false,
      someUnread: false,
    };
  if (!query.words.length) return plain([]);

  const facts = new Map<Listed, PhotoFacts>();
  const fitsOf = (f: Listed) =>
    wordFits(query, { file: f, inside: o.inside(f.folder), facts: f.facts ?? facts.get(f) });
  let fits = new Map(files.map((f) => [f, fitsOf(f)]));
  let someUnread = false;
  const sure = [...fits.values()].some((each) => each.every((n) => n >= SURE));
  if (needsFacts(query) || !sure) {
    const now = o.now ?? Date.now;
    const until = now() + READ_MS;
    const photos = files.filter((f) => f.kind === 'image' && !f.away).sort(byTime);
    const first = photos.slice(0, MAX_READ);
    await atOnce(
      first,
      async (f) => {
        if (now() < until) facts.set(f, await (o.read ?? photoFacts)(f.path));
      },
      16
    );
    someUnread = facts.size < files.filter((f) => f.kind === 'image').length;
    fits = new Map(files.map((f) => [f, fitsOf(f)]));
  }

  const wordText = query.words.map((w) => w.text);
  const folderFits = folders.map((f) => {
    const outer = o.inside(f.path).slice(1).flatMap(partsOf);
    const own = wordText.map((w) => fit(w.toLowerCase(), partsOf(f.name)));
    const all = own.map((n, i) => Math.max(n, 0.75 * fit(wordText[i].toLowerCase(), outer)));
    return { f, all, named: Math.max(...own) >= 0.6 };
  });
  // A word that fits nothing here is said to, and does not count against what the other words fit: a whole request may be
  // given as it was said.
  const everyFit = [...fits.values(), ...folderFits.map((x) => x.all)];
  const known = wordText.map((_, i) => everyFit.some((each) => each[i] > 0));
  const over = (each: readonly number[]) => average(each.filter((_, i) => known[i]));
  // One that was saved here before is a copy: the photo itself goes first when both fit alike.
  const score = (f: Listed) => over(fits.get(f)!) * (o.saved(f.path) ? 0.97 : 1);
  const best = files.reduce((m, f) => Math.max(m, score(f)), 0);
  const near = folderFits
    .map(({ f, all, named }) => ({ f, score: named ? over(all) : 0 }))
    .filter((x) => x.score >= Math.max(LEAST, best * NEAR_BEST))
    .sort((a, b) => b.score - a.score || b.f.newest - a.f.newest)
    .map((x) => x.f);
  if (best < LEAST && !near.length) return plain(wordText, someUnread);
  const kept = files
    .filter((f) => score(f) >= Math.max(LEAST, best * NEAR_BEST))
    .sort((a, b) => Math.round((score(b) - score(a)) * 50) || byTime(a, b))
    .map((f) => (facts.has(f) ? { ...f, facts: facts.get(f) } : f));
  const unknown = wordText.filter((_, i) => !known[i]);
  return { files: kept, folders: near.slice(0, 5), unknown, nothing: false, someUnread };
}

/** Reads what the named photos say of themselves, those that were not read before. */
export const withFacts = (
  files: readonly Listed[],
  read: (path: string) => Promise<PhotoFacts> = photoFacts
): Promise<Listed[]> =>
  atOnce(
    files,
    async (f) =>
      f.facts || f.away || f.kind !== 'image' ? f : { ...f, facts: await read(f.path) },
    8
  );

export function sizeText(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** The camera, when every photo that names one names the same and saying it once is shorter. */
export function sameCamera(files: readonly Listed[]): string | undefined {
  const all = files.map((f) => f.facts?.camera).filter((c) => c !== undefined);
  return all.length >= 3 && new Set(all).size === 1 && all.length === files.length
    ? all[0]
    : undefined;
}

/** What is said of a file, in a few words. */
export function detailsOf(f: Listed, leaveOut: { camera?: string } = {}): string {
  const x = f.facts ?? {};
  const words = [x.title, ...(x.keywords ?? [])].filter(Boolean);
  return [
    x.width && x.height ? `${x.width}x${x.height}` : '',
    sizeText(f.bytes),
    x.taken ? `taken ${x.taken}` : `changed ${dayOf(f.modified)}`,
    x.camera && x.camera !== leaveOut.camera ? x.camera : '',
    x.stars ? `${x.stars} star${x.stars === 1 ? '' : 's'}` : '',
    x.transparent ? 'transparent' : '',
    words.length ? `"${words.join(', ')}"` : '',
    f.raw ? `raw file beside it (.${extOf(f.raw)})` : '',
    f.away ? 'only in the cloud, not on this computer yet' : '',
  ]
    .filter(Boolean)
    .join(', ');
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

export function folderDetails(f: FoundFolder): string {
  const others = f.files - f.images;
  const holds = [
    f.images ? count(f.images, 'image') : '',
    others ? count(others, f.images ? 'other file' : 'file') : '',
    f.folders ? count(f.folders, 'folder') : '',
  ].filter(Boolean);
  return (
    (holds.join(', ') || (f.cut ? 'not looked into' : 'empty')) +
    (f.newest ? `, newest ${dayOf(f.newest)}` : '')
  );
}
