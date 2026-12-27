/** What a file is, told by its name alone. */
import { RAW_EXTENSIONS } from '../raw/libraw.js';

export type EntryKind =
  'folder' | 'image' | 'font' | 'video' | 'audio' | 'data' | 'document' | 'link' | 'other';

export const VECTOR_EXTENSIONS: readonly string[] = ['svg', 'ai', 'eps'];

const EXTENSIONS: ReadonlyArray<readonly [EntryKind, readonly string[]]> = [
  [
    'image',
    [
      ...['jpg', 'jpeg', 'png', 'gif', 'webp', 'tif', 'tiff', 'bmp', 'heic', 'heif', 'hif'],
      ...['avif', 'jxl', 'psd', 'psb', 'xcf', ...VECTOR_EXTENSIONS, ...RAW_EXTENSIONS],
    ],
  ],
  ['font', ['ttf', 'otf', 'ttc', 'woff', 'woff2']],
  ['video', ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi']],
  ['audio', ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac']],
  ['data', ['json', 'csv', 'tsv', 'txt', 'md', 'yaml', 'yml', 'xml']],
  ['document', ['pdf', 'docx', 'doc', 'pptx', 'key', 'pages', 'indd']],
];
const KIND_BY_EXT = new Map(EXTENSIONS.flatMap(([kind, exts]) => exts.map((e) => [e, kind])));

/** Settings and small pictures that cameras and photo apps keep beside a photo. */
const COMPANIONS = new Set(['xmp', 'aae', 'thm', 'pp3', 'dop', 'lrv']);

export function extOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export const kindOf = (name: string): EntryKind => KIND_BY_EXT.get(extOf(name)) ?? 'other';

export const isRaw = (name: string): boolean => RAW_EXTENSIONS.includes(extOf(name));

/** What a system or a photo app keeps for itself: no material for anyone. */
export const isLitter = (name: string): boolean =>
  name.startsWith('.') ||
  COMPANIONS.has(extOf(name)) ||
  /^(?:thumbs\.db|desktop\.ini|icon\r)$/i.test(name);

/** Folders that hold an app's own data, by the thousand. */
export const isAppFolder = (name: string): boolean =>
  name.startsWith('.') ||
  /^(?:node_modules|__macosx|\$recycle\.bin|system volume information|@eadir)$/i.test(name) ||
  /\.(?:lrdata|lrcat-data|photoslibrary|photolibrary|aplibrary|app|cocatalog)$/i.test(name);
