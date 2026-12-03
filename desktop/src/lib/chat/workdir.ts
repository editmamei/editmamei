// Where the chat's model may write temporary files (for example a photo exported to place it in a layout). Without one
// named, models guessed: "/tmp" (missing on Windows), then C:\Users\Public, which every account on the computer can
// read (12-03 test). The user's own temp folder exists on every platform and belongs to their account alone.
import { tempDir } from '@tauri-apps/api/path';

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
