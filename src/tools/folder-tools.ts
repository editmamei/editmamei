/**
 * list_folder: finds the file a person means. It looks through a folder and the ones inside it in one call, finds files
 * by the words used for them, says what each photo is, and can show many of them small in one picture. It works with no
 * editor and changes nothing.
 *
 * It reads names, sizes and dates, and of the photos it names also the beginning of the file (size in pixels, date,
 * camera, stars, keywords). For a sheet it reads the photos on it. A link is reported, never followed. The folder must
 * be on this computer's own drives (the same local-path rule every path argument goes through), and a path with a ".."
 * part is refused rather than resolved. An engine that serves another device looks in the shared folders only.
 */
import { lstat } from 'node:fs/promises';
import { win32 as pathWin32, posix as pathPosix } from 'node:path';
import type { ToolDefinition, ToolResult } from '../core/tool-registry.js';
import { sharedFoldersFromEnv, within } from '../core/remote-guard.js';
import type { EntryKind } from '../files/kinds.js';
import {
  MAX_FOLDERS,
  PAGE,
  PAGE_AFTER_NOTHING,
  choose,
  detailsOf,
  folderDetails,
  sameCamera,
  withFacts,
  type Choice,
  type Listed,
} from '../files/list.js';
import type { PhotoFacts } from '../files/photo-facts.js';
import { SHEET_PHOTOS, TILE, drawSheet } from '../files/sheet.js';
import type { SmallPicture } from '../files/small-jpeg.js';
import { smallPicture } from '../files/small-picture.js';
import { walk, type Walk } from '../files/walk.js';
import { localPathProblem } from '../utils/local-path.js';

export const LIST_FOLDER_TOOL = 'list_folder';

const FILTERS = ['all', 'image', 'font', 'video', 'audio', 'data', 'document'] as const;
type Filter = (typeof FILTERS)[number];

/** The kind meant by a word for it, such as "photos". */
function filterOf(value: unknown): Filter | undefined {
  if (value === undefined || value === null || value === '') return 'all';
  if (typeof value !== 'string') return undefined;
  const word = value.trim().toLowerCase().replace(/s$/, '');
  if (word === 'photo' || word === 'picture') return 'image';
  return FILTERS.find((f) => f === word);
}

/** How long the small pictures may take together. What is not drawn by then is left empty. */
const SHEET_MS = 12_000;

export interface FolderToolDeps {
  platform?: string;
  readdir?: (dir: string) => Promise<string[]>;
  lstat?: typeof lstat;
  /** The folders shared with another device; undefined for an engine that serves this computer. */
  shared?: () => ReturnType<typeof sharedFoldersFromEnv>;
  facts?: (path: string) => Promise<PhotoFacts>;
  picture?: (path: string, side: number) => Promise<SmallPicture | undefined>;
  now?: () => number;
}

function errorResult(text: string): ToolResult {
  return { content: [{ type: 'text' as const, text }], isError: true };
}

/** Why `value` cannot be listed, or undefined when it is a plain local absolute folder path with no ".." part. */
export function folderPathProblem(value: unknown, platform: string): string | undefined {
  switch (localPathProblem(value, platform)) {
    case undefined:
      break;
    case 'not_string':
      return '"path" is required: the full path of a folder on this computer.';
    case 'unc_or_device':
      return '"path" must be a folder on this computer\'s own drives: network shares, WebDAV addresses and device paths are refused.';
    case 'relative':
      return `"path" must be a full path, e.g. ${platform === 'win32' ? 'C:/Users/you/Pictures/logos' : '/Users/you/Pictures/logos'}.`;
    case 'no_drive':
      return '"path" must start with a drive letter, e.g. C:/Users/you/Pictures/logos.';
    case 'unstable':
      return '"path" does not resolve to a stable full path. Pass a plain, full path.';
  }
  if ((value as string).split(/[\\/]/).includes('..'))
    return '"path" must not contain ".." parts: name the folder itself, as a full path.';
  return undefined;
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
/** A name is anyone's text: it stays on its own line. */
const line = (s: string) => s.replace(/[\r\n]+/g, ' ');

export function createFolderTools(deps: FolderToolDeps = {}): ToolDefinition[] {
  const platform = deps.platform ?? process.platform;
  const paths = platform === 'win32' ? pathWin32 : pathPosix;
  const stat = deps.lstat ?? lstat;
  const now = deps.now ?? Date.now;
  const shared = deps.shared ?? (() => sharedFoldersFromEnv());

  const folderProblem = async (folder: string): Promise<string | undefined> => {
    const self = await stat(folder).catch(() => undefined);
    if (!self) return `There is no folder at ${folder}.`;
    if (self.isSymbolicLink())
      return `${folder} is a link, which is not followed. List the folder it points to by its own path.`;
    return self.isDirectory() ? undefined : `${folder} is a file, not a folder.`;
  };

  return [
    {
      tool: {
        name: LIST_FOLDER_TOOL,
        description:
          'Find files on this computer. One call looks through a folder and the folders inside it, and names what is ' +
          'there, newest first, with the full path to pass on. Use it when the user points at a folder of material ' +
          '(photos, logos, fonts, clips) or names a file loosely. For photos it adds the size in pixels, the date ' +
          'taken, the camera, stars and keywords. find looks for one by the words the user used. sheet shows them ' +
          'small and numbered in one picture, for when names say nothing (IMG_4032). Links are named, not followed.',
        inputSchema: {
          type: 'object' as const,
          properties: {
            path: { type: 'string', description: 'Full path of the folder to look in.' },
            find: {
              type: 'string',
              description:
                "The user's own words for it: part of a name or folder, a date (June 2025), a type (raw, psd), a " +
                'shape (square), "5 stars", a keyword or a camera. Best match first.',
            },
            kind: {
              type: 'string',
              enum: [...FILTERS],
              default: 'all',
              description: 'Only files of this kind. Default all.',
            },
            sheet: {
              type: 'boolean',
              default: false,
              description: `Also show the photos: up to ${SHEET_PHOTOS} to a page, small, numbered like the list.`,
            },
            page: {
              type: 'integer',
              minimum: 1,
              default: 1,
              description: 'The next part of a long list.',
            },
          },
          // The server holds a call to this before the handler sees it. With shared folders, no path means all of them.
          required: shared() ? [] : ['path'],
        },
        outputSchema: {
          type: 'object',
          properties: {
            folder: { type: 'string' },
            shared_folders: { type: 'array', items: { type: 'string' } },
            output_folder: { type: 'string' },
            folders: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  path: { type: 'string' },
                  files: { type: 'number' },
                  images: { type: 'number' },
                },
              },
            },
            entries: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  number: { type: 'number' },
                  name: { type: 'string' },
                  path: { type: 'string' },
                  kind: { type: 'string' },
                  bytes: { type: 'number' },
                  modified: { type: 'string' },
                  width: { type: 'number' },
                  height: { type: 'number' },
                  taken: { type: 'string' },
                  camera: { type: 'string' },
                  stars: { type: 'number' },
                  title: { type: 'string' },
                  keywords: { type: 'array', items: { type: 'string' } },
                  transparent: { type: 'boolean' },
                  raw: { type: 'string' },
                  only_in_cloud: { type: 'boolean' },
                },
              },
            },
            total: { type: 'number' },
            page: { type: 'number' },
            pages: { type: 'number' },
            truncated: { type: 'boolean' },
            notes: { type: 'array', items: { type: 'string' } },
          },
        },
        annotations: {
          title: 'Find files',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
        },
      },
      handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
        const kind = filterOf(args.kind);
        if (!kind) return errorResult(`"kind" must be one of ${FILTERS.join(', ')}.`);
        const find = args.find ?? '';
        if (typeof find !== 'string') return errorResult('"find" must be text.');
        const sheetArg = args.sheet ?? false;
        if (!['true', 'false'].includes(String(sheetArg)))
          return errorResult('"sheet" must be true or false.');
        // Only photos have small pictures: of another kind the list alone is the answer.
        const wantsSheet = String(sheetArg) === 'true' && (kind === 'all' || kind === 'image');
        const pageArg = Math.trunc(Number(args.page ?? 1));
        if (Number.isNaN(pageArg)) return errorResult('"page" must be a whole number from 1.');
        const asked = Math.max(1, pageArg);

        const places = args.path === undefined ? shared() : undefined;
        let roots: string[];
        if (places) {
          const all = [...places.folders, ...(places.output ? [places.output] : [])];
          // One inside another is seen on the way through that one.
          roots = all.filter((r) => !all.some((o) => o !== r && within(r, o)));
        } else {
          const problem = folderPathProblem(args.path, platform);
          if (problem) return errorResult(problem);
          const folder = paths.resolve(args.path as string);
          const wrong = await folderProblem(folder);
          if (wrong) return errorResult(wrong);
          roots = [folder];
        }

        const seen = await walk(roots, {
          readdir: deps.readdir,
          lstat: stat,
          join: paths.join,
          now,
        });
        if (!places && seen.unread && !seen.files.length && !seen.folders.some((f) => f.depth >= 0))
          return errorResult(
            `The folder ${roots[0]} could not be read (no permission, or it is not available).`
          );

        const chosen = await choose(seen, {
          find,
          kind: wantsSheet ? 'image' : kind,
          own: !places,
          saved: (p) => places?.output !== undefined && within(p, places.output),
          inside: (folder) => {
            const root = roots.find((r) => folder === r || within(folder, r))!;
            const parts = paths.relative(root, folder).split(paths.sep).filter(Boolean).reverse();
            // A shared folder's own name is one of the words a person knows it by.
            return places ? [...parts, paths.basename(root)] : parts;
          },
          read: deps.facts,
          now,
        });
        const each = wantsSheet ? SHEET_PHOTOS : chosen.nothing ? PAGE_AFTER_NOTHING : PAGE;
        const pages = Math.max(1, Math.ceil(chosen.files.length / each));
        const page = Math.min(asked, pages);
        const shown = await withFacts(
          chosen.files.slice((page - 1) * each, page * each),
          deps.facts
        );

        let sheet: ToolResult['content'][number] | undefined;
        let undrawn: number[] = [];
        if (wantsSheet && shown.length) {
          const until = now() + SHEET_MS;
          const pictures: (SmallPicture | undefined)[] = [];
          for (const f of shown) {
            // One after the other, with a pause between: each takes the whole engine while it is drawn.
            await new Promise((done) => setImmediate(done));
            pictures.push(
              f.away || now() > until
                ? undefined
                : await (deps.picture ?? smallPicture)(f.path, TILE)
            );
          }
          undrawn = pictures.flatMap((p, i) => (p ? [] : [i + 1]));
          if (undrawn.length < shown.length)
            sheet = {
              type: 'image',
              data: drawSheet(pictures).data.toString('base64'),
              mimeType: 'image/jpeg',
            };
        }

        const { text, notes } = told({
          roots,
          places,
          kind,
          find,
          seen,
          chosen,
          shown,
          page,
          pages,
          wantsSheet,
          drawn: sheet !== undefined,
          undrawn,
        });
        const { folders } = foldersShown(chosen, page);
        return {
          content: [{ type: 'text' as const, text }, ...(sheet ? [sheet] : [])],
          structuredContent: {
            ...(places
              ? {
                  shared_folders: places.folders,
                  ...(places.output ? { output_folder: places.output } : {}),
                }
              : { folder: roots[0] }),
            folders: folders.map((f) => ({
              name: f.name,
              path: f.path,
              files: f.files,
              images: f.images,
            })),
            entries: [
              ...shown.map((f, i) => entryOf(f, wantsSheet ? i + 1 : undefined)),
              ...linksShown(seen, find, kind, page).map((l) => ({ ...l, kind: 'link' })),
            ],
            total: chosen.files.length,
            page,
            pages,
            truncated: seen.cut || pages > 1,
            ...(notes.length ? { notes } : {}),
          },
        };
      },
    },
  ];
}

function entryOf(f: Listed, number: number | undefined): Record<string, unknown> {
  return {
    ...(number === undefined ? {} : { number }),
    name: f.name,
    path: f.path,
    kind: f.kind,
    bytes: f.bytes,
    modified: new Date(f.modified).toISOString(),
    ...f.facts,
    ...(f.raw ? { raw: f.raw } : {}),
    ...(f.away ? { only_in_cloud: true } : {}),
  };
}

/** The folders come with the first page only. */
function foldersShown(chosen: Choice, page: number) {
  const folders = page === 1 ? chosen.folders.slice(0, MAX_FOLDERS) : [];
  return { folders, more: page === 1 ? chosen.folders.length - folders.length : 0 };
}

/** Links are named in a plain list only: one that is not followed answers no search. */
const linksShown = (seen: Walk, find: string, kind: 'all' | EntryKind, page: number) =>
  kind === 'all' && page === 1 && !find.trim() ? seen.links.slice(0, 10) : [];

interface Told {
  roots: string[];
  places: ReturnType<typeof sharedFoldersFromEnv>;
  kind: Filter;
  find: string;
  seen: Walk;
  chosen: Choice;
  shown: Listed[];
  page: number;
  pages: number;
  wantsSheet: boolean;
  drawn: boolean;
  undrawn: number[];
}

/** The answer as text. `notes` are the parts of it to act on, which an app may show without the rest. */
function told(o: Told): { text: string; notes: string[] } {
  const { chosen, seen, shown, page, pages } = o;
  const out: string[] = [];
  const notes: string[] = [];
  const note = (text: string) => {
    out.push(text);
    notes.push(text);
  };
  if (o.places) {
    out.push('Shared folders:', ...o.places.folders.map((f) => `- ${f}`));
    if (o.places.output) out.push(`Saved files go to: ${o.places.output}`);
  }
  const { folders, more } = foldersShown(chosen, page);
  const total = chosen.files.length;
  const what = o.kind === 'image' || o.wantsSheet ? 'photo' : o.kind === 'all' ? 'file' : o.kind;
  const inFolders = chosen.folders.length ? `, ${count(chosen.folders.length, 'folder')}` : '';
  const where = o.places ? '' : `${o.roots[0]}: `;

  if (chosen.nothing) {
    const words = chosen.unknown.map((w) => `"${w}"`).join(', ');
    note(
      `${where}Nothing here fits ${words} by name, date or details.` +
        (total ? ` This is what there is: ${count(total, what)}${inFolders}, newest first.` : '')
    );
    if (total && !o.wantsSheet && chosen.files.some((f) => f.kind === 'image'))
      note('To find a photo by what it shows, look at them small with sheet=true and no find.');
  } else if (chosen.unknown.length || o.find.trim()) {
    out.push(`${where}${count(total, what)} found${inFolders}, best match first.`);
    if (chosen.unknown.length)
      note(`Nothing fits ${chosen.unknown.map((w) => `"${w}"`).join(', ')}.`);
  } else out.push(`${where}${count(total, what)}${inFolders}, newest first.`);

  for (const f of folders) out.push(`[folder] ${line(f.path)} | ${folderDetails(f)}`);
  if (more > 0) note(`...and ${count(more, 'more folder')}: use find, or a folder's path.`);

  const camera = sameCamera(shown);
  if (camera) out.push(`All taken with ${camera}.`);
  shown.forEach((f, i) =>
    out.push(
      `${o.wantsSheet ? `${i + 1}. ` : ''}[${f.kind}] ${line(f.path)} | ${detailsOf(f, { camera })}`
    )
  );
  for (const l of linksShown(seen, o.find, o.kind, page))
    out.push(`[link] ${line(l.path)} | not followed`);

  if (pages > 1)
    note(
      `Page ${page} of ${pages}.` +
        (page < pages ? ` page=${page + 1} goes on; find narrows it down.` : '')
    );
  if (o.wantsSheet && shown.length) {
    if (o.drawn) note('The picture shows them small, with the same numbers.');
    if (o.undrawn.length)
      note(
        `${o.drawn ? `Not drawn: ${o.undrawn.join(', ')}` : 'None of these could be drawn'} ` +
          '(a type that has no small picture, or the file is only in the cloud). Open one to see it.'
      );
  }
  if (chosen.someUnread)
    note('Not every photo was read for dates and keywords: the newest ones, on this computer.');
  if (seen.cut)
    note('There is more here than one call looks through: give the path of a folder inside it.');
  if (seen.unread) note(`${count(seen.unread, 'folder')} could not be read.`);
  return { text: out.join('\n'), notes };
}
