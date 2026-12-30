// The app's end of the messages with the Photos page. The page comes from the account's server, runs in a frame that can reach nothing
// (PhotosFrame.svelte), and asks the app for all it needs:
//
//   page -> app   { photos: 1, n, do, with }        one of the names below, with its fields
//   app -> page   { photos: 1, n, reply }           { ok: true, ... } or { ok: false, error }
//   app -> page   { photos: 1, tell, ... }          unasked: `changed`, `adding` { done, of }, `dropped`
//
// `hello` comes first, and its answer names what this app does (`can`). So a page that learned more still runs here, without the new
// part. What is not on these lists is refused, whatever the page is.
import { invoke } from '@tauri-apps/api/core';
import { errorText } from './errors';
import { addPhotos, askLibrary, replyOf, setSmall, type Reply } from './library';

export const PHOTOS_CONTRACT = 1;

/** Sent on to the account under the same name (`Asked` in src-tauri/src/remote/library.rs). */
const ACCOUNT = ['summary', 'list', 'ids', 'photo', 'trash', 'restore', 'remove', 'empty-trash', 'rename', 'arrange', 'album-create', 'album-rename', 'album-delete', 'settings'];

export type PhotosMode = 'manage' | 'pick';
/** What the page may ask: everything but choosing on the Photos page, and only looking and choosing in the chat. */
export const MAY: Readonly<Record<PhotosMode, readonly string[]>> = {
  manage: [...ACCOUNT, 'small', 'file', 'set-small', 'add', 'save', 'open', 'visit'],
  pick: ['summary', 'list', 'small', 'pick']
};

export const PLACES = ['edits', 'links', 'sign-in'] as const;
export type Place = (typeof PLACES)[number];

/** What the app itself does for the page. Each ends once the person is done with it. */
export interface PhotosHost {
  /** The files the person chooses now. */
  choose(): Promise<string[]>;
  open(id: string): Promise<void>;
  visit(to: Place): Promise<void>;
  pick(id: string): Promise<void>;
  /** Says a sentence that the page has no words for. */
  say(sentence: string): void;
  /** An answer said that the sign-in is over. */
  signedOut(): void;
}

const no = (error: string): Reply => ({ ok: false, error });
/** The person changed their mind, or was told already: the page says nothing. */
const STOPPED = 'stopped';

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === 'string';

export class PhotosDoor {
  /** The page has asked `hello`, so it hears what it is told. */
  open = false;
  /** The files that were dropped on the window and that the page has not asked for yet. */
  private held: string[] = [];

  constructor(
    private readonly mode: PhotosMode,
    private readonly host: PhotosHost,
    /** Hands the page a message. `give`: what goes over to it instead of being copied. */
    private readonly send: (message: Record<string, unknown>, give?: Transferable[]) => void
  ) {}

  /** Tells the page something it did not ask for. */
  tell(what: 'changed' | 'adding' | 'dropped', more: Record<string, unknown> = {}): void {
    if (this.open) this.send({ photos: PHOTOS_CONTRACT, tell: what, ...more });
  }

  /** Photos were dropped on the window. The page asks for them, since it knows which album is open. */
  dropped(paths: readonly string[]): void {
    if (!this.takesDrops || !paths.length) return;
    this.held.push(...paths);
    this.tell('dropped');
  }

  get takesDrops(): boolean {
    return this.open && this.mode === 'manage';
  }

  /** A message of the page. Each question gets one answer, however long that takes. */
  async hear(message: unknown): Promise<void> {
    if (!isRecord(message) || message.photos !== PHOTOS_CONTRACT || !Number.isSafeInteger(message.n)) return;
    const { n, do: what, with: fields } = message;
    let reply: Reply;
    try {
      reply = text(what) && isRecord(fields) ? await this.answer(what, fields) : no('bad_request');
    } catch (e) {
      this.host.say(errorText(e));
      reply = no(STOPPED);
    }
    if (reply.error === 'signed_out') this.host.signedOut();
    this.send({ photos: PHOTOS_CONTRACT, n, reply }, reply.bytes instanceof ArrayBuffer ? [reply.bytes] : []);
  }

  private async answer(what: string, fields: Record<string, unknown>): Promise<Reply> {
    if (what === 'hello') {
      this.open = true;
      return { ok: true, mode: this.mode, can: MAY[this.mode] };
    }
    // The name that was looked at is the one that goes on.
    if (!MAY[this.mode].includes(what) || 'do' in fields) return no('bad_request');
    if (ACCOUNT.includes(what)) return askLibrary(what, fields);
    const { id } = fields;
    switch (what) {
      case 'small':
      case 'file':
        return text(id) ? this.bytes(id, what) : no('bad_request');
      case 'set-small':
        return text(id) && fields.bytes instanceof ArrayBuffer ? setSmall(id, new Uint8Array(fields.bytes)) : no('bad_request');
      case 'add':
        return this.add(fields);
      case 'save':
        return replyOf(invoke('library_save', { ids: fields.ids }));
      case 'open':
      case 'pick':
        if (!text(id)) return no('bad_request');
        await this.host[what](id);
        return { ok: true };
      case 'visit': {
        const to = PLACES.find((p) => p === fields.to);
        if (!to) return no('bad_request');
        await this.host.visit(to);
        return { ok: true };
      }
      default:
        return no('bad_request');
    }
  }

  private bytes(id: string, which: 'small' | 'file'): Promise<Reply> {
    const asked = invoke<unknown>('library_bytes', { id, which });
    return replyOf(asked.then((bytes) => (bytes instanceof ArrayBuffer ? { ok: true, bytes } : null)));
  }

  /** The files come from the person: chosen in the system's window or dropped on this one. The page never names one. */
  private async add({ album, dropped }: Record<string, unknown>): Promise<Reply> {
    if (album !== undefined && !text(album)) return no('bad_request');
    const paths = dropped === true ? this.held.splice(0) : await this.host.choose();
    if (!paths.length) return no(STOPPED);
    return addPhotos(paths, album, (done, of) => this.tell('adding', { done, of }));
  }
}
