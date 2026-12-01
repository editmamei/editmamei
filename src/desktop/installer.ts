/**
 * Download, verify and run the Editmamei Desktop installer.
 *
 * Only `editmamei install` reaches this module, and only through a dynamic import after the user
 * chose Desktop (see src/cli/install.ts). The server path must never import it statically;
 * tests/desktop/design-rule.test.ts enforces that.
 *
 * The feed is the Tauri updater's `latest.json` shape. The installer is verified against a
 * minisign public key pinned below before anything is executed.
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DESKTOP_FEED_URL, resolveDesktopFeedUrl } from './feed.js';
import { isSecureEndpoint } from '../utils/secure-endpoint.js';
import { parsePublicKey, verifyMinisign, type MinisignPublicKey } from './minisign.js';
import { desktopAppPath, desktopLauncherPath } from './state.js';

export { DESKTOP_FEED_URL, resolveDesktopFeedUrl };

/** Same key as `plugins.updater.pubkey` in desktop/src-tauri/tauri.conf.json. */
export const DESKTOP_UPDATER_PUBKEY =
  'dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEE4MzkxNEU3N0ZGNzdCODMKUldTRGUvZC81eFE1cUNEMmpHR3h0QWx1bWJkU3gwRm1vWmYrdUhsZWpkWUlxQjNsQ1ZHQ0R6YzEK';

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

  out(`Downloading Editmamei Desktop v${entry.version}...\n`);
  const data = await fetchBytes(fetchImpl, entry.url, DOWNLOAD_TIMEOUT_MS, MAX_INSTALLER_BYTES);

  if (!verifyMinisign(data, entry.signature, publicKey)) {
    throw new Error('the installer signature does not match; nothing was installed');
  }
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
