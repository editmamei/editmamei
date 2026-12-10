/**
 * The user's own RawTherapee or darktable as an optional raw developer (see libraw.ts, which runs
 * them). Pure pieces only: where the programs may be found, the settings file and the argument lists
 * we hand them, the version line, and the environment they run with.
 *
 * Trust boundary: a program path comes only from a fixed list of install places or from the
 * EDITMAMEI_RAWTHERAPEE_CLI / EDITMAMEI_DARKTABLE_CLI environment variable, which must be an absolute
 * path to an existing regular file with exactly the program's own name. Never from a tool argument,
 * never from PATH, never through a shell. Neither program is bundled (both are GPL-3.0): we run the
 * copy the user installed.
 * TODO: Flatpak and Snap installs are not found (a sandboxed program cannot see our temp folder).
 */
import { statSync, readdirSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import type { RawDevelop } from './libraw.js';

export type ExternalDeveloper = 'rawtherapee' | 'darktable';

/** A version probe prints one line and exits; 5 s covers a cold start under an antivirus scan. */
export const VERSION_TIMEOUT_MS = 5_000;
/** The largest sidecar copied in; a settings file is a few KB, a darktable edit with masks a few MB. */
export const MAX_SIDECAR_BYTES = 16 * 1024 * 1024;

const SPEC = {
  rawtherapee: {
    program: 'rawtherapee-cli',
    envVar: 'EDITMAMEI_RAWTHERAPEE_CLI',
    name: 'RawTherapee',
    site: 'rawtherapee.com',
  },
  darktable: {
    program: 'darktable-cli',
    envVar: 'EDITMAMEI_DARKTABLE_CLI',
    name: 'darktable',
    site: 'darktable.org',
  },
} as const;

/** What the discovery reads from the machine; injected so unit tests never touch the real one. */
export interface DiscoverDeps {
  platform: string;
  env: Record<string, string | undefined>;
  /** True for an existing regular file. */
  isFile: (path: string) => boolean;
  /** The names in a folder; empty when it cannot be read. */
  readDir: (path: string) => string[];
}

export const realDiscover = (): DiscoverDeps => ({
  platform: process.platform,
  env: process.env,
  isFile: (p) => {
    try {
      return statSync(p).isFile();
    } catch {
      return false;
    }
  },
  readDir: (p) => {
    try {
      return readdirSync(p);
    } catch {
      return [];
    }
  },
});

export type Located = { path: string } | { notInstalled: string } | { refused: string };

/** The sentence for a developer that is not where we look (names what to install and the variable). */
export function notInstalledSentence(id: ExternalDeveloper): string {
  const s = SPEC[id];
  return `${s.name} is not installed where Editmamei looks for it. Install ${s.name} (${s.site}), or set ${s.envVar} to the full path of ${s.program}. The built-in developer (LibRaw) ships with Editmamei and needs nothing installed.`;
}

/** Highest dotted version first; only folder names that are plain versions count. */
function versionFolders(names: string[]): string[] {
  const parts = (n: string) => n.split('.').map(Number);
  return names
    .filter((n) => /^\d{1,4}(\.\d{1,4}){0,3}$/.test(n))
    .sort((a, b) => {
      const x = parts(a);
      const y = parts(b);
      for (let i = 0; i < Math.max(x.length, y.length); i++) {
        const d = (y[i] ?? 0) - (x[i] ?? 0);
        if (d !== 0) return d;
      }
      return 0;
    });
}

/**
 * Where `id` is installed. The environment override, when set, must be valid or nothing runs; else
 * the standard places for this OS, in order. Windows: Program Files\RawTherapee\<highest version>\
 * and Program Files\darktable\bin\, then the same under LocalAppData\Programs. macOS: the .app bundles in /Applications. Linux: /usr/bin then
 * /usr/local/bin.
 */
export function locateProgram(id: ExternalDeveloper, deps: DiscoverDeps): Located {
  const s = SPEC[id];
  const win = deps.platform === 'win32';
  const impl = win ? win32 : posix;
  const file = win ? `${s.program}.exe` : s.program;

  const override = deps.env[s.envVar];
  if (override !== undefined && override !== '') {
    const ok =
      impl.isAbsolute(override) && impl.basename(override) === file && deps.isFile(override);
    if (!ok)
      return {
        refused: `${s.envVar} must be the absolute path of an existing ${file} file (the program's own name, nothing else); it was not used and nothing was run.`,
      };
    return { path: override };
  }

  const candidates: string[] = [];
  if (win) {
    // A machine-wide install (Program Files), then a per-user one (LocalAppData\Programs, where
    // winget and the installers' "just for me" option put darktable; seen 2026-11-16 with
    // darktable 5.6.2 from winget). Both are the user's own installs.
    const roots = [
      deps.env.ProgramFiles,
      deps.env.LOCALAPPDATA && win32.join(deps.env.LOCALAPPDATA, 'Programs'),
    ];
    for (const base of roots) {
      if (base === undefined || base === '' || !win32.isAbsolute(base)) continue;
      if (id === 'rawtherapee') {
        const root = win32.join(base, 'RawTherapee');
        for (const v of versionFolders(deps.readDir(root)))
          candidates.push(win32.join(root, v, file));
      } else {
        candidates.push(win32.join(base, 'darktable', 'bin', file));
      }
    }
  } else if (deps.platform === 'darwin') {
    const app = id === 'rawtherapee' ? 'RawTherapee.app' : 'darktable.app';
    candidates.push(posix.join('/Applications', app, 'Contents', 'MacOS', file));
  } else if (deps.platform === 'linux') {
    candidates.push(posix.join('/usr/bin', file), posix.join('/usr/local/bin', file));
  }
  for (const c of candidates) if (deps.isFile(c)) return { path: c };
  return { notInstalled: notInstalledSentence(id) };
}

/**
 * The first line of `-v` / `--version`, kept only when it is exactly the program's plain version
 * line, else just the program name: the text is the program's, so it is untrusted.
 *   rawtherapee-cli -v   "RawTherapee, version 5.11, command line."  (then the usage text, exit 255)
 *   darktable-cli --version   "darktable 5.0.1"
 */
export function versionLabel(id: ExternalDeveloper, output: string): string {
  const first = output.split(/\r?\n/, 1)[0]?.trim() ?? '';
  const m =
    id === 'rawtherapee'
      ? /^RawTherapee, version (\d{1,3}\.\d{1,3}(?:\.\d{1,3})?), command line\.$/.exec(first)
      : /^darktable (\d{1,3}\.\d{1,3}(?:\.\d{1,3})?)$/.exec(first);
  return m ? `${SPEC[id].name} ${m[1]}` : SPEC[id].name;
}

export const versionArgs = (id: ExternalDeveloper): string[] =>
  id === 'rawtherapee' ? ['-v'] : ['--version'];

/**
 * The smallest environment that runs the program with nothing of the user's touched: HOME and the
 * XDG folders point into our temp folder (RawTherapee and darktable otherwise create and read
 * their config and cache under the real home), nothing is inherited.
 *
 * RT_SETTINGS and RT_CACHE name RawTherapee's own folders outright, on every OS: on Windows it
 * finds its settings folder through the shell's known-folder lookup, which ignores LOCALAPPDATA, so
 * the profile variables alone would not keep it out of the user's real folder (checked on 5.11:
 * with RT_SETTINGS set it writes `options` and `profiles` there and nowhere else). GLib honours
 * the XDG variables on Windows too, so they are set there as well; darktable also gets
 * `--configdir` and `--cachedir` (darktableArgs). Windows adds the system variables the loader
 * needs and the program's own folder as PATH so its bundled DLLs resolve.
 */
export function childEnv(
  root: string,
  platform: string,
  hostEnv: Record<string, string | undefined>,
  program: string
): Record<string, string> {
  const path = platform === 'win32' ? win32 : posix;
  const isolated: Record<string, string> = {
    XDG_CONFIG_HOME: path.join(root, 'xdg-config'),
    XDG_CACHE_HOME: path.join(root, 'xdg-cache'),
    XDG_DATA_HOME: path.join(root, 'xdg-data'),
    RT_SETTINGS: path.join(root, 'rt-settings'),
    RT_CACHE: path.join(root, 'rt-cache'),
  };
  if (platform === 'win32') {
    const env: Record<string, string> = {
      ...isolated,
      USERPROFILE: root,
      APPDATA: root,
      LOCALAPPDATA: root,
      TEMP: root,
      TMP: root,
      PATH: win32.dirname(program),
    };
    for (const k of ['SystemRoot', 'windir'])
      if (hostEnv[k] !== undefined) env[k] = hostEnv[k] as string;
    return env;
  }
  return { ...isolated, HOME: root, TMPDIR: root };
}

/**
 * The `dev.pp3` we write from our settings. Every key and value was checked against
 * RawTherapee 5.11 (a real conversion per value, outputs compared):
 *   [Exposure] Compensation=<stops>      one stop doubles the light
 *   [White Balance] Setting=Camera|Auto  the camera's own, or RawTherapee's automatic
 *   [HLRecovery] Enabled=false           clipped (the neutral profile's own setting)
 *   [HLRecovery] Enabled=true Method=Blend|Coloropp   blend, or colour propagation to rebuild
 *   [LensProfile] LcMode=lfauto          the Lensfun profile chosen from the file's own lens data
 */
export function pp3Text(develop: RawDevelop): string {
  const hl =
    develop.highlights === 'clip'
      ? ['[HLRecovery]', 'Enabled=false']
      : [
          '[HLRecovery]',
          'Enabled=true',
          `Method=${develop.highlights === 'blend' ? 'Blend' : 'Coloropp'}`,
        ];
  const lines = [
    '[Exposure]',
    `Compensation=${+develop.exposure.toFixed(3)}`,
    '[White Balance]',
    `Setting=${develop.whiteBalance === 'auto' ? 'Auto' : 'Camera'}`,
    ...hl,
    ...(develop.lensCorrection === true ? ['[LensProfile]', 'LcMode=lfauto'] : []),
  ];
  return `${lines.join('\n')}\n`;
}

/**
 * rawtherapee-cli: `-q` quiet, `-o` output, `-p` our settings (stacked on the neutral profile), `-s`
 * the photo's own sidecar on top, `-t` TIFF, `-b16|8` bits, `-Y` overwrite, `-c` the input (last).
 * Relative names only.
 */
export function rawtherapeeArgs(
  sixteenBit: boolean,
  withSidecar: boolean,
  input: string,
  output: string
): string[] {
  return [
    '-q',
    '-o',
    output,
    '-p',
    'dev.pp3',
    ...(withSidecar ? ['-s'] : []),
    '-t',
    sixteenBit ? '-b16' : '-b8',
    '-Y',
    '-c',
    input,
  ];
}

/**
 * darktable-cli: input, the optional edit file, output, then `--core` and its options: a config
 * folder and an in-memory library in the temp folder, the cache folder (Editmamei's kept one, so
 * darktable's compiled GPU kernels survive between runs, or a fresh one in the temp folder), the
 * TIFF bit depth, and no sidecar written.
 */
export function darktableArgs(
  sixteenBit: boolean,
  withSidecar: boolean,
  input: string,
  output: string,
  cacheDir = 'dtcache'
): string[] {
  return [
    input,
    ...(withSidecar ? [`${input}.xmp`] : []),
    output,
    '--core',
    '--configdir',
    'dtcfg',
    '--cachedir',
    cacheDir,
    '--library',
    ':memory:',
    '--conf',
    `plugins/imageio/format/tiff/bpp=${sixteenBit ? 16 : 8}`,
    '--conf',
    'write_sidecar_files=never',
  ];
}

/**
 * The photo's own settings files to try, in order, as paths beside `source`. RawTherapee:
 * `<photo>.<ext>.pp3`, then `<photo>.pp3`. darktable: `<photo>.<ext>.xmp`.
 */
export function sidecarCandidates(id: ExternalDeveloper, source: string): string[] {
  if (id === 'darktable') return [`${source}.xmp`];
  const dot = source.lastIndexOf('.');
  return [`${source}.pp3`, `${dot > 0 ? source.slice(0, dot) : source}.pp3`];
}
