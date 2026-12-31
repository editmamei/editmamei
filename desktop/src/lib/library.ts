// The photos the person keeps in their account, as the window asks for them (src-tauri/src/remote/library.rs). Rust adds the sign-in
// and holds every address: the window names a photo by its id. The Photos page (photos-door.ts) and the chat both ask here.
import { invoke } from '@tauri-apps/api/core';
import { bytesOf, smallPicture } from './chat/attachments';
import { signInEra } from './connect';
import { errorCode, errorText } from './errors';

/** `{ ok: true, ... }`, or `{ ok: false, error }` with a word that the Photos page knows. */
export type Reply = { ok: boolean; error?: string } & Record<string, unknown>;

/** The code of an error whose sentence the app shows itself. Every other one is a word for the page. */
const OWN = 'error';

/** What a command answered, or the word for why not. Throws where there is only a sentence. */
export async function replyOf(work: Promise<unknown>): Promise<Reply> {
  try {
    const said = await work;
    return typeof (said as Reply | null)?.ok === 'boolean' ? (said as Reply) : { ok: false, error: 'try_again' };
  } catch (e) {
    const code = errorCode(e);
    // Tauri's own words for fields that the command does not take: a newer page may send them.
    if (typeof e === 'string') return { ok: false, error: 'bad_request' };
    if (!code || code === OWN) throw e;
    return { ok: false, error: code };
  }
}

/** One question to the account. What each may ask, and with which fields, Rust checks. `of`: the sign-in it is for, if that may be over by now. */
export const askLibrary = (what: string, fields: Record<string, unknown> = {}, of?: number): Promise<Reply> =>
  replyOf(invoke('library_ask', { asked: { ...fields, do: what }, ...(of === undefined ? {} : { era: of }) }));

/** A photo's file on this computer: the one in the photo folder (`here`), or else a copy that is downloaded now. `of` as in `askLibrary`. */
export const libraryFile = (id: string, of?: number) =>
  invoke<{ path: string; here: boolean }>('library_file', { id, ...(of === undefined ? {} : { era: of }) });

/** The system's file picker: the paths the person chose. */
export const pickPhotos = () => invoke<string[]>('remote_stored_pick');

/** For what the page says itself, where the app or the chat has to say it. */
const WHY: Record<string, string> = {
  network: 'Editmamei could not be reached. Check your internet connection.',
  signed_out: 'Your sign-in has ended. Sign in again.',
  unsupported_file: 'It is not a kind of photo that can be added. JPEG, PNG, WebP, TIFF, HEIC, PSD and most raw camera files can.',
  file_too_large: 'It is over 100 MB, the most the app can add. The Photos page of your account takes larger ones.',
  unreadable: 'It could not be read. If it is on a network drive or only online, copy it to this computer first.',
  empty_file: 'The file is empty.',
  library_full: 'Your photo storage is full.',
  too_many_photos: 'Your photo storage holds as many photos as it can.',
  no_storage: 'Your plan does not include photo storage.',
  closed: 'Your plan does not include photo storage.',
  not_found: 'That photo is not in your account any more.',
  not_allowed: 'This sign-in may not use your cloud photos. Sign out, then sign in again.'
};

/** A sentence for one of the words. */
export const whyNot = (error: string | undefined): string => WHY[error ?? ''] ?? 'Your cloud photos did not answer as expected. Try again.';

/** The sentence for a thrown error, also for one that is a word. */
export const sentenceOf = (e: unknown): string => {
  const code = errorCode(e);
  return code && code in WHY ? WHY[code]! : errorText(e);
};

const PICTURE = 'data:image/jpeg;base64,';

/** `of`: the sign-in it is for, if that may be over by now. */
export const setSmall = (id: string, jpeg: Uint8Array, of?: number): Promise<Reply> =>
  replyOf(invoke('library_set_small', jpeg, { headers: { photo: id, ...(of === undefined ? {} : { era: String(of) }) } }));

/** Goes up when someone signs in or out: nothing that began before belongs to whoever is signed in now. */
let era = 0;
/** The adds of the person, one after the other, whichever page asked. */
let line: Promise<unknown> = Promise.resolve();
const watchers = new Set<() => void>();

/** Whoever shows the photos hears when some were added. Returns how to stop. */
export function whenAdded(run: () => void): () => void {
  watchers.add(run);
  return () => void watchers.delete(run);
}

/** Someone signs out or in: the photos that wait to be added stay here. */
export const endAdding = (): void => void era++;

/** Adds one photo for the sign-in `of`. With it goes the small picture that can be drawn of it here. */
async function addPhoto(path: string, album: string | undefined, of: number): Promise<Reply> {
  const mine = era;
  const said = await replyOf(invoke('library_add', { path, album: album ?? null, era: of }));
  if (!said.ok || said.already === true || typeof said.id !== 'string') return said;
  const picture = await smallPicture(path);
  // The account takes one when the photo is looked at, too.
  if (picture?.startsWith(PICTURE) && mine === era) await setSmall(said.id, bytesOf(picture.slice(PICTURE.length)), of).catch(() => undefined);
  return said;
}

/** Refusals that the next photo would get too. */
const FOR_ALL = ['network', 'signed_out', 'not_allowed', 'library_full', 'too_many_photos', 'no_storage', 'closed'];

const nameOf = (path: string): string => path.split(/[\\/]/).pop() || path;

/**
 * Adds photos one at a time, after those that are on their way. `tell` hears how far it is, first when it is their turn. `stopped`: those
 * that have not begun by then are not sent. `under`: the sign-in they go with, which is the one there is now if none is given and never
 * the one there is when it is their turn. The answer the Photos page waits for.
 */
export function addPhotos(
  paths: readonly string[],
  album: string | undefined,
  tell: (done: number, of: number) => void,
  stopped = () => false,
  under: Promise<number> = signInEra()
): Promise<Reply> {
  const mine = era;
  const asked = under.catch(() => null);
  const work = line.then(async (): Promise<Reply> => {
    const of = await asked;
    const failed: { name: string; error: string }[] = [];
    let [added, already] = [0, 0];
    let over = '';
    for (const [i, path] of paths.entries()) {
      if (of === null) over = 'try_again';
      else if (mine !== era) over = 'signed_out';
      else if (stopped()) over = 'stopped';
      if (!over && of !== null) {
        tell(i, paths.length);
        const said = await addPhoto(path, album, of).catch((): Reply => ({ ok: false, error: 'try_again' }));
        if (said.ok) {
          if (said.already === true) already++;
          else added++;
          continue;
        }
        if (FOR_ALL.includes(said.error ?? '')) over = said.error!;
        failed.push({ name: nameOf(path), error: said.error ?? 'try_again' });
      } else failed.push({ name: nameOf(path), error: over });
    }
    for (const run of added ? [...watchers] : []) run();
    const result = { added, already, failed };
    return over === 'signed_out' ? { ok: false, error: over, ...result } : { ok: true, ...result };
  });
  line = work.catch(() => undefined);
  return work;
}

export interface LibraryPage {
  contract: number;
  build: string;
  html: string;
}

let page: LibraryPage | null = null;

/**
 * The Photos page, which the account's server gives. The one that was shown last comes at once, and a newer one is there the
 * next time. `anew`: that one did not work.
 */
export async function libraryPage(anew = false): Promise<LibraryPage> {
  const fresh = invoke<LibraryPage>('library_page').then((p) => (page = p));
  if (!page || anew) return fresh;
  void fresh.catch((e) => {
    // This page is no longer served, so what it asks may not be answered.
    if (errorCode(e) === 'old_app') page = null;
  });
  return page;
}
