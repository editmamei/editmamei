// The photos the person keeps in their account, as the window shows them (src-tauri/src/remote/stored.rs). This computer asks
// for them with its own key; the window holds neither the key nor an address.
import { invoke } from '@tauri-apps/api/core';
import { smallOf } from './chat/attachments';
import { connectLinkState as link } from './connect-state.svelte';
import { errorText } from './errors';

export interface StoredPhoto {
  id: string;
  name: string;
  bytes: number;
  /** The photo it is an edited version of. */
  original: string | null;
  /** Milliseconds since the Unix epoch. */
  added_at: number;
  /** It has a small picture. */
  small: boolean;
  /** The folder of its album in the photo folder. */
  album: string | null;
  /** It is in the photo folder on this computer. */
  here: boolean;
}

export interface StoredPage {
  storage: boolean;
  photos: StoredPhoto[];
  next: string | null;
}

/** Small pictures asked for at one time. */
const AT_ONCE = 6;
const PICTURES = 400;
/** A larger photo is not fetched only for a small picture of it, as on the web page. */
const MAX_DRAWN = 40_000_000;

/** What the window can draw, by the end of a photo's name: a HEIC on a Mac only. Null for the rest. */
export function drawnAs(name: string, userAgent: string = typeof navigator === 'undefined' ? '' : navigator.userAgent): string | null {
  const end = /\.(\w+)$/.exec(name)?.[1]?.toLowerCase() ?? '';
  if (['heic', 'heif', 'hif'].includes(end)) return /macintosh/i.test(userAgent) ? 'image/heic' : null;
  return ({ jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' } as Record<string, string>)[end] ?? null;
}

/** One page of the list, newest first: the first one, or the one after `next` of the page before. */
export const storedPage = (after: string | null) => invoke<StoredPage>('remote_stored', { after });

/** Adds a photo file to the account. Its id there. */
export const addStored = (path: string) => invoke<string>('remote_stored_add', { path });

/** The path of the photo's file on this computer: the one in the photo folder, or else a copy that is downloaded now. */
export const storedFile = (id: string) => invoke<string>('remote_stored_file', { id });

/** Saves a photo where the person says in the system's dialog. Its path, or null when they chose no place. */
export const saveStored = (p: StoredPhoto) => invoke<string | null>('remote_stored_save', { id: p.id, name: p.name });

export class Stored {
  photos = $state.raw<StoredPhoto[]>([]);
  next = $state<string | null>(null);
  /** False: the account has no photo storage. Null: not known yet. */
  storage = $state<boolean | null>(null);
  loading = $state(false);
  error = $state('');
  /** The page shows the list. One that is cleared then is read again, since nothing else would. */
  shown = false;
  /** The newest reading; one that ends after another began is dropped. */
  private reading = 0;
  private pictures = new Map<string, Promise<string | null>>();
  /** The photos whose small picture was made here as they were added. */
  private drawn = new Set<string>();
  /** Whole photos are fetched and drawn one at a time. */
  private line: Promise<unknown> = Promise.resolve();
  /** The photos that could not be drawn here. */
  private undrawable = new Set<string>();
  /** The account takes no pictures from here now. No more whole photos are fetched for it: each would come again at every start of the app. */
  private refused = false;
  /** Goes up when this computer may be in another account. */
  private round = 0;
  private running = 0;
  private waiting: (() => void)[] = [];

  /** Reads the list from its start, as far as it was shown. */
  load = (): Promise<void> => this.read(Math.max(1, this.photos.length));

  /** Adds the next page. */
  more = async (): Promise<void> => {
    if (!this.loading && this.next) await this.read(this.photos.length + 1, this.photos, this.next);
  };

  private async read(want: number, before: StoredPhoto[] = [], after: string | null = null): Promise<void> {
    const reading = ++this.reading;
    this.loading = true;
    try {
      let all = before;
      do {
        const page: StoredPage = await storedPage(after);
        if (reading !== this.reading) return;
        // A photo added meanwhile moves the others down a place.
        const known = new Set(all.map((p) => p.id));
        all = [...all, ...page.photos.filter((p) => !known.has(p.id))];
        after = page.next;
        this.storage = page.storage;
      } while (after && all.length < want);
      this.photos = all;
      this.next = after;
      this.error = '';
    } catch (e) {
      if (reading !== this.reading) return;
      this.error = errorText(e);
      // A sign-in that ended shows the sign-in again.
      void link.noteFailure();
    } finally {
      if (reading === this.reading) this.loading = false;
    }
  }

  /** Whether there is a small picture to show, or one can be made. */
  pictured(p: StoredPhoto): boolean {
    return p.small || this.drawn.has(p.id) || (p.bytes <= MAX_DRAWN && drawnAs(p.name) !== null);
  }

  /** Shows this picture for a photo that was added from here, and gives it to the account. */
  draw(id: string, picture: string): void {
    this.drawn.add(id);
    this.pictures.set(id, Promise.resolve(picture));
    void this.give(id, picture);
  }

  /** False: the account takes none now. One that only did not arrive says nothing about the next. */
  private give(id: string, picture: string): Promise<boolean> {
    return invoke<boolean>('remote_stored_draw', { id, picture }).then(
      (takes) => takes !== false,
      () => true
    );
  }

  /** The small picture of a photo that has none in the account: from the whole photo, which gets it for good. */
  private make(p: StoredPhoto): Promise<string | null> {
    const round = this.round;
    let taken: Promise<boolean> | undefined;
    const made = this.line.then(async () => {
      if (!this.shown || this.refused || round !== this.round) throw new Error('It is not fetched now.');
      const photo = await invoke<ArrayBuffer>('remote_stored_whole', { id: p.id });
      const picture = await smallOf(new Blob([photo], { type: drawnAs(p.name) ?? '' }));
      if (round !== this.round) return picture;
      if (picture) taken = this.give(p.id, picture);
      else this.undrawable.add(p.id);
      return picture;
    });
    // The next one waits for the account's answer to this one.
    this.line = made
      .then(async () => {
        if ((await taken) === false && round === this.round) this.refused = true;
      })
      .catch(() => undefined);
    return made;
  }

  /** The small picture, as an address an `img` can show. Null when there is none now; it is asked for again later. */
  picture(p: StoredPhoto): Promise<string | null> {
    const { id } = p;
    // It may have got one elsewhere since.
    if (this.undrawable.has(id)) {
      if (!p.small) return Promise.resolve(null);
      this.undrawable.delete(id);
      this.pictures.delete(id);
    }
    const known = this.pictures.get(id);
    if (known) return known;
    const asked: Promise<string | null> = (p.small ? this.turn(() => invoke<string>('remote_stored_small', { id })) : this.make(p)).catch(() => {
      if (this.pictures.get(id) === asked) this.pictures.delete(id);
      return null;
    });
    this.pictures.set(id, asked);
    if (this.pictures.size > PICTURES) this.pictures.delete(this.pictures.keys().next().value as string);
    return asked;
  }

  private async turn<T>(f: () => Promise<T>): Promise<T> {
    // Whoever ends hands its place on, so `running` stays as it is.
    if (this.running < AT_ONCE) this.running++;
    else await new Promise<void>((go) => this.waiting.push(go));
    try {
      return await f();
    } finally {
      const go = this.waiting.shift();
      if (go) go();
      else this.running--;
    }
  }

  /** Forgets what was shown: this computer may be in another account next. */
  clear(): void {
    this.reading++;
    this.round++;
    this.photos = [];
    this.next = null;
    this.storage = null;
    this.loading = false;
    this.error = '';
    this.pictures.clear();
    this.drawn.clear();
    this.undrawable.clear();
    this.refused = false;
    if (this.shown) void this.load();
  }
}

export const stored = new Stored();
