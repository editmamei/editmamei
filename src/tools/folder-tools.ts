/**
 * list_folder: what is inside one folder, so a model can use a folder of logos, photos or fonts by naming the folder
 * instead of every file. Editor-neutral (no Photoshop or GIMP call) and read-only: it reads names, sizes and dates, never
 * a file's contents. One level per call: a subfolder is listed, not entered, and a link is reported, never followed, so
 * a call names everything it can reach. The folder must be on this computer's own drives (the same local-path rule every
 * path argument goes through), and a path with a ".." part is refused rather than resolved.
 */
import { lstat, readdir } from 'node:fs/promises';
import { win32 as pathWin32, posix as pathPosix } from 'node:path';
import type { ToolDefinition, ToolResult } from '../core/tool-registry.js';
import { localPathProblem } from '../utils/local-path.js';

export const LIST_FOLDER_TOOL = 'list_folder';

/** At most this many entries come back from one folder. */
export const MAX_FOLDER_ENTRIES = 500;

export type EntryKind =
  'folder' | 'image' | 'font' | 'video' | 'audio' | 'data' | 'document' | 'link' | 'other';

const KIND_BY_EXT: Record<string, EntryKind> = {};
const kinds: Array<[EntryKind, string[]]> = [
  [
    'image',
    [
      'jpg',
      'jpeg',
      'png',
      'gif',
      'webp',
      'tif',
      'tiff',
      'bmp',
      'heic',
      'heif',
      'avif',
      'svg',
      'psd',
      'xcf',
      'dng',
      'cr2',
      'cr3',
      'nef',
      'arw',
      'raf',
      'orf',
      'rw2',
    ],
  ],
  ['font', ['ttf', 'otf', 'ttc', 'woff', 'woff2']],
  ['video', ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi']],
  ['audio', ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac']],
  ['data', ['json', 'csv', 'tsv', 'txt', 'md', 'yaml', 'yml', 'xml']],
  ['document', ['pdf', 'docx', 'doc', 'pptx', 'key', 'pages']],
];
for (const [kind, exts] of kinds) for (const e of exts) KIND_BY_EXT[e] = kind;

const FILTERS = ['all', 'image', 'font', 'video', 'audio', 'data', 'document'] as const;
type Filter = (typeof FILTERS)[number];

export interface FolderEntry {
  name: string;
  path: string;
  kind: EntryKind;
  bytes?: number;
  modified?: string;
}

export interface FolderToolDeps {
  platform?: string;
  readdir?: (dir: string) => Promise<string[]>;
  lstat?: typeof lstat;
}

function kindOfFile(name: string): EntryKind {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? (KIND_BY_EXT[name.slice(dot + 1).toLowerCase()] ?? 'other') : 'other';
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

export function createFolderTools(deps: FolderToolDeps = {}): ToolDefinition[] {
  const platform = deps.platform ?? process.platform;
  const pathImpl = platform === 'win32' ? pathWin32 : pathPosix;
  const list = deps.readdir ?? ((dir: string) => readdir(dir));
  const stat = deps.lstat ?? lstat;
  return [
    {
      tool: {
        name: LIST_FOLDER_TOOL,
        description:
          "List what is inside one folder on this computer: its subfolders, and its files with each one's full path, kind " +
          '(image, font, video, audio, data, document), size and date. Use it when the user points at a folder of material ' +
          '(logos, photos, fonts, clips) instead of naming each file, then pass the paths it returns to the tool that uses ' +
          'them. One level per call: list a subfolder by its own path. Links are shown, not followed. Reads names only, never ' +
          `a file's contents; names starting with a dot are left out; at most ${MAX_FOLDER_ENTRIES} entries. Works with either editor.`,
        inputSchema: {
          type: 'object' as const,
          properties: {
            path: { type: 'string', description: 'Full path of the folder to list.' },
            kind: {
              type: 'string',
              enum: [...FILTERS],
              default: 'all',
              description: 'Only files of this kind (subfolders are always listed). Default all.',
            },
          },
          required: ['path'],
        },
        outputSchema: {
          type: 'object',
          properties: {
            folder: { type: 'string' },
            entries: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  path: { type: 'string' },
                  kind: { type: 'string' },
                  bytes: { type: 'number' },
                  modified: { type: 'string' },
                },
              },
            },
            truncated: { type: 'boolean' },
          },
        },
        annotations: {
          title: 'List a folder',
          readOnlyHint: true,
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
        },
      },
      handler: async (args: Record<string, unknown>): Promise<ToolResult> => {
        const problem = folderPathProblem(args.path, platform);
        if (problem) return errorResult(problem);
        const kindArg = args.kind ?? 'all';
        if (typeof kindArg !== 'string' || !(FILTERS as readonly string[]).includes(kindArg))
          return errorResult(`"kind" must be one of ${FILTERS.join(', ')}.`);
        const filter = kindArg as Filter;
        const folder = pathImpl.resolve(args.path as string);

        const self = await stat(folder).catch(() => undefined);
        if (!self) return errorResult(`There is no folder at ${folder}.`);
        if (self.isSymbolicLink())
          return errorResult(
            `${folder} is a link, which is not followed. List the folder it points to by its own path.`
          );
        if (!self.isDirectory()) return errorResult(`${folder} is a file, not a folder.`);

        let names: string[];
        try {
          names = await list(folder);
        } catch {
          return errorResult(
            `The folder ${folder} could not be read (no permission, or it is not available).`
          );
        }
        names = names.filter((n) => !n.startsWith('.')).sort((a, b) => a.localeCompare(b));

        const entries: FolderEntry[] = [];
        let truncated = false;
        for (const name of names) {
          const path = pathImpl.join(folder, name);
          const st = await stat(path).catch(() => undefined);
          if (!st) continue;
          let kind: EntryKind;
          if (st.isSymbolicLink()) kind = 'link';
          else if (st.isDirectory()) kind = 'folder';
          else if (st.isFile()) kind = kindOfFile(name);
          else continue;
          if (filter !== 'all' && kind !== 'folder' && kind !== filter) continue;
          if (entries.length >= MAX_FOLDER_ENTRIES) {
            truncated = true;
            break;
          }
          entries.push({
            name,
            path,
            kind,
            ...(kind !== 'folder' && kind !== 'link' ? { bytes: st.size } : {}),
            modified: st.mtime.toISOString(),
          });
        }

        const folders = entries.filter((e) => e.kind === 'folder').length;
        const files = entries.length - folders;
        const lines = entries.map((e) => `[${e.kind}] ${e.path}`);
        const head =
          `${folder}: ${files} file${files === 1 ? '' : 's'}, ${folders} folder${folders === 1 ? '' : 's'}` +
          (filter !== 'all' ? ` (kind ${filter})` : '') +
          (truncated ? `, cut at ${MAX_FOLDER_ENTRIES} entries` : '') +
          '.';
        return {
          content: [{ type: 'text' as const, text: [head, ...lines].join('\n') }],
          structuredContent: { folder, entries, truncated },
        };
      },
    },
  ];
}
