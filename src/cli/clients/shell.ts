/**
 * Tiny shell helpers used by adapters that detect / invoke external
 * binaries. Kept in its own module so test seams can stub them via
 * vi.mock without dragging in unrelated client logic.
 *
 * PATH lookups read the PATH entries directly instead of asking `where`
 * or `command -v`, so the current folder is never searched. runCapture
 * spawns with no shell and a 10s timeout: install/uninstall/status are
 * synchronous-feeling commands and shouldn't hang on a misbehaving
 * client binary.
 */

import { spawn } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { extname, isAbsolute, join } from 'node:path';

export interface PathLookupOptions {
  /** Defaults to process.platform. */
  platform?: string;
  /** Defaults to process.env. */
  env?: Record<string, string | undefined>;
}

/** Windows extensions a no-shell spawn can run, in the order Windows tries them. */
const WIN_SPAWNABLE_EXTS = ['.com', '.exe'];

function pathDirs(env: Record<string, string | undefined>, platform: string): string[] {
  const raw = env.PATH ?? env.Path ?? '';
  return (
    raw
      .split(platform === 'win32' ? ';' : ':')
      // Windows allows a PATH entry in double quotes, e.g. "C:\Program Files\x".
      .map((d) => (platform === 'win32' ? d.replace(/^"(.*)"$/, '$1') : d))
      // Absolute entries only. An empty or relative entry means "the current folder", and the
      // current folder is never searched: a binary dropped into the folder a command runs from
      // must not stand in for the real one.
      .filter((d) => d !== '' && isAbsolute(d))
  );
}

async function isRunnableFile(file: string, platform: string): Promise<boolean> {
  try {
    if (!(await stat(file)).isFile()) return false;
    if (platform !== 'win32') await access(file, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function findInPath(
  cmd: string,
  exts: readonly string[],
  opts: PathLookupOptions
): Promise<string | null> {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  // A name with a separator is a path, not a PATH lookup; callers only pass bare names.
  if (cmd === '' || cmd.includes('/') || cmd.includes('\\')) return null;
  const names = platform === 'win32' && extname(cmd) === '' ? exts.map((e) => cmd + e) : [cmd];
  for (const dir of pathDirs(env, platform)) {
    for (const name of names) {
      const file = join(dir, name);
      if (await isRunnableFile(file, platform)) return file;
    }
  }
  return null;
}

/**
 * The absolute path of the binary a no-shell spawn of `cmd` should run, taken from the
 * PATH entries only, or null when there is none. On Windows only .com and .exe count,
 * since those are what spawn can run without a shell. Spawn the returned path, never the
 * bare name: Windows looks in the current folder before PATH for a bare name.
 */
export async function resolveExecutable(
  cmd: string,
  opts: PathLookupOptions = {}
): Promise<string | null> {
  return findInPath(cmd, WIN_SPAWNABLE_EXTS, opts);
}

/**
 * Returns true if `cmd` is on the PATH (on Windows with any PATHEXT extension, so a .cmd
 * launcher counts). For detecting an installed client, never for choosing what to run.
 * The current folder is not searched.
 */
export async function isOnPath(cmd: string, opts: PathLookupOptions = {}): Promise<boolean> {
  const env = opts.env ?? process.env;
  const exts = (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .filter((e) => e.startsWith('.'))
    .map((e) => e.toLowerCase());
  return (await findInPath(cmd, exts, opts)) !== null;
}

export interface RunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  /** True when the spawn itself failed (ENOENT, EACCES, etc.). */
  spawnFailed: boolean;
  /** True when the helper killed the child after the 10s timeout. */
  timedOut: boolean;
}

/**
 * Spawn a command, capture stdout/stderr, return the exit code. No shell
 * interpolation — args are passed as an array. 10s default timeout; on timeout
 * the child is killed and we return exitCode = -1 with whatever output
 * we captured so far.
 *
 * The result also carries `spawnFailed` / `timedOut` discriminators so
 * callers can distinguish "binary missing" from "binary hung" — both
 * were previously reported as `exitCode = -1` and the install adapter
 * surfaced the same generic failure for both.
 */
export async function runCapture(
  cmd: string,
  args: string[],
  timeoutMs = 10000
): Promise<RunResult> {
  return new Promise<RunResult>((resolve) => {
    const child = spawn(cmd, args, { windowsHide: true });
    let stdout = '';
    let stderr = '';
    let spawnFailed = false;
    let timedOut = false;
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGKILL');
      } catch {
        // already gone
      }
    }, timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      spawnFailed = true;
      resolve({
        exitCode: -1,
        stdout,
        stderr: stderr + String(err),
        spawnFailed,
        timedOut,
      });
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({
        exitCode: code ?? -1,
        stdout,
        stderr,
        spawnFailed,
        timedOut,
      });
    });
  });
}
