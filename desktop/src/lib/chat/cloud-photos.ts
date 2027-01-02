// Cloud photos in the chat: three small tools of the app, for every model. One finds a photo in the person's account by
// name, one brings it to this computer so the engine can open it, and one adds a finished photo. The model never gets an
// address, and only a photo that was found in this chat can be brought here.
import { baseName } from './describe';
import { ADD_PHOTO_TOOL, FIND_PHOTOS_TOOL, GET_PHOTO_TOOL } from './tools';
import type { Outcome } from './results';
import type { ToolSpec } from './types';
import { connectDownload, listConnectPhotos, sizeLabel } from '../connect';
import { connectLinkState as link } from '../connect-state.svelte';
import { errorCode, errorText } from '../errors';
import { addPhotos, askLibrary, libraryFile, whyNot, type Reply } from '../library';

export const CLOUD_SPECS: readonly ToolSpec[] = [
  {
    name: FIND_PHOTOS_TOOL,
    description:
      "Find photos in the user's cloud photos (their Editmamei account) by name or album. Gives the id, name, date and size of each, newest first. Changes nothing.",
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string', description: 'The name of the photo or album, or a part of it. Empty: the newest photos.' } },
      required: ['name']
    }
  },
  {
    name: GET_PHOTO_TOOL,
    description: `Bring one of the user's cloud photos to this computer, so it can be opened or placed. Gives the path of the file. Call ${FIND_PHOTOS_TOOL} first.`,
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: `The id that ${FIND_PHOTOS_TOOL} gave.` } },
      required: ['id']
    }
  },
  {
    name: ADD_PHOTO_TOOL,
    description:
      "Add a photo file on this computer to the user's cloud photos. Only when the user asks for it. Export the finished photo to a file first. The photos that are there stay as they are.",
    inputSchema: {
      type: 'object',
      properties: { file_path: { type: 'string', description: 'The full path of the file.' } },
      required: ['file_path']
    }
  }
];

export const isCloudTool = (name: string): boolean => CLOUD_SPECS.some((s) => s.name === name);

/** The system prompt's part about them. */
export const CLOUD_PHOTOS_PROMPT =
  "Cloud photos: the photos the user keeps in their Editmamei account, on the Cloud photos page of this app. They are not in a folder: never look for them with the folder listing or ask for their path. " +
  `When the user speaks of their cloud photos, or names a photo without saying where it is, call ${FIND_PHOTOS_TOOL} before you ask for a folder. To work on one, call ${GET_PHOTO_TOOL} and open the file it gives. ` +
  `When the user asks to save a finished photo there, export it to a file and call ${ADD_PHOTO_TOOL}.`;

/** Photos in one answer of the account, the answers one search reads, and the albums it looks into. */
const PAGE = 200;
const PAGES = 5;
const ALBUMS = 5;
/** Photos one answer names. */
const SHOWN = 20;
const DAY_MS = 24 * 3600 * 1000;

const SIGNED_OUT =
  'The user is signed out of their Editmamei account, so their cloud photos cannot be reached. They can sign in on the Cloud photos page of this app. If they did not mean cloud photos, ask which folder the photo is in.';
const NO_STORAGE = "The user's plan does not include photo storage, so no photos are kept in the account.";
const NO_ANSWER = 'The account of the user could not be asked about their cloud photos. Try again in a moment.';
const CHANGED = 'The sign-in or the chat changed meanwhile. Nothing was done.';
const OTHER_SIGN_IN = "The user's sign-in ended or changed after their last message, so nothing was done with their cloud photos. Once they are signed in, they can ask again.";
const STILL_GOING = 'The chat stopped, but the photo was already on its way to the cloud photos and may still arrive there. The user can delete it in their account.';
const PLAN_MODE = 'Plan mode is on, so this was not done. Say in the plan which photo it is about; the user switches to Edit to carry it out.';

/** A photo that was found in this chat. */
interface Found {
  id: string;
  name: string;
  /** What tells it from another one of that name. */
  about: string;
  album: string;
  /** When it came there, to put the newest first. */
  at: number;
  /** Its file on this computer, for the sign-in `era`. `here`: the one in the photo folder, and not a copy. */
  file: (era: number) => Promise<{ path: string; here: boolean }>;
}

const said = (text: string): Outcome => ({ text, images: [], isError: false });
const failed = (text: string): Outcome => ({ text, images: [], isError: true });

/** A name from the account, on one line and in quotes: it is a name, whatever it says. */
const quoted = (name: string): string =>
  // Also without the signs that turn text around or do not show.
  // eslint-disable-next-line no-control-regex
  JSON.stringify(name.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, ' ').slice(0, 200));

const day = (at: number | string): string => {
  const d = new Date(at);
  const two = (n: number) => String(n).padStart(2, '0');
  return Number.isNaN(d.getTime()) ? 'unknown' : `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
};

/** The time of day, by this computer's clock. */
const clock = (at: string): string => new Date(at).toTimeString().slice(0, 8);

const words = (s: string): string => s.normalize('NFC').toLowerCase().replace(/[\s_-]+/g, ' ').trim();
/** A name as people say it: without the ending of a photo, since a .jpg may be a .jpeg. */
const bare = (s: string): string => words(s.replace(/\.(jpe?g|png|webp|tiff?|hei[cf]|psd|psb|xcf|dng|cr[23]|nef|arw|raf|orf|rw2)$/i, ''));

/** The photos that a name fits, those with exactly that name first. An empty one fits all. */
export function matching<T extends Pick<Found, 'name' | 'album'>>(photos: readonly T[], name: string): { exact: T[]; others: T[] } {
  const want = bare(name.trim()) || words(name);
  const parts = want.split(' ').filter(Boolean);
  if (!parts.length) return { exact: [], others: [...photos] };
  const exact = photos.filter((p) => bare(p.name) === want);
  const others = photos.filter((p) => {
    const text = `${words(p.name)} ${words(p.album)}`;
    return !exact.includes(p) && parts.every((w) => text.includes(w));
  });
  return { exact, others };
}

/** The work's own end, or `stopped` as soon as the person stops the turn. The work itself may go on. */
function unlessStopped<T>(work: Promise<T>, signal: AbortSignal, stopped: () => T): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => {
      try {
        resolve(stopped());
      } catch (e) {
        reject(e as Error);
      }
    };
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  });
}

const aborted = (): never => {
  throw new DOMException('Aborted', 'AbortError');
};

/** Why nobody is signed in, or null when someone is. */
async function signInGap(): Promise<string | null> {
  if (!link.status) await link.refresh();
  if (link.linked) return null;
  return link.status ? SIGNED_OUT : link.error || NO_ANSWER;
}

/** A photo as the account lists it. */
interface Kept {
  id: string;
  name: string;
  bytes: number;
  original: string | null;
  addedAt: number;
}

const about = (p: Kept, album: string): string =>
  [`added ${day(p.addedAt)}`, sizeLabel(p.bytes), ...(album ? [`album ${quoted(album)}`] : []), ...(p.original ? ['an edited version'] : [])].join(', ');

const keptPhoto = (p: Kept, album: string): Found => ({ id: p.id, name: p.name, about: about(p, album), album, at: p.addedAt, file: (era) => libraryFile(p.id, era) });

/** Why the account did not do it, for the model. */
const refused = (said: Reply): string =>
  said.error === 'no_storage' || said.error === 'closed' ? NO_STORAGE : said.error === 'signed_out' ? OTHER_SIGN_IN : whyNot(said.error);

/** The albums that a part of this name is in the name of. */
async function albumsLike(name: string, era: number): Promise<{ id: string; name: string }[]> {
  const parts = words(name).split(' ').filter(Boolean);
  const said = parts.length ? await askLibrary('summary', {}, era) : null;
  const albums = said?.ok && Array.isArray(said.albums) ? (said.albums as { id: string; name: string }[]) : [];
  return albums.filter((a) => parts.some((w) => words(a.name).includes(w)));
}

/** Whether there are photos after the first `count`: the account says only what is there, never that there is more. */
async function goesOn(count: number, where: { album?: string }, era: number): Promise<boolean> {
  const next = await askLibrary('list', { ...where, offset: count, limit: 1, order: 'newest' }, era);
  return next.ok && (next.photos as Kept[]).length > 0;
}

export class CloudPhotos {
  /** What was found in this chat, by id. */
  private known = new Map<string, Found>();
  /** The ids of exports, by the link each stands for, which the model is never given. */
  private exports = new Map<string, string>();
  private count = 0;
  /** The round in which the person was asked about each upload. */
  private askedIn = new Map<string, number>();
  /** Counts the times all of it was forgotten, so that nothing of an earlier account is kept. */
  private round = 0;

  /** Forgets what was found: another chat begins, or someone signs in or out. */
  forget(): void {
    this.round++;
    this.known.clear();
    this.exports.clear();
    this.askedIn.clear();
  }

  /** The person is about to be asked about this upload. Their yes counts only for the account that is signed in now. */
  asking(callId: string): void {
    this.askedIn.set(callId, this.round);
  }

  /** The photos kept in the account, newest first, and what the answer has to say about them. No name: only the newest. */
  private async kept(name: string, era: number, signal: AbortSignal): Promise<{ photos: Found[]; note: string; more?: boolean }> {
    const all = new Map<string, Found>();
    const upTo = () => `Only the newest ${all.size} photos were looked at. The Cloud photos page shows the older ones.`;
    try {
      let more = true;
      for (let n = 0; more && n < (name ? PAGES : 1) && !signal.aborted; n++) {
        const page = await askLibrary('list', { offset: n * PAGE, limit: PAGE, order: 'newest' }, era);
        if (!page.ok) return { photos: [...all.values()], note: [refused(page), all.size ? upTo() : ''].filter(Boolean).join(' ') };
        const photos = page.photos as Kept[];
        for (const p of photos) all.set(p.id, keptPhoto(p, ''));
        more = photos.length === PAGE;
      }
      if (!name) return { photos: [...all.values()], note: '', more };
      const notes = more && !signal.aborted && (await goesOn(PAGES * PAGE, {}, era)) ? [upTo()] : [];
      const albums = await albumsLike(name, era);
      for (const album of albums.slice(0, ALBUMS)) {
        if (signal.aborted) break;
        const page = await askLibrary('list', { album: album.id, limit: PAGE, order: 'newest' }, era);
        const photos = page.ok ? (page.photos as Kept[]) : [];
        for (const p of photos) all.set(p.id, keptPhoto(p, album.name));
        if (photos.length === PAGE && (await goesOn(PAGE, { album: album.id }, era))) notes.push(`Only the newest ${PAGE} photos of the album ${quoted(album.name)} were looked at.`);
      }
      if (albums.length > ALBUMS) notes.push(`Only ${ALBUMS} of the ${albums.length} albums with such a name were looked into.`);
      return { photos: [...all.values()], note: notes.join(' ') };
    } catch (e) {
      // What was read until then still counts.
      return { photos: [...all.values()], note: all.size ? `${errorText(e)} ${upTo()}` : errorText(e) };
    }
  }

  /** The exports of the last 24 hours. A list that did not come stops nothing, and the answer says so. */
  private async exported(era: number): Promise<{ photos: Found[]; note: string }> {
    const lists = await listConnectPhotos(undefined, era).catch(() => null);
    if (!lists) return { photos: [], note: 'The exports of the last 24 hours could not be looked at.' };
    const photos = lists.downloads.map((d) => {
      const id = this.exports.get(d.url) ?? `export-${++this.count}`;
      this.exports.set(d.url, id);
      const until = Date.parse(d.expiresAt);
      const ends = Number.isNaN(until) ? '' : `, there until ${day(until)} ${clock(d.expiresAt)}`;
      // It stays for a day. One whose end cannot be read counts as the oldest of them.
      const at = (Number.isNaN(until) ? Date.now() : until) - DAY_MS;
      return { id, name: d.name, about: `exported in the last 24 hours${ends}`, album: '', at, file: async (era: number) => ({ path: await connectDownload(d.url, era), here: false }) };
    });
    return { photos, note: '' };
  }

  private async find(args: Record<string, unknown>, asked: Promise<number>, signal: AbortSignal): Promise<Outcome> {
    const round = this.round;
    const name = typeof args.name === 'string' ? args.name.trim() : '';
    const era = await asked;
    const [kept, exported] = await Promise.all([this.kept(name, era, signal), this.exported(era)]);
    if (round !== this.round || signal.aborted) return failed(CHANGED);
    const all = [...kept.photos, ...exported.photos];
    const { exact, others } = matching(all, name);
    const hits = name ? [...exact, ...others] : others.sort((a, b) => b.at - a.at);
    // For no name, only the newest are looked at anyway.
    const notes = [name || !kept.photos.length ? kept.note : '', exported.note].filter(Boolean).join(' ');
    const note = notes ? `\n${notes}` : '';
    if (!hits.length) {
      if (!all.length) return notes ? failed(notes) : said("There are no photos in the user's cloud photos.");
      return said(`None of the ${all.length} cloud photos that were looked at is called ${quoted(name)}. Tell the user, and ask for another name.${note}`);
    }
    const shown = hits.slice(0, SHOWN);
    for (const p of shown) this.known.set(p.id, p);
    const head = name ? `${hits.length} of the user's cloud photos ${hits.length === 1 ? 'fits' : 'fit'} ${quoted(name)}` : "The user's newest cloud photos";
    const rest = hits.length - shown.length;
    const more = !rest ? '' : name ? `; these are ${shown.length} of them` : `, and there ${rest === 1 && !kept.more ? 'is' : 'are'} ${kept.more ? 'more' : `${rest} more`}`;
    const next =
      exact.length === 1 || hits.length === 1
        ? `${hits.length > 1 ? 'Only the first has that name. ' : ''}Get it with ${GET_PHOTO_TOOL}.`
        : 'Ask the user which one they mean, unless they already said. Tell them apart by date, size or album, never by id.';
    return said(`${head}${more}:\n${shown.map((p) => `- id ${p.id}: ${quoted(p.name)}, ${p.about}`).join('\n')}\n${next}${note}`);
  }

  private async get(args: Record<string, unknown>, asked: Promise<number>, signal: AbortSignal, mayRead: (path: string) => void): Promise<Outcome> {
    const round = this.round;
    const photo = typeof args.id === 'string' ? this.known.get(args.id.trim()) : undefined;
    if (!photo) return failed(`"id" has to be one that ${FIND_PHOTOS_TOOL} gave in this chat. Call it first.`);
    const { path, here } = await photo.file(await asked);
    // The answer may come after a stop, a new chat or a sign-out: the file is then no longer this chat's to read.
    if (signal.aborted || round !== this.round) return failed(CHANGED);
    mayRead(path);
    return said(
      `${quoted(photo.name)} is on this computer now. Open it with this path, exactly as it is:\n${path}\n` +
        (here
          ? 'It is in the photo folder of the user: a change saved to this file goes to their cloud photos by itself, as a new version beside the original.'
          : 'It is a copy: a change to it does not reach the cloud photos.')
    );
  }

  private async add(call: { id: string; args: Record<string, unknown> }, asked: Promise<number>, signal: AbortSignal, onItsWay: () => void): Promise<Outcome> {
    const { args } = call;
    const round = this.askedIn.get(call.id);
    const path = typeof args.file_path === 'string' ? args.file_path.trim() : '';
    if (!path) return failed('"file_path" is needed: the full path of the file to add. Nothing was added.');
    if (signal.aborted || round !== this.round) return failed(CHANGED);
    // It may wait for others that are on their way. Until its turn it can still be stopped.
    const { failed: not } = (await addPhotos([path], undefined, onItsWay, () => signal.aborted, asked)) as { failed?: { error: string }[] };
    if (not?.length) return failed(`${refused({ ok: false, error: not[0]!.error })} Nothing was added.`);
    return said(`${quoted(baseName(path))} is in the user's cloud photos now.`);
  }

  /**
   * Runs one of the tools. `era`: the sign-in the turn began under, and no later one is asked anything. `editing`: the chat may
   * change things. `mayRead`: the chat may open this file, and only it.
   */
  async run(
    call: { id: string; name: string; args: Record<string, unknown> },
    opts: { era: Promise<number>; signal: AbortSignal; editing: boolean; mayRead: (path: string) => void }
  ): Promise<Outcome> {
    if (call.name !== FIND_PHOTOS_TOOL && !opts.editing) return failed(PLAN_MODE);
    let onItsWay = false;
    const work = async (): Promise<Outcome> => {
      const gap = await signInGap();
      if (gap) return failed(gap);
      try {
        if (call.name === FIND_PHOTOS_TOOL) return await this.find(call.args, opts.era, opts.signal);
        if (call.name === GET_PHOTO_TOOL) return await this.get(call.args, opts.era, opts.signal, opts.mayRead);
        return await this.add(call, opts.era, opts.signal, () => (onItsWay = true));
      } catch (e) {
        if (errorCode(e) === 'signed_out') return failed(OTHER_SIGN_IN);
        throw e;
      }
    };
    // An upload that has begun goes on in the app, so nobody is told that it was stopped.
    return unlessStopped(work(), opts.signal, () => (onItsWay ? failed(STILL_GOING) : aborted()));
  }
}

export const cloudPhotos = new CloudPhotos();
