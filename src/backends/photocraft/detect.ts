/**
 * Finds PhotoCraft's command line tool, `photocraft-cli`, filesystem-only: nothing is started, so
 * this is safe to run while the server boots (the version is checked on first use, when the
 * engine connects and reads PhotoCraft's command list).
 *
 * The locations are the ones PhotoCraft's own packages use (storytold/photocraft `packaging/`,
 * and the ArtCraft Launcher's install detection):
 *  - Windows: `ArtCraft\PhotoCraft\photocraft-cli.exe` under the per-user Programs folder or
 *    Program Files.
 *  - macOS: inside the app, `PhotoCraft.app/Contents/MacOS/photocraft-cli`, in `/Applications` or
 *    `~/Applications`.
 *  - Linux: the .deb and .rpm put it in `/usr/bin` (on PATH). An AppImage runs its bundled CLI as
 *    `<AppImage> --cli <args>`; the launcher and AppImage managers keep AppImages in
 *    `~/Applications`, `~/AppImages` or `~/.local/bin`.
 *  - Everywhere: `EDITMAMEI_PHOTOCRAFT_CLI` names it, and PATH is searched last.
 *
 * Every external input is injectable, as in `backends/gimp/detect.ts`, so each platform's branch
 * is testable on any host.
 */
import { existsSync, readdirSync } from 'node:fs';
import { homedir as osHomedir } from 'node:os';
import { posix as pathPosix, win32 as pathWin32 } from 'node:path';
import { localPathProblem } from '../../utils/local-path.js';
import { Logger } from '../../utils/logger.js';

const logger = new Logger('PhotoCraftDetect');

/** How to start `photocraft-cli`: the program, and arguments that go before the CLI's own. */
export interface PhotoCraftCli {
  command: string;
  /** `['--cli']` for an AppImage, which runs its bundled CLI only when asked to. */
  prefixArgs: string[];
  /** Where it was found, for the log and status. */
  source: 'env' | 'install' | 'path' | 'appimage';
}

export interface FindPhotoCraftOptions {
  platform?: string;
  env?: Record<string, string | undefined>;
  homedir?: string;
  exists?: (path: string) => boolean;
  /** The file names in a folder; empty when it can't be read. */
  list?: (dir: string) => string[];
}

/** A PhotoCraft AppImage's name: a release's own (`photocraft-0.24.6-linux-x86_64.AppImage`) or the bare app name. */
const APPIMAGE_NAME = /^photocraft(-[\w.+-]*-linux-[\w.-]+)?\.appimage$/i;

function listDir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function pathDirs(env: Record<string, string | undefined>, platform: string): string[] {
  const raw = env.PATH ?? env.Path ?? '';
  return raw.split(platform === 'win32' ? ';' : ':').filter((p) => p.length > 0);
}

function isAppImage(path: string): boolean {
  return /\.appimage$/i.test(path);
}

function cliAt(command: string, source: PhotoCraftCli['source']): PhotoCraftCli {
  return { command, prefixArgs: isAppImage(command) ? ['--cli'] : [], source };
}

/** `photocraft-cli`, or null when PhotoCraft isn't installed where its packages put it. */
export function findPhotoCraftCli(opts: FindPhotoCraftOptions = {}): PhotoCraftCli | null {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const home = opts.homedir ?? osHomedir();
  const exists = opts.exists ?? existsSync;
  const list = opts.list ?? listDir;
  const path = platform === 'win32' ? pathWin32 : pathPosix;
  const exe = platform === 'win32' ? 'photocraft-cli.exe' : 'photocraft-cli';

  const override = env.EDITMAMEI_PHOTOCRAFT_CLI?.trim();
  if (override) {
    // The same rule every configured path gets: a relative path would resolve against the
    // server's working folder, and a UNC path would reach out to another machine.
    const problem = localPathProblem(override, platform);
    if (problem) {
      logger.warn(
        `ignoring EDITMAMEI_PHOTOCRAFT_CLI (${problem}): it must be an absolute local path; ` +
          'searching the usual install locations'
      );
    } else if (exists(override)) {
      return cliAt(override, 'env');
    } else {
      logger.warn(
        `EDITMAMEI_PHOTOCRAFT_CLI names ${override}, which does not exist; searching the usual install locations`
      );
    }
  }

  const installs: string[] = [];
  if (platform === 'win32') {
    const roots = [
      env.LOCALAPPDATA ? path.join(env.LOCALAPPDATA, 'Programs') : null,
      env.ProgramFiles ?? env.PROGRAMFILES ?? 'C:\\Program Files',
    ];
    for (const root of roots)
      if (root) installs.push(path.join(root, 'ArtCraft', 'PhotoCraft', exe));
  } else if (platform === 'darwin') {
    for (const apps of ['/Applications', path.join(home, 'Applications')]) {
      installs.push(path.join(apps, 'PhotoCraft.app', 'Contents', 'MacOS', exe));
    }
  }
  for (const candidate of installs) if (exists(candidate)) return cliAt(candidate, 'install');

  for (const dir of pathDirs(env, platform)) {
    const candidate = path.join(dir, exe);
    if (exists(candidate)) return cliAt(candidate, 'path');
  }

  if (platform === 'linux') {
    for (const dir of ['Applications', 'AppImages', '.local/bin'].map((d) => path.join(home, d))) {
      // The newest release's name sorts last.
      const names = list(dir)
        .filter((n) => APPIMAGE_NAME.test(n))
        .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
      if (names.length) return cliAt(path.join(dir, names[0]), 'appimage');
    }
  }
  return null;
}
