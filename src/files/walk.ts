/**
 * Looks through a folder and the folders inside it, the nearest first, within a set number of files and a set time. A
 * link is reported and never followed, so nothing outside the folder is named.
 */
import { lstat as nodeLstat, readdir as nodeReaddir } from 'node:fs/promises';
import { isAppFolder, isLitter, kindOf, type EntryKind } from './kinds.js';

/** At most this many names are looked at. */
export const MAX_WALKED = 20_000;
/** At most this many folders inside each other. */
export const MAX_DEPTH = 8;
const WALK_MS = 5_000;
const AT_ONCE = 32;

export interface Found {
  name: string;
  /** Its full path. */
  path: string;
  /** Its folder's full path. */
  folder: string;
  kind: EntryKind;
  bytes: number;
  /** When it was last changed, in ms. */
  modified: number;
  /** 0 for what lies straight in the folder that was asked for. */
  depth: number;
  /** Named here, but kept by a cloud service: reading it would download it. */
  away: boolean;
}

export interface FoundFolder {
  name: string;
  path: string;
  depth: number;
  /** What lies straight in it. */
  files: number;
  images: number;
  folders: number;
  /** When its newest file was last changed, in ms; 0 for none. */
  newest: number;
  /** It was not looked into, or not to the end. */
  cut: boolean;
}

export interface Walk {
  files: Found[];
  /** Every folder that was seen, with the ones that were asked for at depth -1. */
  folders: FoundFolder[];
  links: { name: string; path: string }[];
  /** Folders that could not be read. */
  unread: number;
  /** It stopped before it had seen everything. */
  cut: boolean;
}

export interface WalkDeps {
  readdir?: (dir: string) => Promise<string[]>;
  lstat?: typeof nodeLstat;
  join: (...parts: string[]) => string;
  now?: () => number;
}

/** Runs `each` over a list, a few at a time, in order. */
export async function atOnce<T, R>(
  list: readonly T[],
  each: (item: T, i: number) => Promise<R>,
  count = AT_ONCE
): Promise<R[]> {
  const out = new Array<R>(list.length);
  let next = 0;
  const one = async () => {
    while (next < list.length) {
      const i = next++;
      out[i] = await each(list[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(count, list.length) }, one));
  return out;
}

/** A file whose content takes no room on the disk is only a name for one in the cloud. A tiny one may live in the index. */
const isAway = (st: { size: number; blocks?: number }) => st.blocks === 0 && st.size > 4096;

export async function walk(roots: readonly string[], deps: WalkDeps): Promise<Walk> {
  const list = deps.readdir ?? ((dir: string) => nodeReaddir(dir));
  const lstat = deps.lstat ?? nodeLstat;
  const now = deps.now ?? Date.now;
  const until = now() + WALK_MS;
  const out: Walk = { files: [], folders: [], links: [], unread: 0, cut: false };
  let seen = 0;
  const folderAt = (path: string, name: string, depth: number): FoundFolder => {
    const f = { name, path, depth, files: 0, images: 0, folders: 0, newest: 0, cut: false };
    out.folders.push(f);
    return f;
  };
  const queue = roots.map((r) => folderAt(r, r, -1));
  for (let at = queue.shift(); at; at = queue.shift()) {
    const here = at;
    if (seen >= MAX_WALKED || now() > until || here.depth >= MAX_DEPTH) {
      here.cut = out.cut = true;
      continue;
    }
    let names: string[];
    try {
      names = await list(here.path);
    } catch {
      out.unread++;
      here.cut = true;
      continue;
    }
    names = names.filter((n) => !isLitter(n));
    if (names.length > MAX_WALKED - seen) {
      names.length = MAX_WALKED - seen;
      here.cut = out.cut = true;
    }
    seen += names.length;
    const stats = await atOnce(names, (n) =>
      now() > until ? Promise.resolve(null) : lstat(deps.join(here.path, n)).catch(() => undefined)
    );
    names.forEach((name, i) => {
      const st = stats[i];
      if (st === null) here.cut = out.cut = true;
      if (!st) return;
      const path = deps.join(here.path, name);
      if (st.isSymbolicLink()) out.links.push({ name, path });
      else if (st.isDirectory()) {
        if (isAppFolder(name)) return;
        here.folders++;
        queue.push(folderAt(path, name, here.depth + 1));
      } else if (st.isFile()) {
        const modified = st.mtime.getTime();
        const kind = kindOf(name);
        here.files++;
        if (kind === 'image') here.images++;
        here.newest = Math.max(here.newest, modified);
        out.files.push({
          name,
          path,
          folder: here.path,
          kind,
          bytes: st.size,
          modified,
          depth: here.depth + 1,
          away: isAway(st),
        });
      }
    });
  }
  return out;
}
