/**
 * Download, verify and run the Editmamei Desktop installer.
 *
 * Only `editmamei install` reaches this module, and only through a dynamic import after the user
 * chose Desktop (see src/cli/install.ts). The server path must never import it statically;
 * tests/desktop/design-rule.test.ts enforces that.
 *
 * The feed is the Tauri updater's `latest.json` shape. The download is verified against a
 * minisign public key pinned below before anything is run or unpacked. The signature's trusted comment
 * names the file that was signed, so the feed can't pass off an older signed build as the
 * version it announces, and a version older than the one installed is refused.
 *
 * Per platform: Windows runs the signed setup program silently; macOS unpacks the signed app archive and
 * moves the app into Applications; Linux hands the signed .deb or .rpm to the system's package manager.
 */

import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, win32 } from 'node:path';
import {
  DESKTOP_FEED_URL,
  DESKTOP_MIN_MACOS,
  desktopPlatformKey,
  macosRelease,
  macosTooOldForDesktop,
  resolveDesktopFeedUrl,
} from './feed.js';
import { isSecureEndpoint } from '../utils/secure-endpoint.js';
import {
  parsePublicKey,
  verifiedTrustedComment,
  verifyMinisign,
  type MinisignPublicKey,
} from './minisign.js';
import {
  DESKTOP_PRODUCT_NAME,
  MAC_APP_EXE_PATH,
  MAC_APP_NAME,
  desktopAppPath,
  desktopLauncherPath,
  macApplicationsDirs,
} from './state.js';

export { DESKTOP_FEED_URL, desktopPlatformKey, resolveDesktopFeedUrl };

/** Where the builds and the other install options are listed. */
export const DESKTOP_DOWNLOADS_PAGE = 'https://downloads.editmamei.com/desktop';

/** The package name of both Linux builds, as dpkg and rpm record it. */
export const LINUX_PACKAGE_NAME = 'editmamei-desktop';

/** Same key as `plugins.updater.pubkey` in desktop/src-tauri/tauri.conf.json. */
export const DESKTOP_UPDATER_PUBKEY =
  'dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IDEzNzg5NTQ1OTRBNDZFQzkKUldUSmJxU1VSWlY0RXpjdXJaZEZwODNBUjZJeExJK25GMytVZURVcFk2dTJYRnBLZUxqYlNGakEK';

const FEED_TIMEOUT_MS = 15_000;
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
const MAX_INSTALLER_BYTES = 400 * 1024 * 1024;
const MAX_FEED_BYTES = 1024 * 1024;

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

function runCapture(file: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: 10_000, windowsHide: true }, (err, stdout) =>
      resolve(err ? null : String(stdout))
    );
  });
}

/** The installed Desktop's version for this platform's build, or null when none can be read. */
export async function installedDesktopVersion(
  env: Record<string, string | undefined> = process.env,
  platformKey: string | null = desktopPlatformKey()
): Promise<string | null> {
  if (platformKey === null) return null;
  if (platformKey.startsWith('windows-')) {
    const root =
      env.SystemRoot && /^[A-Za-z]:\\/.test(env.SystemRoot) ? env.SystemRoot : 'C:\\Windows';
    const reg = win32.join(root, 'System32', 'reg.exe');
    const key = `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${DESKTOP_PRODUCT_NAME}`;
    const text = await runCapture(reg, ['query', key, '/v', 'DisplayVersion']);
    const m = text === null ? null : /DisplayVersion\s+REG_SZ\s+(\d+\.\d+\.\d+)/.exec(text);
    return m ? m[1]! : null;
  }
  if (platformKey.startsWith('darwin-')) {
    for (const dir of macApplicationsDirs(env)) {
      try {
        const plist = readFileSync(join(dir, MAC_APP_NAME, 'Contents', 'Info.plist'), 'utf8');
        const m = /<key>CFBundleShortVersionString<\/key>\s*<string>(\d+\.\d+\.\d+)<\/string>/.exec(
          plist
        );
        if (m) return m[1]!;
      } catch {
        // Not installed here, or a plist this reader cannot parse.
      }
    }
    return null;
  }
  // Both packages are named editmamei-desktop (the .rpm's file name is capitalised, its package name is not).
  const text = platformKey.endsWith('-deb')
    ? await runCapture('/usr/bin/dpkg-query', ['-W', '-f', '${Version}', LINUX_PACKAGE_NAME])
    : await runCapture('/usr/bin/rpm', ['-q', '--qf', '%{VERSION}', LINUX_PACKAGE_NAME]);
  const m = text === null ? null : /^(\d+\.\d+\.\d+)/.exec(text.trim());
  return m ? m[1]! : null;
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

/** Runs `argv` (an absolute program and its arguments, never a shell string) with this terminal. */
function runInTerminal(argv: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(argv[0]!, argv.slice(1), { stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', (code, signal) =>
      code === 0
        ? resolve()
        : reject(
            new Error(
              signal ? `${argv[0]} was stopped (${signal})` : `${argv[0]} exited with code ${code}`
            )
          )
    );
  });
}

function extractWithTar(archive: string, destDir: string): Promise<void> {
  return new Promise((resolve, reject) => {
    // bsdtar refuses `..`, absolute paths and writes through symlinks by default; -o keeps the files owned by this user.
    execFile('/usr/bin/tar', ['-xozf', archive, '-C', destDir], { timeout: 120_000 }, (err) =>
      err ? reject(new Error(`could not unpack the app: ${err.message}`)) : resolve()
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
  /** This Mac's Darwin version (os.release()), or undefined off a Mac. Test seam; defaults to this machine. */
  macosRelease?: string;
  /** Runs the downloaded installer silently (Windows; tests stub it). */
  runInstaller?: (path: string) => Promise<void>;
  /** Unpacks the app archive into a folder (macOS; tests stub it). */
  extractArchive?: (archive: string, destDir: string) => Promise<void>;
  /** The folders a macOS app may be installed into, in order of preference (tests). */
  applicationsDirs?: string[];
  /** Renames a path (macOS app swap; tests inject failures). */
  renamePath?: (from: string, to: string) => void;
  /** Runs the package manager's command with the terminal attached (Linux; tests stub it). */
  runCommand?: (argv: string[]) => Promise<void>;
  /** Whether a file exists, for finding sudo and the package manager (Linux; tests stub it). */
  pathExists?: (path: string) => boolean;
  /** Whether the process already runs as root, so no sudo is needed (Linux; tests stub it). */
  isRoot?: boolean;
  /** Whether a terminal is attached. Defaults to the real stdin/stdout state. */
  interactive?: boolean;
  /** Starts the installed app with `--setup` (tests stub it). */
  launchApp?: (appPath: string, args: string[]) => void;
  /** The installed version, or null when none (tests stub it). */
  installedVersion?: () => Promise<string | null>;
}

export interface InstallDesktopResult {
  version: string;
  launcherPath: string | null;
}

/** Which kind of download a platform key names, with the file ending its URL must have. */
function downloadKind(platformKey: string): {
  kind: 'windows' | 'mac' | 'deb' | 'rpm';
  ext: string;
} {
  if (platformKey.startsWith('windows-')) return { kind: 'windows', ext: '.exe' };
  if (platformKey.startsWith('darwin-')) return { kind: 'mac', ext: '.app.tar.gz' };
  return platformKey.endsWith('-rpm') ? { kind: 'rpm', ext: '.rpm' } : { kind: 'deb', ext: '.deb' };
}

/** The file name at the end of a URL (decoded), or ''. */
function urlFileName(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '');
  } catch {
    return '';
  }
}

/**
 * Writes `data` to a new private folder as `name`, and re-reads it to check the signature again, so the check covers the
 * bytes that will actually be used. Returns the folder (the caller removes it) and the file.
 */
function writeVerified(
  data: Buffer,
  name: string,
  signature: string,
  publicKey: MinisignPublicKey
): { dir: string; file: string } {
  const dir = mkdtempSync(join(tmpdir(), 'editmamei-desktop-'));
  try {
    const file = join(dir, name);
    writeFileSync(file, data);
    if (!verifyMinisign(readFileSync(file), signature, publicKey)) {
      throw new Error('the installer signature does not match; nothing was installed');
    }
    return { dir, file };
  } catch (err) {
    rmSync(dir, { recursive: true, force: true });
    throw err;
  }
}

function writable(dir: string): boolean {
  try {
    accessSync(dir, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * The folder to put the app in: one that already holds a copy and can be written, else the first writable one
 * (`~/Applications` is created when /Applications is not writable).
 */
function chooseApplicationsDir(dirs: string[]): string {
  const holds = (d: string) => existsSync(join(d, MAC_APP_NAME));
  for (const d of [...dirs.filter(holds), ...dirs.filter((d) => !holds(d))]) {
    if (existsSync(d)) {
      if (writable(d)) return d;
      continue;
    }
    try {
      mkdirSync(d, { recursive: true });
      return d;
    } catch {
      // Try the next folder.
    }
  }
  throw new Error(`no folder to install the app into: ${dirs.join(' and ')} cannot be written`);
}

/** Unpacks the app archive and swaps the app in, keeping the old copy until the new one is in place. Returns the app. */
async function installMacApp(
  archive: string,
  dirs: string[],
  extract: (archive: string, destDir: string) => Promise<void>,
  rename: (from: string, to: string) => void = renameSync
): Promise<string> {
  const targetDir = chooseApplicationsDir(dirs);
  // Unpacked beside the destination so the final move stays on one volume.
  const work = mkdtempSync(join(targetDir, '.editmamei-desktop-'));
  // Set when the old app could not be put back: it is then only inside `work`, which must not be deleted.
  let keepWork = false;
  try {
    await extract(archive, work);
    const entries = readdirSync(work);
    const fresh = join(work, MAC_APP_NAME);
    if (entries.length !== 1 || entries[0] !== MAC_APP_NAME) {
      throw new Error(`the app archive does not hold exactly ${MAC_APP_NAME}`);
    }
    if (!lstatSync(fresh).isDirectory() || !existsSync(join(fresh, MAC_APP_EXE_PATH))) {
      throw new Error(`the app archive's ${MAC_APP_NAME} is not a complete app`);
    }
    const target = join(targetDir, MAC_APP_NAME);
    const aside = join(work, 'previous.app');
    const hadOld = existsSync(target);
    if (hadOld) rename(target, aside);
    try {
      rename(fresh, target);
    } catch (err) {
      if (hadOld) {
        try {
          rename(aside, target);
        } catch {
          keepWork = true;
          throw new Error(
            `could not put the new app in place (${err instanceof Error ? err.message : String(err)}), ` +
              `nor put the old one back; your previous copy is at ${aside}`
          );
        }
      }
      throw err;
    }
    // The old copy goes with `work` once the new one is in.
    return target;
  } finally {
    if (!keepWork) rmSync(work, { recursive: true, force: true });
  }
}

/**
 * Run as root with `src name sha256 size manager-argv...`: copies at most `size` bytes of the package into a new folder
 * only root can write, checks the copy's SHA-256 against the verified bytes, then runs the manager on the copy. A
 * program running as this user can swap a file in the user's own temp folder between the signature check and the
 * install; it cannot touch this copy. The copy stays private until its hash matches (a swapped-in link to a root-only
 * file is never readable by others), and only then opens up, because apt reads local packages as its own unprivileged
 * user.
 */
export const ROOT_COPY_SCRIPT = [
  'set -eu',
  'src=$1; name=$2; sum=$3; size=$4; shift 4',
  'mask=$(umask); umask 077',
  'd=$(mktemp -d /tmp/editmamei-package.XXXXXX)',
  `trap 'rm -rf "$d"' EXIT`,
  `trap 'exit 130' HUP INT TERM`,
  'head -c "$size" -- "$src" > "$d/$name"',
  'if command -v sha256sum >/dev/null 2>&1; then got=$(sha256sum "$d/$name"); else got=$(shasum -a 256 "$d/$name"); fi',
  'if [ "${got%% *}" != "$sum" ]; then',
  '  echo "The package changed after it was checked, so it was not installed." >&2',
  '  exit 1',
  'fi',
  'chmod 0644 "$d/$name"',
  'chmod 0755 "$d"',
  'umask "$mask"',
  '"$@" "$d/$name"',
].join('\n');

/**
 * The command that installs `file` (whose verified bytes, `size` long, hash to `sha256`) as root, through a root-owned
 * copy, and the shorter line shown to the user. Throws when a tool is missing.
 */
function linuxInstallCommand(
  kind: 'deb' | 'rpm',
  file: string,
  sha256: string,
  size: number,
  opts: { isRoot: boolean; interactive: boolean; pathExists: (p: string) => boolean }
): { argv: string[]; shown: string } {
  const find = (candidates: string[], what: string) => {
    const found = candidates.find((c) => opts.pathExists(c));
    if (!found)
      throw new Error(
        `${what} was not found; install Editmamei Desktop by hand (${DESKTOP_DOWNLOADS_PAGE})`
      );
    return found;
  };
  const manager =
    kind === 'deb'
      ? find(['/usr/bin/apt', '/usr/bin/apt-get'], 'apt')
      : find(['/usr/bin/dnf', '/usr/bin/yum'], 'dnf');
  // Without a person at the keyboard (root in a script) there is nobody to answer the manager's question.
  const args = ['install', ...(opts.interactive ? [] : ['-y'])];
  const prefix = opts.isRoot ? [] : [find(['/usr/bin/sudo', '/bin/sudo'], 'sudo')];
  const name = basename(file);
  return {
    argv: [
      ...prefix,
      '/bin/sh',
      '-c',
      ROOT_COPY_SCRIPT,
      'sh',
      file,
      name,
      sha256,
      String(size),
      manager,
      ...args,
    ],
    shown: [...prefix, manager, ...args, name].join(' '),
  };
}

/** Download, verify, install, then open the app on its setup screen. Throws on any failure. */
export async function installDesktop(
  opts: InstallDesktopOptions = {}
): Promise<InstallDesktopResult> {
  const env = opts.env ?? process.env;
  const out = opts.out ?? ((s) => process.stdout.write(s));
  const fetchImpl = opts.fetchImpl ?? fetch;
  const publicKey = opts.publicKey ?? parsePublicKey(DESKTOP_UPDATER_PUBKEY);
  const platformKey = opts.platformKey === undefined ? desktopPlatformKey() : opts.platformKey;
  if (platformKey === null) {
    throw new Error(
      `Editmamei Desktop is not available for this platform yet (other options: ${DESKTOP_DOWNLOADS_PAGE})`
    );
  }
  const { kind, ext } = downloadKind(platformKey);
  if (
    kind === 'mac' &&
    macosTooOldForDesktop('macosRelease' in opts ? opts.macosRelease : macosRelease())
  ) {
    throw new Error(
      `Editmamei Desktop needs macOS ${DESKTOP_MIN_MACOS} or later. Run without --desktop to set up the engine on its own.`
    );
  }
  const interactive = opts.interactive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);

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
  const fileName = urlFileName(entry.url);
  if (!fileName.endsWith(ext)) {
    throw new Error(`the Desktop feed's build for ${platformKey} is not a ${ext} file`);
  }
  // The version is bound to the signed file name only after the download is verified (below).
  const installed = await (
    opts.installedVersion ?? (() => installedDesktopVersion(env, platformKey))
  )();
  if (installed !== null && compareVersions(entry.version, installed) < 0) {
    throw new Error(
      `the Desktop feed offers v${entry.version}, older than the installed v${installed}; nothing was installed`
    );
  }

  const isRoot = opts.isRoot ?? (typeof process.getuid === 'function' && process.getuid() === 0);
  if (kind === 'mac' && isRoot) {
    // Under sudo the app would land owned by root and set up root's AI apps, not the user's.
    throw new Error(
      'Install Editmamei Desktop as yourself, not with sudo: run `npx -y editmamei install --desktop` without sudo'
    );
  }
  if ((kind === 'deb' || kind === 'rpm') && !interactive && !isRoot) {
    // sudo needs a password typed at a terminal. Nothing from the (unsigned) feed goes into this message.
    throw new Error(
      `Installing Editmamei Desktop needs sudo, and this is not a terminal. Run \`npx -y editmamei install --desktop\` ` +
        `in a terminal, or get the package for your system from ${DESKTOP_DOWNLOADS_PAGE}`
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

  const platform = kind === 'windows' ? 'win32' : kind === 'mac' ? 'darwin' : 'linux';
  let appPath = desktopAppPath(env, platform);
  const launcherPath = desktopLauncherPath(env, platform);
  const staged = writeVerified(
    data,
    kind === 'windows' ? 'editmamei-desktop-setup.exe' : `editmamei-desktop${ext}`,
    entry.signature,
    publicKey
  );
  try {
    if (kind === 'windows') {
      out(`Installing...\n`);
      await (opts.runInstaller ?? runSilently)(staged.file);
    } else if (kind === 'mac') {
      out(`Installing...\n`);
      const app = await installMacApp(
        staged.file,
        opts.applicationsDirs ?? macApplicationsDirs(env),
        opts.extractArchive ?? extractWithTar,
        opts.renamePath
      );
      appPath = join(app, MAC_APP_EXE_PATH);
    } else {
      const sha256 = createHash('sha256').update(data).digest('hex');
      const { argv, shown } = linuxInstallCommand(kind, staged.file, sha256, data.length, {
        isRoot,
        interactive,
        pathExists: opts.pathExists ?? existsSync,
      });
      out(
        `Installing with your package manager. A short script run as root copies the package where only root ` +
          `can change it, checks it again, then runs:\n  ${shown}\n`
      );
      await (opts.runCommand ?? runInTerminal)(argv);
    }
  } finally {
    rmSync(staged.dir, { recursive: true, force: true });
  }

  const noScreen = !env.DISPLAY && !env.WAYLAND_DISPLAY;
  if ((kind === 'deb' || kind === 'rpm') && (noScreen || isRoot)) {
    // Never start the app as root: its setup would write root's files and root's AI apps.
    out(`Installed. Open Editmamei Desktop from your app menu, as yourself, to finish setup.\n`);
    return { version: entry.version, launcherPath };
  } else if (opts.launchApp) {
    opts.launchApp(appPath ?? '', ['--setup']);
  } else if (appPath !== null && existsSync(appPath)) {
    startApp(appPath, ['--setup']);
  } else {
    out(`Installed, but the app was not found where expected.
`);
    return { version: entry.version, launcherPath };
  }
  out(`Editmamei Desktop v${entry.version} is installed. Opening its setup screen.\n`);
  return { version: entry.version, launcherPath };
}
