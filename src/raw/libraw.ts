/**
 * Raw development with LibRaw's own `dcraw_emu` and `raw-identify` (0.22.3), placed beside the
 * engine in `bin/libraw/<platform>/`, or with the user's own RawTherapee or darktable.
 *
 * Trust boundary: this starts an external program on a file the user named. LibRaw's programs are
 * fixed binaries beside the engine; the optional RawTherapee and darktable are the user's own
 * installs, found only in the fixed places or through one environment variable (external.ts), never
 * a path from a tool argument. All run with `execFile` and no shell, a fixed argument list, a
 * minimal environment, a timeout and a cap on what they print. The photo is copied into a private
 * temp folder as `in.<ext>` and the programs run there with relative names only, so the user's path
 * (which may hold non-ASCII characters the Windows build cannot open) never reaches them and
 * nothing is written beside the original.
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { copyFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ensureExecutable } from '../api/snippet-client.js';
import { Logger } from '../utils/logger.js';
import { TempDir } from '../utils/temp.js';
import { settingsDir } from '../core/settings.js';
import {
  MAX_SIDECAR_BYTES,
  VERSION_TIMEOUT_MS,
  childEnv,
  darktableArgs,
  locateProgram,
  pp3Text,
  rawtherapeeArgs,
  realDiscover,
  sidecarCandidates,
  versionArgs,
  versionLabel,
  type DiscoverDeps,
  type ExternalDeveloper,
} from './external.js';

const logger = new Logger('raw-develop');

export const DECODER_LABEL = 'LibRaw 0.22.3';
/**
 * Identify plus decode plus the open must fit the tool's own 120 s budget (HEAVY_MS) with at least
 * 15 s left for the copy and the open. LibRaw: 15 s + 90 s. An installed developer also runs its
 * version probe first (VERSION_TIMEOUT_MS, once per process), so its decode gets that much less:
 * 15 s + 5 s + 85 s. A 24 MP raw decodes in 2 to 12 s on a desktop.
 */
export const DECODE_TIMEOUT_MS = 90_000;
export const IDENTIFY_TIMEOUT_MS = 15_000;
export const EXTERNAL_DECODE_TIMEOUT_MS = DECODE_TIMEOUT_MS - VERSION_TIMEOUT_MS;
/** What every develop leaves for the copy and the GIMP open, inside the tool's budget. */
export const OPEN_RESERVE_MS = 15_000;
/** The largest source copied into the temp folder; raw files run to a few hundred MB at most. */
export const MAX_RAW_BYTES = 1024 * 1024 * 1024;
/** Windows reports a crash or a loader failure (a missing DLL is 0xC0000135) as an NTSTATUS exit code. */
const NTSTATUS_FAILURE = 0xc0000000;
export const EXPOSURE_MIN = -2;
export const EXPOSURE_MAX = 3;

export const RAW_EXTENSIONS: readonly string[] = [
  'dng',
  'cr2',
  'cr3',
  'crw',
  'nef',
  'nrw',
  'arw',
  'srf',
  'sr2',
  'raf',
  'orf',
  'rw2',
  'pef',
  'srw',
  'x3f',
  '3fr',
  'iiq',
  'rwl',
  'erf',
  'mef',
  'mos',
  'kdc',
  'dcr',
  'mrw',
];

/** The lower-case extension without its dot when `name` is a raw camera file, else undefined. */
export function rawExtension(name: string): string | undefined {
  const dot = name.lastIndexOf('.');
  if (dot < 0) return undefined;
  const ext = name.slice(dot + 1).toLowerCase();
  return RAW_EXTENSIONS.includes(ext) ? ext : undefined;
}

export type Developer = 'libraw' | ExternalDeveloper;

export interface RawDevelop {
  whiteBalance: 'camera' | 'auto';
  /** Stops, -2..+3. */
  exposure: number;
  highlights: 'clip' | 'blend' | 'rebuild';
  /** Absent means libraw. */
  developer?: Developer;
  /** Apply the photo's own .pp3 (rawtherapee) or .xmp (darktable), copied into the temp folder. */
  useSidecar?: boolean;
  /** rawtherapee only: the Lensfun profile chosen from the file's own lens data. */
  lensCorrection?: boolean;
}

export const developerOf = (develop: RawDevelop): Developer => develop.developer ?? 'libraw';

export const DEFAULT_DEVELOP: RawDevelop = {
  whiteBalance: 'camera',
  exposure: 0,
  highlights: 'blend',
};

const WHITE_BALANCES = ['camera', 'auto'] as const;
const HIGHLIGHTS = ['clip', 'blend', 'rebuild'] as const;
const DEVELOPERS = ['libraw', 'rawtherapee', 'darktable'] as const;

/** The develop settings, checked; `where` names the object in a refusal ("" or "raw."). */
export function parseDevelop(
  o: Record<string, unknown>,
  where = ''
): RawDevelop | { problem: string } {
  const developer = o.developer ?? 'libraw';
  if (!(DEVELOPERS as readonly unknown[]).includes(developer))
    return { problem: `"${where}developer" must be "libraw", "rawtherapee" or "darktable".` };
  if (developer === 'darktable') {
    // darktable takes no develop settings on its command line; it applies the photo's own edits.
    // A value equal to the schema's own default asks for nothing, so a client that sends every
    // default is not refused; only a real setting is.
    const asked: Record<string, boolean> = {
      white_balance: o.white_balance !== undefined && o.white_balance !== 'camera',
      exposure: o.exposure !== undefined && o.exposure !== 0,
      highlights: o.highlights !== undefined && o.highlights !== 'blend',
      lens_correction: o.lens_correction !== undefined && o.lens_correction !== false,
    };
    for (const [key, set] of Object.entries(asked))
      if (set)
        return {
          problem: `"${where}${key}" cannot be used with "${where}developer" "darktable": it takes no develop settings here. Use "${where}use_sidecar" to apply the photo's own darktable edits, or choose "libraw" or "rawtherapee".`,
        };
  }
  const wb = o.white_balance ?? 'camera';
  if (!(WHITE_BALANCES as readonly unknown[]).includes(wb))
    return { problem: `"${where}white_balance" must be "camera" or "auto".` };
  const exposure = o.exposure ?? 0;
  if (
    typeof exposure !== 'number' ||
    !Number.isFinite(exposure) ||
    exposure < EXPOSURE_MIN ||
    exposure > EXPOSURE_MAX
  )
    return {
      problem: `"${where}exposure" must be a number of stops from ${EXPOSURE_MIN} to +${EXPOSURE_MAX}.`,
    };
  const highlights = o.highlights ?? 'blend';
  if (!(HIGHLIGHTS as readonly unknown[]).includes(highlights))
    return { problem: `"${where}highlights" must be "clip", "blend" or "rebuild".` };
  if (o.use_sidecar !== undefined) {
    if (typeof o.use_sidecar !== 'boolean')
      return { problem: `"${where}use_sidecar" must be true or false.` };
    // false is the default and asks for nothing, so it is never refused.
    if (o.use_sidecar && developer === 'libraw')
      return {
        problem: `"${where}use_sidecar" cannot be used with "${where}developer" "libraw": it needs "rawtherapee" or "darktable".`,
      };
  }
  if (o.lens_correction !== undefined) {
    if (typeof o.lens_correction !== 'boolean')
      return { problem: `"${where}lens_correction" must be true or false.` };
    if (o.lens_correction && developer !== 'rawtherapee')
      return {
        problem: `"${where}lens_correction" works only with "${where}developer" "rawtherapee".`,
      };
  }
  return {
    whiteBalance: wb as RawDevelop['whiteBalance'],
    exposure,
    highlights: highlights as RawDevelop['highlights'],
    ...(developer !== 'libraw' ? { developer: developer as Developer } : {}),
    ...(o.use_sidecar === true ? { useSidecar: true } : {}),
    ...(o.lens_correction === true ? { lensCorrection: true } : {}),
  };
}

const RAW_OPTION_KEYS = [
  'white_balance',
  'exposure',
  'highlights',
  'developer',
  'use_sidecar',
  'lens_correction',
];

/** The flat `raw` object of the batch verb: the develop settings, the developer and its two options. */
export function parseRawOptions(value: unknown): RawDevelop | { problem: string } {
  if (value === undefined) return { ...DEFAULT_DEVELOP };
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return { problem: '"raw" must be an object.' };
  const o = value as Record<string, unknown>;
  for (const key of Object.keys(o)) {
    if (!RAW_OPTION_KEYS.includes(key))
      return {
        problem: `"raw.${key.slice(0, 40)}" is not a raw option; use ${RAW_OPTION_KEYS.join(', ')}.`,
      };
  }
  return parseDevelop(o, 'raw.');
}

/**
 * The dcraw_emu arguments for one conversion. Every flag is from LibRaw's own dcraw_emu usage text
 * (samples/dcraw_emu.cpp, https://github.com/LibRaw/LibRaw) and libraw_output_params_t (https://www.libraw.org/docs/API-datastruct.html):
 *   -T            write TIFF instead of PPM
 *   -6            16-bit output (output_bps = 16); left off for 8-bit
 *   -w / -a       camera white balance if possible (use_camera_wb) / average the whole image (use_auto_wb)
 *   -o 1          output colorspace sRGB
 *   -g 2.4 12.92  gamma curve "pow ts" (the sRGB power and toe slope), so the TIFF is gamma-encoded
 *   -q 3          interpolation quality 3 = AHD
 *   -H 0|2|5      highlight mode: 0 clip, 2 blend, 3+ rebuild
 *   -aexpo e p    exposure correction: e is the linear shift (0.25 = -2 stops to 8.0 = +3 stops, 1.0 = none), p the highlight
 *                 preservation (0.0 = none); omitted at 0 stops
 *   -Z name.tiff  output filename generation: "filename.suf => output to filename.suf"
 * The brightness stays at the decoder's default (no -W), so 0 stops is the decoder's own auto-brightened rendering.
 */
export function decodeArgs(
  develop: RawDevelop,
  sixteenBit: boolean,
  input: string,
  output: string
): string[] {
  const highlight =
    develop.highlights === 'clip' ? '0' : develop.highlights === 'blend' ? '2' : '5';
  return [
    '-T',
    ...(sixteenBit ? ['-6'] : []),
    develop.whiteBalance === 'camera' ? '-w' : '-a',
    '-o',
    '1',
    '-g',
    '2.4',
    '12.92',
    '-q',
    '3',
    '-H',
    highlight,
    ...(develop.exposure !== 0 ? ['-aexpo', String(+(2 ** develop.exposure).toFixed(4)), '0'] : []),
    '-Z',
    output,
    input,
  ];
}

/** A develop failure. `kind` picks the sentence the user gets; the decoder's own words are only logged. */
export class RawError extends Error {
  constructor(
    message: string,
    readonly kind: 'unreadable' | 'failed' | 'timeout' | 'unavailable' | 'not_installed'
  ) {
    super(message);
  }
}

/** What a user is told (one sentence, no program output). */
export function rawErrorSentence(error: RawError): string {
  switch (error.kind) {
    case 'not_installed':
      // Fixed text from external.ts (no program output, no user text).
      return error.message;
    case 'unavailable':
      return 'raw development is not available on this platform.';
    case 'unreadable':
      return 'the file is not a raw photo the decoder can read (damaged, or a camera it does not support yet); nothing was opened.';
    case 'timeout':
      return 'the raw developer took too long and was stopped; nothing was opened.';
    default:
      return 'the raw developer could not convert the file; nothing was opened.';
  }
}

export interface Ran {
  /** Exit status; null when the program ended by a signal. */
  code: number | null;
  /**
   * True only when the time limit killed it. A death by any other signal (a crash) is not a
   * timeout. When absent, a null code is read as the time limit.
   */
  timedOut?: boolean;
  stdout: string;
  stderr: string;
}

/** How a finished run ended, from its exit status and whether the time limit killed it. */
export function outcomeOf(ran: Ran): 'ok' | 'timeout' | 'crashed' | 'exit' {
  if (ran.timedOut ?? ran.code === null) return 'timeout';
  if (ran.code === null || ran.code >= NTSTATUS_FAILURE || ran.code < 0) return 'crashed';
  return ran.code === 0 ? 'ok' : 'exit';
}

/** Runs a program; rejects only when it could not start. Injected so unit tests never run LibRaw. */
export type Runner = (
  program: string,
  args: string[],
  options: { timeoutMs: number; cwd: string; env?: Record<string, string> }
) => Promise<Ran>;

/** No shell, no inherited environment (only `env`, when given), a timeout and a cap on what it prints. */
export const execRunner: Runner = (program, args, { timeoutMs, cwd, env }) =>
  new Promise((resolve, reject) => {
    execFile(
      program,
      args,
      {
        timeout: timeoutMs,
        killSignal: 'SIGKILL',
        maxBuffer: 1024 * 1024,
        env: env ?? {},
        windowsHide: true,
        cwd,
      },
      (error, stdout, stderr) => {
        // A string code is the system's (did not start, or printed too much); a number is the exit
        // status; none, a signal. `killed` is set only when Node killed it, which here is the time limit.
        const failure = error as { code?: string | number; killed?: boolean } | null;
        const code = failure?.code;
        if (typeof code === 'string') {
          reject(error);
          return;
        }
        resolve({
          code: failure ? (typeof code === 'number' ? code : null) : 0,
          timedOut: failure?.killed === true,
          stdout: String(stdout),
          stderr: String(stderr),
        });
      }
    );
  });

export interface LibRawTools {
  identify: string;
  decode: string;
}

/**
 * The LibRaw folder for this machine under `binDir`, or undefined when there is none: win32+x64 is
 * `win-x64`, darwin any arch is `darwin-universal`, linux+x64 is `linux-x64`.
 */
export function librawDir(
  binDir: string,
  platform: string = process.platform,
  arch: string = process.arch
): string | undefined {
  const key =
    platform === 'win32' && arch === 'x64'
      ? 'win-x64'
      : platform === 'darwin'
        ? 'darwin-universal'
        : platform === 'linux' && arch === 'x64'
          ? 'linux-x64'
          : undefined;
  return key === undefined ? undefined : join(binDir, 'libraw', key);
}

/** The two fixed programs in `dir`, made executable; undefined when either is missing. */
export function resolveLibRaw(
  dir: string | undefined,
  platform: string = process.platform
): LibRawTools | undefined {
  if (dir === undefined) return undefined;
  const suffix = platform === 'win32' ? '.exe' : '';
  const tools = {
    identify: join(dir, `raw-identify${suffix}`),
    decode: join(dir, `dcraw_emu${suffix}`),
  };
  if (!existsSync(tools.identify) || !existsSync(tools.decode)) return undefined;
  ensureExecutable(tools.identify);
  ensureExecutable(tools.decode);
  return tools;
}

export interface Camera {
  /** Undefined when the file's text did not look like a camera name (see cameraLabel). */
  make?: string;
  model?: string;
  width: number;
  height: number;
}

const cut = (text: string): string => text.trim().slice(0, 300);

/**
 * A camera make or model as read from the file. It is text the file's author controls, so it is
 * returned only when it looks like a camera name (letters, digits, space and `-_.()/`, at most 24
 * characters and 3 spaces, which fits "EOS 5D Mark IV" or "Phase One IQ4 150MP"); anything else
 * is dropped rather than shown to the AI app.
 */
export function cameraLabel(raw: string | undefined): string | undefined {
  const text = (raw ?? '').trim();
  return /^[A-Za-z0-9][A-Za-z0-9 ._()/-]{0,23}$/.test(text) && (text.match(/ /g)?.length ?? 0) <= 3
    ? text
    : undefined;
}

async function start(
  run: Runner,
  program: string,
  args: string[],
  options: { timeoutMs: number; cwd: string; env?: Record<string, string> },
  label: string
): Promise<Ran> {
  try {
    const ran = await run(program, args, options);
    if (ran.stderr.trim()) logger.warn(`${label}: ${cut(ran.stderr)}`);
    return ran;
  } catch (error) {
    logger.warn(
      `${label} did not start: ${error instanceof Error ? error.message : String(error)}`
    );
    throw new RawError(`${label} did not start`, 'failed');
  }
}

/** The camera and size of a raw file from `raw-identify -s` (tab separated: name, make, model, width, height). */
export async function identifyRaw(
  tools: LibRawTools,
  run: Runner,
  cwd: string,
  input: string,
  timeoutMs = IDENTIFY_TIMEOUT_MS
): Promise<Camera> {
  const ran = await start(run, tools.identify, ['-s', input], { timeoutMs, cwd }, 'raw-identify');
  const outcome = outcomeOf(ran);
  if (outcome === 'timeout') throw new RawError('raw-identify was stopped', 'timeout');
  if (outcome === 'crashed') throw new RawError(`raw-identify crashed (${ran.code})`, 'failed');
  const fields = ran.stdout.trim().split(/\r?\n/)[0]?.split('\t') ?? [];
  const width = Number(fields[fields.length - 2]);
  const height = Number(fields[fields.length - 1]);
  if (
    outcome !== 'ok' ||
    fields.length < 5 ||
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1
  ) {
    // raw-identify exits 0 on a file it cannot read, printing only "Cannot decode <file>: ..." on stderr.
    const cannotDecode = !ran.stdout.trim() && /^Cannot decode /m.test(ran.stderr);
    throw new RawError(
      `raw-identify gave no size (exit ${ran.code})`,
      outcome === 'exit' || cannotDecode ? 'unreadable' : 'failed'
    );
  }
  return { make: cameraLabel(fields[1]), model: cameraLabel(fields[2]), width, height };
}

/** LibRaw's words for a file that stops too early. It goes on after them and exits 0, with part of the picture missing. */
const CUT_OFF = /: unexpected end of file/;
/** LibRaw's words for data it could not make sense of. It goes on after these too; `badData` says what they mean. */
const CORRUPTED = /: data corrupted at \d+/;

/**
 * Whether what LibRaw printed means the picture it wrote is no good. Corrupted data counts only for
 * a Nikon: LibRaw says it of a high efficiency NEF, which it cannot read and writes as noise, but
 * also of many good iPhone ProRAW files, whose picture is right.
 */
function badData(stderr: string, make: string | undefined): boolean {
  return CUT_OFF.test(stderr) || (CORRUPTED.test(stderr) && /^nikon\b/i.test(make ?? ''));
}

/**
 * Converts `input` to `output` (both names inside `cwd`). Success is exit 0, a non-empty output
 * file, and no word of bad data from a camera of this `make` (`badData`); any other warning is
 * only logged.
 */
export async function decodeRaw(
  tools: LibRawTools,
  run: Runner,
  cwd: string,
  input: string,
  output: string,
  develop: RawDevelop,
  sixteenBit: boolean,
  make: string | undefined,
  timeoutMs = DECODE_TIMEOUT_MS
): Promise<void> {
  const ran = await start(
    run,
    tools.decode,
    decodeArgs(develop, sixteenBit, input, output),
    { timeoutMs, cwd },
    'dcraw_emu'
  );
  const outcome = outcomeOf(ran);
  if (outcome === 'timeout') throw new RawError('dcraw_emu was stopped (time limit)', 'timeout');
  if (outcome === 'crashed') throw new RawError(`dcraw_emu crashed (${ran.code})`, 'failed');
  if (outcome === 'exit') throw new RawError(`dcraw_emu exited ${ran.code}`, 'unreadable');
  if (badData(ran.stderr, make))
    throw new RawError('dcraw_emu found corrupted or missing data', 'unreadable');
  const written = join(cwd, output);
  if (!existsSync(written) || statSync(written).size === 0)
    throw new RawError('dcraw_emu wrote no picture', 'unreadable');
}

export interface DevelopDeps {
  tools: LibRawTools | undefined;
  run?: Runner;
  /** What the RawTherapee and darktable discovery reads (platform, environment, files); the real machine when absent. */
  discover?: DiscoverDeps;
  /**
   * darktable's cache folder, kept between runs. It holds darktable's compiled GPU (OpenCL)
   * kernels; a fresh one each run made every develop recompile them (Windows, darktable 5.6.2,
   * a 10 MP CR3: 42.7 s with a fresh cache, 3.7 s with a kept one). It lives in Editmamei's own
   * folder, never in darktable's. Absent: `~/.editmamei/raw/darktable-cache`. null: a fresh
   * folder inside the run's temp folder (tests).
   */
  darktableCacheDir?: string | null;
}

/** The kept darktable cache folder, created on first use; undefined when it cannot be made. */
function darktableCache(deps: DevelopDeps): string | undefined {
  if (deps.darktableCacheDir === null) return undefined;
  const dir = deps.darktableCacheDir ?? join(settingsDir(), 'raw', 'darktable-cache');
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  } catch {
    return undefined;
  }
}

/** What `use` is told about a developed photo besides its picture. */
export interface Developed {
  /** The program and its version, e.g. "LibRaw 0.22.3" or "RawTherapee 5.11"; the program alone when the version is not a plain one. */
  decoder: string;
  /** True when the photo's own settings file was found and applied (use_sidecar). */
  sidecar: boolean;
}

/** Version labels by program path, read once per process (the probe costs a start-up). */
const versionLabels = new Map<string, string>();
export const resetVersionLabels = (): void => versionLabels.clear();

async function programLabel(
  id: ExternalDeveloper,
  program: string,
  run: Runner,
  cwd: string,
  env: Record<string, string>
): Promise<string> {
  const known = versionLabels.get(program);
  if (known !== undefined) return known;
  try {
    const ran = await run(program, versionArgs(id), { timeoutMs: VERSION_TIMEOUT_MS, cwd, env });
    // RawTherapee exits 255 after printing its version, so the status is not read; a timeout is not cached.
    if (outcomeOf(ran) === 'timeout') return versionLabel(id, '');
    const label = versionLabel(id, ran.stdout.trim() ? ran.stdout : ran.stderr);
    versionLabels.set(program, label);
    return label;
  } catch {
    return versionLabel(id, '');
  }
}

const regularFile = (path: string): boolean => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/**
 * Develops `input` (a copy of the photo in `dir`) with the user's RawTherapee or darktable into
 * out.tif. RawTherapee takes a dev.pp3 we write from the settings; its own sidecar, when asked
 * for, is copied in beside the input and wins (RawTherapee stacks it last). darktable takes no
 * settings: only the photo's own .xmp, copied in the same way.
 */
async function developExternal(
  id: ExternalDeveloper,
  program: string,
  deps: DevelopDeps,
  run: Runner,
  dir: TempDir,
  source: string,
  input: string,
  develop: RawDevelop,
  sixteenBit: boolean
): Promise<Developed> {
  const label = id === 'rawtherapee' ? 'rawtherapee-cli' : 'darktable-cli';
  const output = 'out.tif';
  const env = childEnv(
    dir.root,
    deps.discover?.platform ?? process.platform,
    deps.discover?.env ?? process.env,
    program
  );
  let sidecar = false;
  if (develop.useSidecar === true) {
    const found = sidecarCandidates(id, source).find(regularFile);
    if (found !== undefined) {
      if (statSync(found).size > MAX_SIDECAR_BYTES)
        throw new RawError('the settings file is larger than any sidecar', 'unreadable');
      await copyFile(found, dir.path(`${input}.${id === 'rawtherapee' ? 'pp3' : 'xmp'}`));
      sidecar = true;
    }
  }
  if (id === 'rawtherapee') await writeFile(dir.path('dev.pp3'), pp3Text(develop));
  const decoder = await programLabel(id, program, run, dir.root, env);
  const args =
    id === 'rawtherapee'
      ? rawtherapeeArgs(sixteenBit, sidecar, input, output)
      : darktableArgs(sixteenBit, sidecar, input, output, darktableCache(deps));
  const ran = await start(
    run,
    program,
    args,
    { timeoutMs: EXTERNAL_DECODE_TIMEOUT_MS, cwd: dir.root, env },
    label
  );
  const outcome = outcomeOf(ran);
  if (outcome === 'timeout') throw new RawError(`${label} was stopped (time limit)`, 'timeout');
  if (outcome === 'crashed') throw new RawError(`${label} crashed (${ran.code})`, 'failed');
  if (outcome === 'exit') throw new RawError(`${label} exited ${ran.code}`, 'unreadable');
  const written = dir.path(output);
  if (!existsSync(written) || statSync(written).size === 0)
    throw new RawError(`${label} wrote no picture`, 'unreadable');
  return { decoder, sidecar };
}

/**
 * Develops `source` into a TIFF in a private temp folder, hands its path to `use` (which opens it),
 * and removes the folder afterwards whatever happened. The one internal function behind the raw
 * open and batch develops. The developer is LibRaw (bundled) or the user's own RawTherapee or
 * darktable; a missing one is refused before anything is copied. LibRaw's raw-identify reads the
 * camera when this build has LibRaw.
 */
export async function withDevelopedRaw<T>(
  deps: DevelopDeps,
  source: string,
  develop: RawDevelop,
  sixteenBit: boolean,
  use: (tiff: string, camera: Camera, developed: Developed) => Promise<T>
): Promise<T> {
  const developer = developerOf(develop);
  if (deps.tools === undefined && developer === 'libraw')
    throw new RawError('no LibRaw build for this platform', 'unavailable');
  const ext = rawExtension(source);
  if (ext === undefined) throw new RawError('not a raw extension', 'unreadable');
  const run = deps.run ?? execRunner;
  let program: string | undefined;
  if (developer !== 'libraw') {
    const found = locateProgram(developer, deps.discover ?? realDiscover());
    if ('path' in found) program = found.path;
    else
      throw new RawError(
        'notInstalled' in found ? found.notInstalled : found.refused,
        'not_installed'
      );
  }
  if (statSync(source).size > MAX_RAW_BYTES)
    throw new RawError('the file is larger than any raw photo', 'unreadable');
  const dir = await TempDir.create('editmamei-raw-');
  try {
    const input = `in.${ext}`;
    await copyFile(source, dir.path(input));
    // The camera comes from LibRaw's raw-identify when this build has it; an installed developer
    // runs without it, and the result then names no camera.
    const camera: Camera = deps.tools
      ? await identifyRaw(deps.tools, run, dir.root, input)
      : { width: 0, height: 0 };
    if (developer === 'libraw' || program === undefined) {
      if (deps.tools === undefined) throw new RawError('no LibRaw build', 'unavailable');
      await decodeRaw(
        deps.tools,
        run,
        dir.root,
        input,
        'out.tiff',
        develop,
        sixteenBit,
        camera.make
      );
      return await use(dir.path('out.tiff'), camera, { decoder: DECODER_LABEL, sidecar: false });
    }
    const developed = await developExternal(
      developer,
      program,
      deps,
      run,
      dir,
      source,
      input,
      develop,
      sixteenBit
    );
    return await use(dir.path('out.tif'), camera, developed);
  } finally {
    await dir.cleanup();
  }
}
