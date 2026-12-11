/**
 * What the render helper needs from the system, checked by the engine and, where it can do so
 * without root, installed by it.
 *
 * - Windows: the WebView2 runtime. When it is missing the engine downloads Microsoft's
 *   bootstrapper, runs it only if its Authenticode signature is valid and Microsoft's, and
 *   installs silently (per user when not elevated).
 * - Linux: WebKitGTK 4.1, bubblewrap, a display or Xvfb, and on systems that restrict
 *   unprivileged user namespaces (Ubuntu 24.04+) an AppArmor profile for the helper. These need
 *   root, so the engine prints the exact commands instead.
 * - macOS: nothing; WKWebView is part of the system.
 */
import { createHash } from 'node:crypto';
import {
  accessSync,
  constants,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runChildWithTimeout } from './run-child.js';
import { windowsSystemTool } from './windows-system-tool.js';

/** One thing the render helper is missing, and how to fix it. */
export interface RenderDepsProblem {
  /** What is missing, as a sentence. */
  what: string;
  /** How to fix it: exact commands, one per line, or a step. */
  fix: string;
}

export interface RenderDepsReport {
  problems: RenderDepsProblem[];
  /** True when the engine itself can fix every problem (Windows WebView2). */
  installable: boolean;
}

/** The system access the checks use; tests inject their own. */
export interface RenderDepsSystem {
  platform: string;
  env: Record<string, string | undefined>;
  exists(path: string): boolean;
  /** True when this process may run the file. */
  executable(path: string): boolean;
  /** File contents as text, or undefined when it cannot be read. */
  readText(path: string): string | undefined;
  run(
    command: string,
    args: readonly string[],
    opts: { timeout: number; env?: Record<string, string | undefined> }
  ): Promise<{ stdout: string; exitCode: number | null }>;
  fetch: typeof fetch;
  /** A new private directory for the download; removed after use. */
  makeTempDir(): string;
  writeFile(path: string, data: Uint8Array): void;
  removeDir(path: string): void;
}

export const realSystem: RenderDepsSystem = {
  platform: process.platform,
  env: process.env,
  exists: (path) => {
    try {
      statSync(path);
      return true;
    } catch {
      return false;
    }
  },
  executable: (path) => {
    try {
      accessSync(path, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  },
  readText: (path) => {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return undefined;
    }
  },
  run: async (command, args, opts) => {
    const r = await runChildWithTimeout(command, args, { timeout: opts.timeout, env: opts.env });
    return { stdout: r.stdout, exitCode: r.exitCode };
  },
  fetch: (...args) => fetch(...args),
  makeTempDir: () => mkdtempSync(join(tmpdir(), 'editmamei-webview2-')),
  writeFile: (path, data) => writeFileSync(path, data, { mode: 0o600 }),
  removeDir: (path) => rmSync(path, { recursive: true, force: true }),
};

/* ----------------------------------------------------------------------------
 * Windows: WebView2.
 * ------------------------------------------------------------------------- */

/** The WebView2 runtime's client id in EdgeUpdate's registry keys. */
const WEBVIEW2_CLIENT = '{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
const WEBVIEW2_KEYS = [
  `HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\${WEBVIEW2_CLIENT}`,
  `HKLM\\SOFTWARE\\Microsoft\\EdgeUpdate\\Clients\\${WEBVIEW2_CLIENT}`,
  `HKCU\\Software\\Microsoft\\EdgeUpdate\\Clients\\${WEBVIEW2_CLIENT}`,
];

/** Microsoft's evergreen bootstrapper; it redirects to Microsoft's download servers. */
export const WEBVIEW2_BOOTSTRAPPER_URL = 'https://go.microsoft.com/fwlink/p/?LinkId=2124703';
const WEBVIEW2_PAGE = 'https://developer.microsoft.com/microsoft-edge/webview2/';
/** The bootstrapper is about 2 MB; anything far larger is not it. */
const BOOTSTRAPPER_MAX_BYTES = 16 * 1024 * 1024;

/** The installed WebView2 runtime version, or undefined when there is none. */
export async function webView2Version(sys: RenderDepsSystem): Promise<string | undefined> {
  const reg = windowsSystemTool('reg.exe', sys.env);
  for (const key of WEBVIEW2_KEYS) {
    try {
      const r = await sys.run(reg, ['query', key, '/v', 'pv'], { timeout: 10_000 });
      if (r.exitCode !== 0) continue;
      const version = /\bpv\s+REG_SZ\s+(\S+)/.exec(r.stdout)?.[1];
      if (version && version !== '0.0.0.0') return version;
    } catch {
      // try the next key
    }
  }
  return undefined;
}

/** True for an https URL on microsoft.com or one of its subdomains. */
export function isMicrosoftDownload(url: string): boolean {
  try {
    const u = new URL(url);
    return (
      u.protocol === 'https:' &&
      (u.hostname === 'microsoft.com' || u.hostname.endsWith('.microsoft.com'))
    );
  } catch {
    return false;
  }
}

/**
 * True when PowerShell's `Status|Subject|Issuer` line says the file carries a valid Authenticode
 * signature issued to Microsoft by a Microsoft CA.
 */
export function isMicrosoftSignature(line: string): boolean {
  const [status, subject, issuer] = line.trim().split('|');
  const org = /(^|,\s*)O=Microsoft Corporation(,|$)/;
  return (
    status === 'Valid' &&
    /(^|,\s*)CN=Microsoft Corporation(,|$)/.test(subject ?? '') &&
    org.test(subject ?? '') &&
    org.test(issuer ?? '')
  );
}

/** Reads the response body, refusing one larger than `max` bytes. */
async function readCapped(res: Response, max: number): Promise<Uint8Array> {
  const declared = Number(res.headers.get('content-length') ?? '0');
  if (declared > max) throw new Error('the download is larger than expected');
  if (!res.body) throw new Error('the download was empty');
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      throw new Error('the download is larger than expected');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/**
 * Downloads Microsoft's WebView2 bootstrapper, checks its signature and runs it silently.
 * Resolves once the runtime is installed; throws with a sentence a person can act on otherwise.
 */
export async function installWebView2(sys: RenderDepsSystem = realSystem): Promise<void> {
  const res = await sys.fetch(WEBVIEW2_BOOTSTRAPPER_URL, {
    redirect: 'follow',
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`Microsoft's download server answered ${res.status}`);
  if (!isMicrosoftDownload(res.url)) {
    throw new Error('the download did not come from microsoft.com');
  }
  const bytes = await readCapped(res, BOOTSTRAPPER_MAX_BYTES);

  const dir = sys.makeTempDir();
  try {
    const setup = join(dir, 'MicrosoftEdgeWebview2Setup.exe');
    sys.writeFile(setup, bytes);

    // The path goes in through the environment, never into the command text.
    const ps = windowsSystemTool('WindowsPowerShell\\v1.0\\powershell.exe', sys.env);
    const check = await sys.run(
      ps,
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "$s = Get-AuthenticodeSignature -LiteralPath $env:EDITMAMEI_WEBVIEW2_SETUP; [Console]::Out.Write([string]$s.Status + '|' + $s.SignerCertificate.Subject + '|' + $s.SignerCertificate.Issuer)",
      ],
      { timeout: 60_000, env: { ...sys.env, EDITMAMEI_WEBVIEW2_SETUP: setup } }
    );
    if (!/^[A-Za-z]+\|/.test(check.stdout.trim())) {
      throw new Error(
        "Windows could not check the downloaded installer's signature, so it was not run"
      );
    }
    if (!isMicrosoftSignature(check.stdout)) {
      throw new Error('the downloaded installer is not signed by Microsoft, so it was not run');
    }

    const run = await sys.run(setup, ['/silent', '/install'], { timeout: 600_000 });
    if (run.exitCode !== 0) {
      throw new Error(`Microsoft's installer stopped with code ${run.exitCode}`);
    }
  } finally {
    sys.removeDir(dir);
  }
  if (!(await webView2Version(sys))) {
    throw new Error("Microsoft's installer finished but the runtime is still not installed");
  }
}

/* ----------------------------------------------------------------------------
 * Linux: WebKitGTK, bubblewrap, a display, AppArmor.
 * ------------------------------------------------------------------------- */

const LIB_DIRS = [
  '/usr/lib/x86_64-linux-gnu',
  '/usr/lib/aarch64-linux-gnu',
  '/usr/lib64',
  '/usr/lib',
];
const WEBKIT_LIB = 'libwebkit2gtk-4.1.so.0';
/**
 * The GStreamer plugins MP4 video needs, each satisfied by any one file: a software H.264 encoder
 * (x264enc, openh264enc), h264parse and mp4mux.
 */
const MP4_PLUGINS: Record<'h264' | 'h264parse' | 'mp4mux', string[]> = {
  h264: ['libgstx264.so', 'libgstopenh264.so'],
  h264parse: ['libgstvideoparsersbad.so'],
  mp4mux: ['libgstisomp4.so'],
};

/** Where Desktop's packages put their helper, with a profile at /etc/apparmor.d/editmamei-render. */
export const DESKTOP_LINUX_HELPER = '/usr/lib/Editmamei Desktop/editmamei-render';
/** Where the engine's own commands copy the helper, so the AppArmor profile can name a root-owned path. */
export const SYSTEM_LINUX_HELPER = '/usr/local/lib/editmamei/editmamei-render';
const SYSTEM_PROFILE = '/etc/apparmor.d/editmamei-render-engine';

type Distro = 'debian' | 'fedora' | 'arch' | 'other';

function distro(sys: RenderDepsSystem): Distro {
  const text = sys.readText('/etc/os-release') ?? '';
  const ids = [/^ID=(.*)$/m, /^ID_LIKE=(.*)$/m]
    .map((re) => re.exec(text)?.[1] ?? '')
    .join(' ')
    .replace(/"/g, '')
    .split(/\s+/);
  if (ids.some((id) => ['debian', 'ubuntu'].includes(id))) return 'debian';
  if (ids.some((id) => ['fedora', 'rhel', 'centos'].includes(id))) return 'fedora';
  if (ids.some((id) => ['arch'].includes(id))) return 'arch';
  return 'other';
}

const PACKAGES: Record<Exclude<Distro, 'other'>, Record<string, string>> = {
  debian: {
    webkit: 'libwebkit2gtk-4.1-0',
    bwrap: 'bubblewrap',
    xvfb: 'xvfb',
    h264: 'gstreamer1.0-plugins-ugly',
    h264parse: 'gstreamer1.0-plugins-bad',
    mp4mux: 'gstreamer1.0-plugins-good',
  },
  fedora: {
    webkit: 'webkit2gtk4.1',
    bwrap: 'bubblewrap',
    xvfb: 'xorg-x11-server-Xvfb',
    h264: 'gstreamer1-plugin-openh264',
    h264parse: 'gstreamer1-plugins-bad-free',
    mp4mux: 'gstreamer1-plugins-good',
  },
  arch: {
    webkit: 'webkit2gtk-4.1',
    bwrap: 'bubblewrap',
    xvfb: 'xorg-server-xvfb',
    h264: 'gst-plugins-ugly',
    h264parse: 'gst-plugins-bad',
    mp4mux: 'gst-plugins-good',
  },
};
const INSTALL: Record<Exclude<Distro, 'other'>, string> = {
  debian: 'sudo apt install',
  fedora: 'sudo dnf install',
  arch: 'sudo pacman -S',
};
const NAMES: Record<string, string> = {
  webkit: 'WebKitGTK 4.1',
  bwrap: 'bubblewrap',
  xvfb: 'Xvfb (needed when there is no desktop session)',
  h264: 'an H.264 encoder for GStreamer (needed for MP4 video)',
  h264parse: "GStreamer's H.264 parser (needed for MP4 video)",
  mp4mux: "GStreamer's MP4 muxer (needed for MP4 video)",
};

/** Quotes a path for a POSIX shell command the person will paste. */
function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

function linuxProblems(sys: RenderDepsSystem, helper: string | undefined): RenderDepsProblem[] {
  const problems: RenderDepsProblem[] = [];
  const missing: string[] = [];
  if (!LIB_DIRS.some((d) => sys.exists(`${d}/${WEBKIT_LIB}`))) missing.push('webkit');
  if (!sys.exists('/usr/bin/bwrap')) missing.push('bwrap');
  const display = Boolean(sys.env.DISPLAY || sys.env.WAYLAND_DISPLAY);
  if (!display && !sys.exists('/usr/bin/Xvfb')) missing.push('xvfb');
  for (const [part, files] of Object.entries(MP4_PLUGINS)) {
    if (!LIB_DIRS.some((d) => files.some((p) => sys.exists(`${d}/gstreamer-1.0/${p}`)))) {
      missing.push(part);
    }
  }
  if (missing.length) {
    const d = distro(sys);
    problems.push({
      what: `The render helper needs ${missing.map((m) => NAMES[m]).join(', ')}.`,
      fix:
        d === 'other'
          ? `Install ${missing.map((m) => NAMES[m]).join(', ')} with your system's package manager.`
          : `${INSTALL[d]} ${missing.map((m) => PACKAGES[d][m]).join(' ')}`,
    });
  }

  const restricted =
    sys.readText('/proc/sys/kernel/apparmor_restrict_unprivileged_userns')?.trim() === '1';
  if (restricted && helper) {
    const covered =
      (helper === DESKTOP_LINUX_HELPER && sys.exists('/etc/apparmor.d/editmamei-render')) ||
      (helper === SYSTEM_LINUX_HELPER && sys.exists(SYSTEM_PROFILE));
    if (!covered) {
      const copy =
        helper === SYSTEM_LINUX_HELPER
          ? undefined
          : `sudo install -D -m 755 ${shellQuote(helper)} ${SYSTEM_LINUX_HELPER}`;
      problems.push(
        copy && sys.exists(SYSTEM_PROFILE)
          ? {
              what: `The copy of the render helper in ${SYSTEM_LINUX_HELPER} is from another Editmamei version.`,
              fix: copy,
            }
          : {
              what: "This system restricts user namespaces, which WebKit's page sandbox needs, so the render helper needs an AppArmor profile.",
              fix: [
                ...(copy ? [copy] : []),
                `printf '%s\\n' 'abi <abi/4.0>,' 'include <tunables/global>' 'profile editmamei-render-engine ${SYSTEM_LINUX_HELPER} flags=(unconfined) {' '  userns,' '}' | sudo tee ${SYSTEM_PROFILE} >/dev/null`,
                `sudo apparmor_parser -r ${SYSTEM_PROFILE}`,
              ].join('\n'),
            }
      );
    }
  }
  return problems;
}

/* ----------------------------------------------------------------------------
 * The check and the fix.
 * ------------------------------------------------------------------------- */

/** What the render helper at `helper` is missing on this system. */
export async function checkRenderDeps(
  helper: string | undefined,
  sys: RenderDepsSystem = realSystem
): Promise<RenderDepsReport> {
  if (sys.platform !== 'win32' && helper && !sys.executable(helper)) {
    return {
      problems: [
        {
          what: 'The render helper is installed without permission to run.',
          fix: `sudo chmod 755 ${shellQuote(helper)}`,
        },
        ...(sys.platform === 'linux' ? linuxProblems(sys, helper) : []),
      ],
      installable: false,
    };
  }
  if (sys.platform === 'win32') {
    if (await webView2Version(sys)) return { problems: [], installable: false };
    return {
      problems: [
        {
          what: 'The render helper needs the Microsoft Edge WebView2 Runtime, which is not installed.',
          fix: `Run \`editmamei repair\`, or install it from ${WEBVIEW2_PAGE}`,
        },
      ],
      installable: true,
    };
  }
  if (sys.platform === 'linux') return { problems: linuxProblems(sys, helper), installable: false };
  return { problems: [], installable: false };
}

export interface EnsureOptions {
  /** Whether the engine may download what it can install (false when offline mode is on). */
  online: boolean;
  sys?: RenderDepsSystem;
  /** False to check only, never install (default true). */
  install?: boolean;
  /** Called just before the engine starts installing something. */
  onInstalling?: (what: string) => void;
}

/**
 * Checks, installs what the engine can, and returns what is still missing.
 * Never throws: a failed install becomes a problem whose fix names the manual route.
 */
export async function ensureRenderDeps(
  helper: string | undefined,
  opts: EnsureOptions
): Promise<RenderDepsProblem[]> {
  const sys = opts.sys ?? realSystem;
  const report = await checkRenderDeps(helper, sys);
  if (!report.installable || report.problems.length === 0) return report.problems;
  if (opts.install === false) return report.problems;
  if (!opts.online) {
    return [
      {
        what: 'The render helper needs the Microsoft Edge WebView2 Runtime, and offline mode is on, so Editmamei did not download it.',
        fix: `Install it from ${WEBVIEW2_PAGE}, or turn offline mode off with \`editmamei config set offline false\``,
      },
    ];
  }
  try {
    opts.onInstalling?.('the Microsoft Edge WebView2 Runtime');
    await installWebView2(sys);
    return [];
  } catch (e) {
    return [
      {
        what: `The render helper needs the Microsoft Edge WebView2 Runtime, and installing it failed: ${e instanceof Error ? e.message : String(e)}.`,
        fix: `Install it from ${WEBVIEW2_PAGE}`,
      },
    ];
  }
}

/** One message for a tool result: what is missing and how to fix it. */
export function formatRenderDepsProblems(problems: RenderDepsProblem[]): string {
  return problems.map((p) => `${p.what}\nFix:\n${p.fix}`).join('\n\n');
}

/* ----------------------------------------------------------------------------
 * The root-owned Linux copy.
 * ------------------------------------------------------------------------- */

const digestCache = new Map<string, { size: number; mtimeMs: number; sha: string }>();

function fileDigest(path: string): string | undefined {
  try {
    const st = statSync(path);
    const hit = digestCache.get(path);
    if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return hit.sha;
    const sha = createHash('sha256').update(readFileSync(path)).digest('hex');
    digestCache.set(path, { size: st.size, mtimeMs: st.mtimeMs, sha });
    return sha;
  } catch {
    return undefined;
  }
}

/**
 * On Linux, the root-owned copy made by the printed commands when it is byte-identical to the
 * bundled helper (so its AppArmor profile applies), otherwise the bundled one.
 */
export function preferSystemCopy(
  bundled: string,
  digest: (path: string) => string | undefined = fileDigest
): string {
  const system = digest(SYSTEM_LINUX_HELPER);
  return system !== undefined && system === digest(bundled) ? SYSTEM_LINUX_HELPER : bundled;
}

/* ----------------------------------------------------------------------------
 * The engine's readiness check, handed to modules as `HostApi.renderHelperReady`.
 * ------------------------------------------------------------------------- */

/** The readiness answer when this build carries no render helper. */
export const NO_HELPER =
  'This install of Editmamei has no render helper; update Editmamei to the newest version.';

/**
 * A readiness check for the render helper: resolves to undefined when it can run, otherwise to
 * a message saying what is missing and how to fix it. Installs what it can first, once per
 * process. Once ready it stays ready; concurrent calls share one check.
 */
export function makeRenderHelperReady(
  resolve: () => string | undefined,
  online: () => boolean,
  sys: RenderDepsSystem = realSystem
): () => Promise<string | undefined> {
  let ready = false;
  // One install attempt per process: after it, only check (a manual install still turns it ready).
  let tried = false;
  let inflight: Promise<string | undefined> | undefined;
  return () => {
    if (ready) return Promise.resolve(undefined);
    inflight ??= (async () => {
      const helper = resolve();
      if (!helper) return NO_HELPER;
      const problems = await ensureRenderDeps(helper, {
        online: online(),
        install: !tried,
        sys,
        onInstalling: () => {
          tried = true;
        },
      });
      if (problems.length === 0) {
        ready = true;
        return undefined;
      }
      return formatRenderDepsProblems(problems);
    })().finally(() => {
      inflight = undefined;
    });
    return inflight;
  };
}
