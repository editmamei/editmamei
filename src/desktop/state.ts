/**
 * Where Editmamei Desktop lives on this machine. Read-only filesystem checks with no network
 * and no process spawns, so the engine's server path may import it (the installer in
 * `installer.ts` is deliberately kept out of that path; see tests/desktop/design-rule.test.ts).
 */

import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const DESKTOP_PRODUCT_NAME = 'Editmamei Desktop';
export const LAUNCHER_NAME = 'editmamei-engine.exe';
export const APP_EXE_NAME = 'editmamei-desktop.exe';
/** The macOS bundle, and the app's program inside it. */
export const MAC_APP_NAME = `${DESKTOP_PRODUCT_NAME}.app`;
export const MAC_APP_EXE_PATH = join('Contents', 'MacOS', 'editmamei-desktop');
/** Where a .deb or .rpm puts the app's program. */
export const LINUX_APP_PATH = '/usr/bin/editmamei-desktop';
/** The script AI apps run on macOS and Linux (written by the app, under `~/.editmamei/bin`). */
export const SHIM_NAME = 'editmamei-desktop-engine';

function homeDir(env: Record<string, string | undefined>): string {
  return env.HOME?.trim() || homedir();
}

/** The per-user install folder of the Windows build, or null on a platform without one. */
export function desktopInstallDir(
  env: Record<string, string | undefined> = process.env,
  platform: typeof process.platform = process.platform
): string | null {
  if (platform !== 'win32') return null;
  const base = env.LOCALAPPDATA?.trim() || join(homedir(), 'AppData', 'Local');
  return join(base, DESKTOP_PRODUCT_NAME);
}

/** The folders a macOS build may sit in, in the order the installer prefers them. */
export function macApplicationsDirs(
  env: Record<string, string | undefined> = process.env
): string[] {
  return ['/Applications', join(homeDir(env), 'Applications')];
}

/** Absolute path of the launcher an AI app's MCP entry should run, or null when unsupported. */
export function desktopLauncherPath(
  env: Record<string, string | undefined> = process.env,
  platform: typeof process.platform = process.platform
): string | null {
  if (platform === 'darwin' || platform === 'linux') {
    return join(homeDir(env), '.editmamei', 'bin', SHIM_NAME);
  }
  const dir = desktopInstallDir(env, platform);
  return dir === null ? null : join(dir, LAUNCHER_NAME);
}

/** The app's program: the installed one where it exists, else where an install would put it. Null when unsupported. */
export function desktopAppPath(
  env: Record<string, string | undefined> = process.env,
  platform: typeof process.platform = process.platform
): string | null {
  if (platform === 'linux') return LINUX_APP_PATH;
  if (platform === 'darwin') {
    const all = macApplicationsDirs(env).map((d) => join(d, MAC_APP_NAME, MAC_APP_EXE_PATH));
    return all.find((p) => existsSync(p)) ?? all[0]!;
  }
  const dir = desktopInstallDir(env, platform);
  return dir === null ? null : join(dir, APP_EXE_NAME);
}

export function isDesktopInstalled(
  env: Record<string, string | undefined> = process.env,
  platform: typeof process.platform = process.platform
): boolean {
  // Windows keeps its launcher in the install folder; elsewhere the launcher is written by the app's first run.
  const p =
    platform === 'win32' ? desktopLauncherPath(env, platform) : desktopAppPath(env, platform);
  return p !== null && existsSync(p);
}
