/** Whether a path stays inside a folder, by its text and by where its links lead. */
import { lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, join, posix, relative, win32 } from 'node:path';

/**
 * Whether the text of `p` is `root` or below it. Letter case counts except on Windows and macOS,
 * whose disks usually ignore it: elsewhere `/out/A` and `/out/a` are two folders.
 */
export function namedInside(root: string, p: string, platform: string = process.platform): boolean {
  const path = platform === 'win32' ? win32 : posix;
  const fold = (s: string) => (platform === 'win32' || platform === 'darwin' ? s.toLowerCase() : s);
  return stays(path.relative(fold(path.resolve(root)), fold(path.resolve(p))), path);
}

/** Whether a relative path goes neither up nor to another drive. */
function stays(rel: string, path: typeof posix | typeof win32): boolean {
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/**
 * Where `p` really is, every link followed; the parts that don't exist yet are added as named.
 * Undefined when that can't be told: a link to nowhere, or a folder that can't be read.
 */
function realPath(p: string): string | undefined {
  const missing: string[] = [];
  for (let at = p; ;) {
    try {
      return join(real(at), ...missing);
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') return undefined;
    }
    try {
      lstatSync(at);
      return undefined;
    } catch {
      // Nothing by that name: its folder decides.
    }
    const up = dirname(at);
    if (up === at) return undefined;
    missing.unshift(basename(at));
    at = up;
  }
}

function real(p: string): string {
  try {
    return realpathSync.native(p);
  } catch (e) {
    // Some Windows drives (a RAM disk) can't answer the system call; Node's own walk can.
    if ((e as { code?: string }).code === 'ENOENT') throw e;
    return realpathSync(p);
  }
}

/** Whether `p`, which may not exist yet, is really inside `root` once links are followed. */
export function reallyInside(root: string, p: string): boolean {
  const [r, full] = [realPath(root), realPath(p)];
  return (
    r !== undefined &&
    full !== undefined &&
    stays(relative(r, full), process.platform === 'win32' ? win32 : posix)
  );
}
