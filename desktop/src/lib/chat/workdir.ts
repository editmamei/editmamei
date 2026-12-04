// Where the chat's model may write temporary files (for example a photo exported to place it in a layout). Without one
// named, models guessed: "/tmp" (missing on Windows), then C:\Users\Public, which every account on the computer can
// read (12-03 test). The user's own temp folder exists on every platform and belongs to their account alone.
import { downloadDir, tempDir } from '@tauri-apps/api/path';

let cached: Promise<string | null> | undefined;

/** The user's temp folder, without a trailing separator; null when the system can't say. Asked once per app run. */
export function chatWorkDir(resolve: () => Promise<string> = tempDir): Promise<string | null> {
  cached ??= resolve()
    .then((d) => d.replace(/[\\/]+$/, '') || null)
    .catch(() => null);
  return cached;
}

/** For tests: forget the cached folder. */
export function resetChatWorkDir(): void {
  cached = undefined;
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

/** The system prompt's rule for files the person asks for. */
export function exportDirLine(dir: string): string {
  return (
    `Saving for the user: files the user asks for (an export, a copy, a finished version) go in the folder ${dir} ` +
    'unless the user names another place. Tell the user the full path of every file you save, written out in full ' +
    'inside backticks (for example `C:\\Users\\name\\Downloads\\photo.jpg`), so they can click it to open it.'
  );
}
