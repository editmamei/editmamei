/**
 * Download, verify and run the Editmamei Desktop installer.
 *
 * Only `editmamei install` reaches this module, and only through a dynamic import after the user
 * chose Desktop (see src/cli/install.ts). The server path must never import it statically;
 * tests/desktop/design-rule.test.ts enforces that.
 *
 * The feed is the Tauri updater's `latest.json` shape. The installer is verified against a
 * minisign public key pinned below before anything is executed. The signature's trusted comment
 * names the file that was signed, so the feed can't pass off an older signed build as the
 * version it announces, and a version older than the one installed is refused.
 */

import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { DESKTOP_FEED_URL, resolveDesktopFeedUrl } from './feed.js';
import { isSecureEndpoint } from '../utils/secure-endpoint.js';
import {
  parsePublicKey,
  verifiedTrustedComment,
  verifyMinisign,
  type MinisignPublicKey,
} from './minisign.js';
import { DESKTOP_PRODUCT_NAME, desktopAppPath, desktopLauncherPath } from './state.js';

export { DESKTOP_FEED_URL, resolveDesktopFeedUrl };

/** Same key as `plugins.updater.pubkey` in desktop/src-tauri/tauri.conf.json. */
export const DESKTOP_UPDATER_PUBKEY =
  'dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDEzNzg5NTQ1OTRBNDZFQzkKUldUSmJxU1VSWlY0RXpjdXJaZEZwODNBUjZJeExJK25GMytVZURVcFk2dTJYRnBLZUxqYlNGakEK';

const FEED_TIMEOUT_MS = 15_000;
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
const MAX_INSTALLER_BYTES = 400 * 1024 * 1024;
const MAX_FEED_BYTES = 1024 * 1024;

/** The feed's platform key for this machine, or null when no Desktop build exists for it. */
export function desktopPlatformKey(
  platform: typeof process.platform = process.platform,
  arch: string = process.arch
): string | null {
  if (platform === 'win32' && arch === 'x64') return 'windows-x86_64';
  return null;
}

export interface DesktopFeedEntry {
  version: string;
  url: string;
  signature: string;
}

/** Pick this platform's entry out of a parsed feed; throws a readable error when unusable. */
export function pickFeedEntry(feed: unknown, platformKey: string): DesktopFeedEntry {
  if (typeof feed !== 'object' || feed === null) throw new Error('the Desktop feed is not JSON');
  const f = feed as { version?: unknown; platforms?: Record<string, unknown> };
  if (typeof f.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(f.version)) {
    throw new Error('the Desktop feed has no valid version');
  }
  const platforms = f.platforms ?? {};
  const raw = (platforms[`${platformKey}-nsis`] ?? platforms[platformKey]) as
    { url?: unknown; signature?: unknown } | undefined;
  if (!raw || typeof raw.url !== 'string' || typeof raw.signature !== 'string') {
    throw new Error(`the Desktop feed has no build for ${platformKey}`);
  }
  if (!isSecureEndpoint(raw.url)) throw new Error('the Desktop installer URL is not https');
  return { version: f.version, url: raw.url, signature: raw.signature };
}

/**
 * The file name a trusted comment names (`file:<name>` among its tab-separated fields), or null. Give it only a comment
 * that `verifiedTrustedComment` returned: any other text in a signature file is not signed.
 */
export function signedFileName(trustedComment: string): string | null {
  const fields = trustedComment.split('\t').filter((f) => f.startsWith('file:'));
  if (fields.length !== 1) return null;
  return fields[0]!.slice('file:'.length) || null;
}

/**
 * Throws unless the signed file is the one the feed points at and is the version the feed announces: the URL's file
 * name, with the version as one of its `_`/`-` separated parts (Editmamei-Desktop_1.2.3_x64-setup.exe). `trustedComment`
 * is the verified comment of the installer's signature.
 */
export function checkSignedName(entry: DesktopFeedEntry, trustedComment: string): void {
  const signed = signedFileName(trustedComment);
  let fromUrl = '';
  try {
    fromUrl = decodeURIComponent(new URL(entry.url).pathname.split('/').pop() ?? '');
  } catch {
    // An unreadable URL leaves no name to match.
  }
  const parts = (signed ?? '').split(/[_-]/);
  if (!signed || signed !== fromUrl || !parts.includes(entry.version)) {
    throw new Error(
      `the installer's signature is for ${signed ?? 'an unnamed file'}, not v${entry.version}; nothing was installed`
    );
  }
}

/** -1, 0 or 1 as version `a` is older than, the same as, or newer than `b` (both X.Y.Z). */
export function compareVersions(a: string, b: string): number {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0) ? -1 : 1;
  }
  return 0;
}

/** The installed Desktop's version, from the uninstall entry its installer writes; null when none can be read. */
export function installedDesktopVersion(
  env: Record<string, string | undefined> = process.env
): Promise<string | null> {
  if (process.platform !== 'win32') return Promise.resolve(null);
  const root =
    env.SystemRoot && /^[A-Za-z]:\\/.test(env.SystemRoot) ? env.SystemRoot : 'C:\\Windows';
  const reg = win32.join(root, 'System32', 'reg.exe');
  const key = `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${DESKTOP_PRODUCT_NAME}`;
  return new Promise((resolve) => {
    execFile(
      reg,
      ['query', key, '/v', 'DisplayVersion'],
      { windowsHide: true, timeout: 10_000 },
      (err, stdout) => {
        const m = err ? null : /DisplayVersion\s+REG_SZ\s+(\d+\.\d+\.\d+)/.exec(String(stdout));
        resolve(m ? m[1] : null);
      }
    );
  });
}

async function fetchBytes(
  fetchImpl: typeof fetch,
  url: string,
  timeoutMs: number,
  maxBytes: number
): Promise<Buffer> {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`download failed (HTTP ${res.status})`);
  // fetch follows redirects; one that ended on a non-https address is a downgrade.
  if (res.url && !isSecureEndpoint(res.url)) {
    throw new Error('download was redirected to a non-https address');
  }
  const declared = Number(res.headers.get('content-length') ?? 0);
  if (declared > maxBytes) throw new Error('download is larger than allowed');
  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) throw new Error('download is larger than allowed');
    return buf;
  }
  // Count while reading, so a body that outruns its declared length stops at the cap.
  const chunks: Buffer[] = [];
  let total = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Error('download is larger than allowed');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, total);
}

function runSilently(path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(path, ['/S'], { stdio: 'ignore', windowsHide: true });
    child.on('error', reject);
    child.on('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`the installer exited with code ${code}`))
    );
  });
}

function startApp(path: string, args: string[]): void {
  const child = spawn(path, args, { detached: true, stdio: 'ignore' });
  child.on('error', () => undefined);
  child.unref();
}

export interface InstallDesktopOptions {
  env?: Record<string, string | undefined>;
  out?: (s: string) => void;
  fetchImpl?: typeof fetch;
  /** Pinned public key (tests substitute their own). */
  publicKey?: MinisignPublicKey;
  platformKey?: string | null;
  /** Runs the downloaded installer silently (tests stub it). */
  runInstaller?: (path: string) => Promise<void>;
  /** Starts the installed app with `--setup` (tests stub it). */
  launchApp?: (appPath: string, args: string[]) => void;
  /** The installed version, or null when none (tests stub it). */
  installedVersion?: () => Promise<string | null>;
}

export interface InstallDesktopResult {
  version: string;
  launcherPath: string | null;
}

/** Download, verify, install silently, then open the app on its setup screen. Throws on any failure. */
export async function installDesktop(
  opts: InstallDesktopOptions = {}
): Promise<InstallDesktopResult> {
  const env = opts.env ?? process.env;
  const out = opts.out ?? ((s) => process.stdout.write(s));
  const fetchImpl = opts.fetchImpl ?? fetch;
  const publicKey = opts.publicKey ?? parsePublicKey(DESKTOP_UPDATER_PUBKEY);
  const platformKey = opts.platformKey === undefined ? desktopPlatformKey() : opts.platformKey;
  if (platformKey === null) {
    throw new Error('Editmamei Desktop is not available for this platform yet');
  }

  const feedUrl = resolveDesktopFeedUrl(env);
  if (!isSecureEndpoint(feedUrl)) throw new Error('the Desktop feed URL must be https');

  out(`Looking up Editmamei Desktop...\n`);
  const feedBytes = await fetchBytes(fetchImpl, feedUrl, FEED_TIMEOUT_MS, MAX_FEED_BYTES);
  let feed: unknown;
  try {
    feed = JSON.parse(feedBytes.toString('utf8'));
  } catch {
    throw new Error('the Desktop feed is not valid JSON');
  }
  const entry = pickFeedEntry(feed, platformKey);
  // The version is bound to the signed file name only after the download is verified (below).
  const installed = await (opts.installedVersion ?? (() => installedDesktopVersion(env)))();
  if (installed !== null && compareVersions(entry.version, installed) < 0) {
    throw new Error(
      `the Desktop feed offers v${entry.version}, older than the installed v${installed}; nothing was installed`
    );
  }

  out(`Downloading Editmamei Desktop v${entry.version}...\n`);
  const data = await fetchBytes(fetchImpl, entry.url, DOWNLOAD_TIMEOUT_MS, MAX_INSTALLER_BYTES);

  const comment = verifiedTrustedComment(data, entry.signature, publicKey);
  if (comment === null) {
    throw new Error('the installer signature does not match; nothing was installed');
  }
  checkSignedName(entry, comment);
  out(`Signature verified.\n`);

  const dir = mkdtempSync(join(tmpdir(), 'editmamei-desktop-'));
  try {
    const file = join(dir, 'editmamei-desktop-setup.exe');
    writeFileSync(file, data);
    // Re-read what the installer will actually execute, so the check covers the bytes on disk.
    if (!verifyMinisign(readFileSync(file), entry.signature, publicKey)) {
      throw new Error('the installer signature does not match; nothing was installed');
    }
    out(`Installing...\n`);
    await (opts.runInstaller ?? runSilently)(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const launcherPath = desktopLauncherPath(env);
  const appPath = desktopAppPath(env);
  if (opts.launchApp) {
    opts.launchApp(appPath ?? '', ['--setup']);
  } else if (appPath !== null && existsSync(appPath)) {
    startApp(appPath, ['--setup']);
  } else {
    out(`Installed, but the app was not found where expected.\n`);
    return { version: entry.version, launcherPath };
  }
  out(`Editmamei Desktop v${entry.version} is installed. Opening its setup screen.\n`);
  return { version: entry.version, launcherPath };
}
