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

/** The per-user install folder of the Windows build, or null on a platform without one. */
export function desktopInstallDir(
  env: Record<string, string | undefined> = process.env,
  platform: typeof process.platform = process.platform
): string | null {
  if (platform !== 'win32') return null;
  const base = env.LOCALAPPDATA?.trim() || join(homedir(), 'AppData', 'Local');
  return join(base, DESKTOP_PRODUCT_NAME);
}

/** Absolute path of the launcher an AI app's MCP entry should run, or null when unsupported. */
export function desktopLauncherPath(
  env?: Record<string, string | undefined>,
  platform?: typeof process.platform
): string | null {
  const dir = desktopInstallDir(env, platform);
  return dir === null ? null : join(dir, LAUNCHER_NAME);
}

export function desktopAppPath(
  env?: Record<string, string | undefined>,
  platform?: typeof process.platform
): string | null {
  const dir = desktopInstallDir(env, platform);
  return dir === null ? null : join(dir, APP_EXE_NAME);
}

export function isDesktopInstalled(
  env?: Record<string, string | undefined>,
  platform?: typeof process.platform
): boolean {
  const p = desktopLauncherPath(env, platform);
  return p !== null && existsSync(p);
}
