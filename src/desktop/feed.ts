/**
 * Where the Desktop installer feed lives, and which of its builds suits this machine. Kept apart from the
 * installer so the install command can ask "is there a build to offer?" without loading anything that
 * downloads or runs code.
 */

import { readFileSync } from 'node:fs';
import { release } from 'node:os';
import { isSecureEndpoint } from '../utils/secure-endpoint.js';

/** The feed's location; override with EDITMAMEI_DESKTOP_FEED. */
export const DESKTOP_FEED_URL = 'https://downloads.editmamei.com/desktop/latest.json';

export function resolveDesktopFeedUrl(
  env: Record<string, string | undefined> = process.env
): string {
  const override = env.EDITMAMEI_DESKTOP_FEED?.trim();
  return override ? override : DESKTOP_FEED_URL;
}

/** The oldest macOS Desktop runs on: the Node it bundles is built for 13.5. */
export const DESKTOP_MIN_MACOS = '13.5';

/**
 * True when `release` (os.release() on a Mac: the Darwin kernel version) is older than macOS 13.5, which is Darwin
 * 22.6. Any other platform passes `undefined`, which is never too old.
 */
export function macosTooOldForDesktop(release: string | undefined): boolean {
  if (release === undefined) return false;
  const [major, minor] = release.split('.').map((p) => Number.parseInt(p, 10));
  if (!Number.isFinite(major)) return false;
  return major < 22 || (major === 22 && (Number.isFinite(minor) ? minor : 0) < 6);
}

/** This machine's Darwin version on a Mac, or `undefined` anywhere else. */
export function macosRelease(
  platform: typeof process.platform = process.platform
): string | undefined {
  return platform === 'darwin' ? release() : undefined;
}

/** False when the feed address is one the installer would refuse, so the app is not offered before it can be installed. */
export function desktopFeedConfigured(
  env: Record<string, string | undefined> = process.env
): boolean {
  return isSecureEndpoint(resolveDesktopFeedUrl(env));
}

/**
 * Whether the app could open a window here. False on Linux with neither DISPLAY nor WAYLAND_DISPLAY (an SSH session,
 * a server), where installing a desktop app would leave the AI apps with nothing to run.
 */
export function desktopHasScreen(
  env: Record<string, string | undefined> = process.env,
  platform: typeof process.platform = process.platform
): boolean {
  return platform !== 'linux' || Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
}

/** The `ID` and `ID_LIKE` words of an os-release file, lower-case. */
function osReleaseIds(text: string): string[] {
  const ids: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^(ID|ID_LIKE)=(.*)$/.exec(line.trim());
    if (!m) continue;
    const value = m[2]!.trim().replace(/^["']|["']$/g, '');
    ids.push(...value.toLowerCase().split(/\s+/).filter(Boolean));
  }
  return ids;
}

function readOsRelease(): string {
  for (const p of ['/etc/os-release', '/usr/lib/os-release']) {
    try {
      return readFileSync(p, 'utf8');
    } catch {
      // Try the next location.
    }
  }
  return '';
}

/**
 * The feed's platform key for this machine, or null when no Desktop build exists for it. On Linux the key names the
 * package type: .deb for Debian and Ubuntu and what they are based on, .rpm for Fedora and RHEL and what they are
 * based on. `osRelease` is the text of /etc/os-release (tests pass it; otherwise it is read).
 */
export function desktopPlatformKey(
  platform: typeof process.platform = process.platform,
  arch: string = process.arch,
  osRelease?: string
): string | null {
  if (platform === 'win32') return arch === 'x64' ? 'windows-x86_64' : null;
  const cpu = arch === 'x64' ? 'x86_64' : arch === 'arm64' ? 'aarch64' : null;
  if (cpu === null) return null;
  if (platform === 'darwin') return `darwin-${cpu}`;
  if (platform === 'linux') {
    const ids = osReleaseIds(osRelease ?? readOsRelease());
    if (ids.some((i) => i === 'debian' || i === 'ubuntu')) return `linux-${cpu}-deb`;
    if (ids.some((i) => i === 'fedora' || i === 'rhel' || i === 'centos'))
      return `linux-${cpu}-rpm`;
  }
  return null;
}
