// The person's Editmamei account and cloud photos (Editmamei Connect) from the window. Everything with a token or a network address is a Rust command:
// the window only calls them, and gives the MCP client a `fetch` that routes through `connect_http`.
import { errorText } from './errors';
import type { ProLeft } from './pro-words';
import { invoke } from '@tauri-apps/api/core';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { FetchLike } from '@modelcontextprotocol/client';
import { version } from '../../package.json';

export const CONNECT_ORIGIN = 'https://connect.editmamei.com';
export const CONNECT_MCP_URL = `${CONNECT_ORIGIN}/mcp`;

export interface ConnectStatus {
  linked: boolean;
  /** Why the link ended on its own (a sentence), when it did. */
  message: string | null;
  /** A sign-in from before the app had its own is stored: it can only be replaced or removed. */
  old?: boolean;
  /** After a sign-out: what it did to Pro that came with the sign-in; null when none did. */
  pro?: ProLeft | null;
}

interface HttpOut {
  status: number;
  headers: [string, string][];
  body: string;
}

export const connectStatus = () => invoke<ConnectStatus>('connect_status');
export const connectLink = () => invoke<ConnectStatus>('connect_link');
export const connectUnlink = () => invoke<ConnectStatus>('connect_unlink');
/** Ends the sign-in that is waiting for the browser (the pending `connectLink` then fails with a sentence). */
export const connectLinkCancel = () => invoke<void>('connect_link_cancel');
/** Streams one of Connect's download links to disk (Rust checks the link) and returns the file's path. `era`: the sign-in it is for, if that may be over by now. */
export const connectDownload = (url: string, era?: number) => invoke<string>('connect_download', { url, ...(era === undefined ? {} : { era }) });

/**
 * The number of the sign-in there is now. Work that waits takes it as it begins and goes with it: someone else may be signed in
 * by then, before this window has heard of it.
 */
export const signInEra = (): Promise<number> => {
  const asked = invoke<number>('library_era');
  // It may never be needed. Whoever waits for it hears what went wrong.
  asked.catch(() => undefined);
  return asked;
};

type Invoke = (cmd: string, args: Record<string, unknown>) => Promise<unknown>;

const BODYLESS = new Set([101, 204, 205, 304]);

/** What Tauri rejects with: a string, or an Error. */
const sentence = errorText;

/**
 * The MCP client's `fetch`, carried by the one Rust command. The window never sets Authorization (Rust adds
 * it) and opens no connection of its own. A GET (the optional server-to-client stream) is answered with a
 * local 405: this window only asks questions and reads the answers. `era`: the sign-in it is for, if that may be over by now.
 */
export function makeConnectFetch(call: Invoke = invoke as Invoke, era?: number): FetchLike {
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url;
    const method = (init?.method ?? 'GET').toUpperCase();
    if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (method === 'GET') return new Response(null, { status: 405, headers: { allow: 'POST, DELETE' } });
    const headers: [string, string][] = [...new Headers(init?.headers ?? {}).entries()];
    const body = typeof init?.body === 'string' ? init.body : null;
    let out: HttpOut;
    try {
      out = (await call('connect_http', { method, url, headers, body, ...(era === undefined ? {} : { era }) })) as HttpOut;
    } catch (e) {
      throw new Error(sentence(e));
    }
    return new Response(out.body === '' || BODYLESS.has(out.status) ? null : out.body, {
      status: out.status,
      headers: out.headers
    });
  };
}

// ---- the photos

export interface DownloadItem {
  name: string;
  url: string;
  /** ISO time the link stops working, or '' when the server gave none. */
  expiresAt: string;
}
export interface UploadItem {
  name: string;
  format: string;
  bytes: number;
  uploadedAt: string;
}
export interface PhotoLists {
  downloads: DownloadItem[];
  uploads: UploadItem[];
}

const FILES_PATH = /^\/files\/[a-f0-9]{32}\/[A-Za-z0-9][A-Za-z0-9._-]{0,90}$/;
const plain = (v: unknown, max: number): string =>
  // eslint-disable-next-line no-control-regex
  typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, max) : '';

/** A link worth offering "Open in Photoshop" for. The Rust command checks again before anything is fetched. */
export function isConnectFileLink(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 600) return false;
  try {
    const u = new URL(value);
    return (
      u.origin === CONNECT_ORIGIN && !u.search && !u.hash && !u.username && !u.password && FILES_PATH.test(u.pathname)
    );
  } catch {
    return false;
  }
}

/** The two lists from `my_photos`' structured result; a row that is not well formed is left out. */
export function parsePhotoLists(structured: unknown): PhotoLists {
  const out: PhotoLists = { downloads: [], uploads: [] };
  if (!structured || typeof structured !== 'object') return out;
  const sc = structured as { downloads?: unknown; uploads?: unknown };
  if (Array.isArray(sc.downloads)) {
    for (const row of sc.downloads.slice(0, 50)) {
      const r = (row ?? {}) as Record<string, unknown>;
      if (!isConnectFileLink(r.url)) continue;
      out.downloads.push({ name: plain(r.name, 200) || 'photo', url: r.url, expiresAt: plain(r.expires_at, 40) });
    }
  }
  if (Array.isArray(sc.uploads)) {
    for (const row of sc.uploads.slice(0, 50)) {
      const r = (row ?? {}) as Record<string, unknown>;
      const name = plain(r.name, 200);
      if (!name) continue;
      out.uploads.push({
        name,
        format: plain(r.format, 20),
        bytes: typeof r.bytes === 'number' && Number.isFinite(r.bytes) ? r.bytes : 0,
        uploadedAt: plain(r.uploaded_at, 40)
      });
    }
  }
  return out;
}

/** "expires in 3 h", "expires in 20 min", "expired". */
export function expiryLabel(iso: string, now: number = Date.now()): string {
  const t = Date.parse(iso);
  if (!iso || Number.isNaN(t)) return '';
  const min = Math.round((t - now) / 60000);
  if (min <= 0) return 'expired';
  if (min < 60) return `expires in ${min} min`;
  const h = Math.round(min / 60);
  return h < 48 ? `expires in ${h} h` : `expires in ${Math.round(h / 24)} days`;
}

export function sizeLabel(bytes: number): string {
  return bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** Asks Connect for the person's photos (`my_photos`: free, read-only) through a short MCP session, all of it for the sign-in `era`. */
export async function listConnectPhotos(call: Invoke = invoke as Invoke, era?: number): Promise<PhotoLists> {
  const transport = new StreamableHTTPClientTransport(new URL(CONNECT_MCP_URL), { fetch: makeConnectFetch(call, era) });
  const client = new Client({ name: 'editmamei-desktop', version }, { capabilities: {} });
  try {
    await client.connect(transport);
    const res = await client.callTool({ name: 'my_photos', arguments: {} });
    if (res.isError) {
      const text = (Array.isArray(res.content) ? res.content : [])
        .map((c) => (c.type === 'text' ? c.text : ''))
        .join(' ')
        .trim();
      throw new Error(text || 'Your cloud photos could not be listed.');
    }
    return parsePhotoLists(res.structuredContent);
  } finally {
    // Ends the server's session (a DELETE), so a refresh does not leave one behind.
    await transport.terminateSession().catch(() => {});
    await client.close().catch(() => {});
  }
}
