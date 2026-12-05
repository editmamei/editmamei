import { closeSync, constants, openSync, renameSync, rmSync, writeSync } from 'node:fs';

/**
 * Writes `text` to `file` through a temporary file beside it, readable only by this user, then renames it into place.
 * The temporary file is always new and never reached through a link: a leftover is removed first (removing a link
 * removes only the link), and the open refuses a name that exists and, where the system has the flag, a link.
 */
export function writePrivateAtomic(file: string, text: string): void {
  const tmp = `${file}.editmamei.${process.pid}.tmp`;
  rmSync(tmp, { force: true });
  const flags =
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);
  const fd = openSync(tmp, flags, 0o600);
  try {
    try {
      writeSync(fd, text);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}
