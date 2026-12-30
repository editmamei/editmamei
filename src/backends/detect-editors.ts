/**
 * Time-boxed GIMP install detection, and the pure decision that turns it
 * (plus the `editor` pin) into which built-in tool modules a boot registers.
 *
 * Filesystem-only — this never round-trips an editor, preserving the
 * boot-ordering invariant the MCP handshake depends on (`server.ts`'s
 * `loadModules()` → `connect()` → fire-and-forget warmup sequence).
 * `detectEditors()` only reports what it finds; it does not decide which
 * tool modules a boot sequence loads — that decision is
 * `resolveEditorRegistration` below.
 *
 * Photoshop is NOT probed here. The registration decision below registers
 * the Photoshop tool set unless the pin says otherwise (or the OS is Linux,
 * which Photoshop has no build for), so a
 * Photoshop presence check has nothing left to decide — a false negative
 * from a registry/filesystem probe could otherwise remove the Photoshop
 * tools for a machine that has it installed, for no benefit. Photoshop's own
 * connection still detects its install lazily on first use, exactly as it
 * did before GIMP support existed (`PhotoshopConnection`'s own detect seam).
 */

import { detectGimp, type GimpInstall, type DetectGimpOptions } from './gimp/detect.js';
import { photoCraftSwitch } from './photocraft/backend.js';
import { applyEditorEnvOverride, type EditorPin, type Settings } from '../core/settings.js';
import { TOOL_TIERS, isToolAllowedInEdition, type Tier } from '../core/tool-tiers.js';
import { SCRIPT_TOOL } from '../core/tool-activity.js';
import { EDITION } from '../edition.js';
import { Logger } from '../utils/logger.js';

const logger = new Logger('DetectEditors');

/**
 * `ps_*` names that never need Photoshop to run, so a boot without the Photoshop surface keeps them. Only an older
 * module's name for make_video, which renders a page in the app's own webview; tools named without an editor prefix
 * need no entry here.
 */
export const EDITOR_NEUTRAL_TOOLS: ReadonlySet<string> = new Set(['ps_make_video']);

/** Tools named without an editor prefix that still run only in Photoshop, today. */
export const PHOTOSHOP_ONLY_TOOLS: ReadonlySet<string> = new Set([SCRIPT_TOOL]);

/** Whether a downloaded module's tool registers on this boot: Photoshop's tools need the Photoshop surface unless editor-neutral. */
export function moduleToolFitsEditors(name: string, registerPhotoshop: boolean): boolean {
  if (registerPhotoshop || EDITOR_NEUTRAL_TOOLS.has(name)) return true;
  return !name.startsWith('ps_') && !PHOTOSHOP_ONLY_TOOLS.has(name);
}

/**
 * True when at least one `gimp_*` tool would actually register in the given
 * edition — computed from `TOOL_TIERS` + the tier/edition gate every other
 * built-in tool goes through (`isToolAllowedInEdition`). While the `gimp_*`
 * tools sit at tier `'dev'`,
 * this is `true` only in a `'dev'` edition build, and a `'community'`/`'pro'`
 * build filters every one of them out at `src/modules/gimp/index.ts`'s
 * registration step regardless of what boot decides here.
 */
function anyGimpToolAllowedInEdition(edition: Tier): boolean {
  return Object.keys(TOOL_TIERS).some(
    (name) => name.startsWith('gimp_') && isToolAllowedInEdition(name, edition)
  );
}

export interface DetectEditorsOptions {
  /** Time box in ms for the GIMP probe. Default 750. */
  budgetMs?: number;
  /** Injected GIMP detector (tests). Defaults to the real `detectGimp`. */
  detectGimp?: (opts?: DetectGimpOptions) => Promise<GimpInstall | null>;
}

export interface DetectEditorsResult {
  gimp: GimpInstall | null;
  timedOut: boolean;
}

/**
 * Detect a GIMP install, capped at a time box. On timeout, `timedOut` is
 * `true` and `gimp` stays at its not-found default rather than blocking the
 * caller further.
 */
export async function detectEditors(opts: DetectEditorsOptions = {}): Promise<DetectEditorsResult> {
  const budgetMs = opts.budgetMs ?? 750;
  const gimpDetector = opts.detectGimp ?? detectGimp;

  // A plain local, not a shared result object mutated from both the probe
  // and the timer: a naive shared-object version leaves the timer running
  // after the probe wins the race, and it goes on to flip `timedOut` on the
  // object the caller already received. Building the result once, after the
  // race is decided, makes that impossible.
  let gimp: GimpInstall | null = null;

  const gimpProbe = gimpDetector().then(
    (install) => {
      gimp = install;
    },
    () => {
      gimp = null;
    }
  );

  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), budgetMs);
  });

  const winner = await Promise.race([gimpProbe.then(() => 'settled' as const), timeout]);
  clearTimeout(timer!);

  return { gimp, timedOut: winner === 'timeout' };
}

/** Which built-in editor tool sets `EditmameiServer` should register. */
export interface EditorRegistrationDecision {
  registerPhotoshop: boolean;
  registerGimp: boolean;
  /** Whether PhotoCraft may load (see `photoCraftAllowed`). Absent counts as true. */
  registerPhotoCraft?: boolean;
  /** Handed to `GimpBackend` when `registerGimp` — `null` when pinned to 'gimp' but nothing was actually found. */
  gimpInstall: GimpInstall | null;
  /**
   * True only when pinned to 'gimp' AND `detectEditors()`'s probe hit its
   * time box rather than genuinely finding nothing — a rushed miss, not a
   * real one. `GimpBackend` uses this to give itself one unhurried
   * `detectGimp()` retry on first use instead of treating the time-boxed
   * `null` as permanent. Always `false` for 'auto'/'photoshop': neither pin
   * ever registers gimp_* with a `null` install, so there's nothing to retry.
   */
  gimpDetectionTimedOut: boolean;
  /**
   * The configured GIMP path (`EDITMAMEI_GIMP_PATH`, else settings `gimp_path`), when one is set:
   * `GimpBackend`'s post-timeout retry must look there too, not only in the standard install
   * locations. Set by `resolveBootEditors`; absent when nothing is configured.
   */
  gimpPathOverride?: string;
}

/**
 * Whether the `editor` pin lets PhotoCraft load: 'auto' and 'photocraft' do. `EDITMAMEI_PHOTOCRAFT`
 * overrides the pin: switched on by hand it loads, `off` leaves it out.
 */
export function photoCraftAllowed(
  pin: EditorPin,
  env: Record<string, string | undefined> = {}
): boolean {
  const byHand = photoCraftSwitch(env);
  if (byHand !== 'unset') return byHand === 'on';
  return pin === 'auto' || pin === 'photocraft';
}

/**
 * Turn a `detectEditors()` result plus the `editor` pin into the boot
 * decision `src/index.ts` hands `EditmameiServer`. Pure and synchronous —
 * `detectEditors` already did the only I/O this needs.
 *
 * The rule is deliberately asymmetric between the two editors:
 *
 *   - **Photoshop tools register unless the pin explicitly says 'gimp'** (or
 *     the OS has no Photoshop build; see `photoshopCanRun`).
 *     There is no Photoshop presence check feeding this decision (see the
 *     file doc comment) — a detection false negative can never remove the
 *     Photoshop surface a user may be relying on. The downloaded Pro module
 *     loads either way; on a boot without Photoshop its `ps_*` tools are
 *     dropped at registration (see `server.ts`'s `acceptTool`).
 *   - **GIMP tools register when a GIMP install was actually found, or when
 *     pinned to 'gimp'** (in which case they register even with nothing
 *     found — every `gimp_*` call then fails once with a clear
 *     `gimp_not_installed` error, an honest, actionable failure rather than
 *     a silently empty tool surface).
 *   - **Pin 'photoshop'** forces Photoshop-only, regardless of what GIMP
 *     detection found.
 *   - **Pin 'photocraft'** registers neither of the two.
 *   - **PhotoCraft** follows `photoCraftAllowed`, on the pin as it was set (not on what
 *     'auto' resolves to where Photoshop can't run).
 *
 * Both tool sets can be present at once (both register whenever GIMP is
 * found and the pin isn't 'gimp'); GIMP registering never excludes
 * Photoshop — only an explicit 'gimp' pin does that, or `photoshopCanRun`
 * below.
 *
 * `photoshopCanRun` is false on an OS Photoshop has no build for (Linux).
 * There, 'auto' resolves exactly as the 'gimp' pin does, so the boot never
 * registers a tool set that cannot work on the machine. An explicit
 * 'photoshop' pin still wins: it is the user's own instruction.
 *
 * `gimpToolsAllowed` (computed from `TOOL_TIERS` + the running `EDITION` —
 * `anyGimpToolAllowedInEdition` above, or an injected value in tests) guards
 * the 'gimp' pin against a build that would register the surface but ship
 * NONE of its tools (a build where every `gimp_*` tool sits at tier
 * 'dev'). Without this, pinning
 * 'gimp' on such a build leaves almost no tools registered at all —
 * Photoshop off (the pin says so) and GIMP filtered down to zero by the
 * edition gate. Falling back to `ps_*` with a logged warning is a real,
 * usable surface instead of a near-empty one; the pin is a request for
 * "prefer GIMP", not a demand to run with nothing.
 */
export function resolveEditorRegistration(
  detected: DetectEditorsResult,
  pin: EditorPin = 'auto',
  gimpToolsAllowed = true,
  photoshopCanRun = true,
  env: Record<string, string | undefined> = {}
): EditorRegistrationDecision {
  const registerPhotoCraft = photoCraftAllowed(pin, env);
  const effective: EditorPin = pin === 'auto' && !photoshopCanRun ? 'gimp' : pin;
  if (effective === 'gimp') {
    if (!gimpToolsAllowed) {
      logger.warn(
        'GIMP-only boot, but no gimp_* tool ships in this build — falling back to ' +
          'registering ps_* instead of leaving the tool surface almost empty.'
      );
      return {
        registerPhotoshop: true,
        registerGimp: false,
        registerPhotoCraft,
        gimpInstall: null,
        gimpDetectionTimedOut: false,
      };
    }
    return {
      registerPhotoshop: false,
      registerGimp: true,
      registerPhotoCraft,
      gimpInstall: detected.gimp,
      gimpDetectionTimedOut: detected.timedOut,
    };
  }
  if (effective === 'photocraft') {
    return {
      registerPhotoshop: false,
      registerGimp: false,
      registerPhotoCraft,
      gimpInstall: null,
      gimpDetectionTimedOut: false,
    };
  }
  if (effective === 'photoshop') {
    return {
      registerPhotoshop: true,
      registerGimp: false,
      registerPhotoCraft,
      gimpInstall: null,
      gimpDetectionTimedOut: false,
    };
  }
  const gimpFound = detected.gimp !== null;
  return {
    registerPhotoshop: true,
    registerGimp: gimpFound,
    registerPhotoCraft,
    gimpInstall: gimpFound ? detected.gimp : null,
    gimpDetectionTimedOut: false,
  };
}

export interface ResolveBootEditorsOptions {
  settings: Settings;
  /** Defaults to `process.env`. */
  env?: Record<string, string | undefined>;
  /** Injected for tests. Defaults to the real `detectEditors`. */
  detectEditorsFn?: typeof detectEditors;
  /** Defaults to `process.platform`. Photoshop has no Linux build. */
  platform?: typeof process.platform;
}

/**
 * The GIMP path the person configured: `EDITMAMEI_GIMP_PATH`, else the `gimp_path` setting. An empty
 * variable counts as unset, as it does in `detectGimp`, so the setting still applies.
 */
export function configuredGimpPath(
  settings: Pick<Settings, 'gimp_path'>,
  env: Record<string, string | undefined> = process.env
): string | undefined {
  return env.EDITMAMEI_GIMP_PATH || settings.gimp_path || undefined;
}

/**
 * The whole boot-time editor decision, in one testable, mostly-pure
 * function: applies the `EDITMAMEI_EDITOR` env override onto the loaded
 * settings, turns the configured GIMP path (`configuredGimpPath`) into
 * a `detectGimp` override, runs `detectEditors`, and folds the result
 * through `resolveEditorRegistration`. `src/index.ts` calls this directly
 * instead of inlining the wiring so the whole decision can be exercised with
 * an injected settings object, env, and detector.
 */
export async function resolveBootEditors(
  opts: ResolveBootEditorsOptions
): Promise<EditorRegistrationDecision> {
  const env = opts.env ?? process.env;
  const effectiveSettings = applyEditorEnvOverride(opts.settings, env);
  const gimpPathOverride = configuredGimpPath(effectiveSettings, env);
  const detectGimpOverride = gimpPathOverride
    ? (o?: DetectGimpOptions) =>
        detectGimp({ ...o, env: { ...(o?.env ?? env), EDITMAMEI_GIMP_PATH: gimpPathOverride } })
    : undefined;
  const detectEditorsFn = opts.detectEditorsFn ?? detectEditors;
  const gimpToolsAllowed = anyGimpToolAllowedInEdition(EDITION);
  // A build that can register no gimp_* tool ignores what detection finds, so don't spend the
  // detection time box on it before every boot's handshake.
  const detected = gimpToolsAllowed
    ? await detectEditorsFn({ detectGimp: detectGimpOverride })
    : { gimp: null, timedOut: false };
  const photoshopCanRun = (opts.platform ?? process.platform) !== 'linux';
  const decision = resolveEditorRegistration(
    detected,
    effectiveSettings.editor,
    gimpToolsAllowed,
    photoshopCanRun,
    env
  );
  return gimpPathOverride ? { ...decision, gimpPathOverride } : decision;
}
