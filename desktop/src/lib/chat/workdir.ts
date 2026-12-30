// Where the chat's model may write temporary files (for example a photo exported to place it in a layout). Without one
// named, models guessed: "/tmp" (missing on Windows), then C:\Users\Public, which every account on the computer can
// read (12-03 test). The system temp folder is no answer either: on Linux it is the shared /tmp. So the app makes its
// own folder in its cache, readable by this account alone (`chat_work_dir`), on every platform.
import { invoke } from '@tauri-apps/api/core';
import { downloadDir, homeDir } from '@tauri-apps/api/path';

let cached: Promise<string | null> | undefined;

/** The app's private work folder, without a trailing separator; null when it can't be made. Asked once per app run. */
export function chatWorkDir(
  resolve: () => Promise<string> = () => invoke<string>('chat_work_dir')
): Promise<string | null> {
  cached ??= resolve()
    .then((d) => d.replace(/[\\/]+$/, '') || null)
    .catch(() => null);
  return cached;
}

let cachedHome: Promise<string | null> | undefined;

/** The person's home folder, without a trailing separator; null when the system can't say. Asked once per app run. */
export function userHome(resolve: () => Promise<string> = homeDir): Promise<string | null> {
  cachedHome ??= resolve()
    .then((d) => d.replace(/[\\/]+$/, '') || null)
    .catch(() => null);
  return cachedHome;
}

/** Rust's check of a folder before it is saved as a setting: it must exist, be a folder and not be a drive or system folder. Rejects with a sentence. */
export const checkFolder = (path: string) => invoke<void>('check_folder', { path });

/** For tests: forget the cached folders. */
export function resetChatWorkDir(): void {
  cached = undefined;
  cachedHome = undefined;
}

/** The system prompt's rule for reading the person's files. */
export function workFolderLine(dir: string): string {
  const where = dir.trim()
    ? `the working folder ${dir.trim()} and the folders inside it`
    : 'no working folder (none is set in Settings)';
  return (
    `Reading files: you can read files in ${where}, and in folders the user allows for this chat, without asking. ` +
    'Reading a file anywhere else asks the user first, so ask them which folder to use when you need their files and ' +
    'they have not said. Only ever read down into a folder you were given, never the folders above it.'
  );
}

/** The system prompt's rule for temporary files. */
export function workDirLine(dir: string): string {
  return (
    `Temporary files: when a step needs one (for example exporting the photo to place it in a layout), write it only ` +
    `in the folder ${dir}, with a name starting "editmamei-". Never write to a shared or public folder, to /tmp, or ` +
    "over the user's own files."
  );
}

/** A folder as the prompt names it: one line, no trailing separator (a drive root keeps its own). */
function cleanDir(d: string): string | null {
  // eslint-disable-next-line no-control-regex
  const flat = d.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  const bare = flat.replace(/[\\/]+$/, '');
  if (/^[A-Za-z]:$/.test(bare)) return `${bare}\\`;
  return bare || (flat ? flat.slice(0, 1) : null);
}

/**
 * Where files the person asks for are saved: the folder they chose in Settings, else their Downloads folder (the temp
 * folder is somewhere nobody looks). Null when neither is known.
 */
export async function chatExportDir(chosen: string, resolve: () => Promise<string> = downloadDir): Promise<string | null> {
  if (chosen.trim()) return cleanDir(chosen);
  try {
    return cleanDir(await resolve());
  } catch {
    return null;
  }
}

/** The system prompt's rule for PhotoCraft, which writes in one folder of its own only. The engine puts a bare name there. */
export const PHOTOCRAFT_SAVES_LINE =
  'PhotoCraft saves only in its own output folder, so the folders above do not work for a photo that is open in it: give ' +
  'export_photo a file name without a folder (for example "portrait.jpg"), for a temporary file too. The answer has the ' +
  'full path: use that one from then on.';

/** The system prompt's rule for files the person asks for. */
export function exportDirLine(dir: string): string {
  return (
    `Saving for the user: files the user asks for (an export, a copy, a finished version) go in the folder ${dir} ` +
    'unless the user names another place. Tell the user the full path of every file you save, written out in full ' +
    'inside backticks (for example `C:\\Users\\name\\Downloads\\photo.jpg`), so they can click it to open it.'
  );
}
