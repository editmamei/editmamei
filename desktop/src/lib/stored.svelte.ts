// The photos the person keeps in their account, as the window shows them (src-tauri/src/remote/stored.rs). This computer asks
// for them with its own key; the window holds neither the key nor an address.
import { invoke } from '@tauri-apps/api/core';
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
  /** The photos whose small picture was made here, since the account has none. */
  private drawn = new Set<string>();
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
      if (reading === this.reading) this.error = errorText(e);
    } finally {
      if (reading === this.reading) this.loading = false;
    }
  }

  /** Whether there is a small picture to show. */
  pictured(p: StoredPhoto): boolean {
    return p.small || this.drawn.has(p.id);
  }

  /** Shows this picture for a photo that was added from here, until the app closes. */
  draw(id: string, picture: string): void {
    this.drawn.add(id);
    this.pictures.set(id, Promise.resolve(picture));
  }

  /** The small picture, as an address an `img` can show. Null when there is none now; it is asked for again later. */
  picture(id: string): Promise<string | null> {
    const known = this.pictures.get(id);
    if (known) return known;
    const asked = this.turn(() => invoke<string>('remote_stored_small', { id })).catch(() => {
      this.pictures.delete(id);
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
    this.photos = [];
    this.next = null;
    this.storage = null;
    this.loading = false;
    this.error = '';
    this.pictures.clear();
    this.drawn.clear();
    if (this.shown) void this.load();
  }
}

export const stored = new Stored();
