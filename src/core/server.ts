import {
  ResourceNotFoundError,
  Server,
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  type ClientCapabilities,
  type Implementation,
  type ProtocolEra,
  type Transport,
} from '@modelcontextprotocol/server';
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { VERBS_INSTRUCTIONS } from '../verbs/instructions.js';
import { Logger } from '../utils/logger.js';
import { ToolRegistry, type ToolResult } from './tool-registry.js';
import { MCP_APPS_EXTENSION, PanelRegistry } from './panels.js';
import { TOOL_TIERS, tierOf } from './tool-tiers.js';
import { groupOf, GROUPS, type ToolGroup } from './tool-groups.js';
import { CAMERA_RAW_TOOL, RAW_DEVELOP_TOOL, VERB_SCRIPT_TOOL } from './tool-activity.js';
import { hasImageContent, withholdImages } from './preview-privacy.js';
import {
  knowsNewDesigns,
  LAYOUT_TOOL,
  namesNoDesign,
  NO_LAYOUTS,
  NO_NEW_DESIGNS,
  PLAN_TOOL,
  REMOTE_VERBS,
  remoteGuardFromEnv,
  remoteRefusal,
} from './remote-guard.js';
import { photoshopId, remoteDocuments } from './remote-documents.js';
import { NO_SCREEN_NOTE } from '../platform/no-screen.js';
import { FULL_NOTE } from '../platform/restart-notice.js';
import { apart, steadily, SWITCHED_BACK, wasSwitchedBack } from './steady-document.js';
import { EDITION } from '../edition.js';
import { VERSION } from '../version.js';
import { Session } from './session.js';
import {
  SessionLog,
  classifyError,
  computeResultBytes,
  NO_ERROR_TEXT_CLASS,
} from '../utils/session-log.js';
import {
  loadSettings,
  applyDesktopToggles,
  readOffline,
  readTeam,
  type Settings,
} from './settings.js';
import { takeDesktopOffer } from '../desktop/offer.js';
import {
  failedCallClass,
  itemsFromResult,
  nestedVia,
  refusedFields,
  verbCallFacts,
} from '../telemetry/activity.js';
import { noteRunExit } from '../telemetry/run-record.js';
import { clientSupportsForm, runConsentPrompt } from './consent.js';
import { approvalChannelFor, runWithCallApproval } from './call-approval.js';
import { budgetContextFor, runWithToolBudget } from '../utils/tool-budget-context.js';
import { runWithClientCapabilities } from './client-capabilities.js';
import { TelemetryClient } from '../telemetry/client.js';
import type { ModuleStatusInfo } from '../telemetry/events.js';
import { callFeatures } from '../telemetry/script-operations.js';
import { resolveInstallChannel } from '../install-channel.js';
import {
  checkForUpdateWithStatus,
  shouldCheckForUpdate,
  type UpdateInfo,
} from '../update/check.js';
import { previousSessionFailureCounts, relevantFixes } from '../update/session-fixes.js';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { GoSnippetClient, coreBinaryName, resolveCoreBinaryPath } from '../api/snippet-client.js';
import { coreMissingReason } from '../platform/core-binary.js';
import { isProEntitled } from '../license/entitlement.js';
import { createPingLicenseRefresher } from '../license/ping-refresh.js';
import { licenseAdvisory } from '../license/advisory.js';
import type { LicenseStoreOptions } from '../license/store.js';
import type { ProvisionOptions } from '../delivery/provision.js';
import { runScript } from '../utils/run-script.js';
import { toolErrorResult } from '../utils/tool-helpers.js';
import { Kernel } from '../kernel/kernel.js';
import { markRawOpened, clearPendingRawDevelop } from './raw-develop-state.js';
import { ceModule } from '../modules/ce/index.js';
import { hostDetectionRuntime } from '../detection/runtime.js';
import { ModuleLifecycle, classifyModuleOutcome } from '../kernel/module-lifecycle.js';
import { resolveRenderHelper } from '../platform/render-helper.js';
import { makeRenderHelperReady } from '../platform/render-deps.js';
import { unsupportedHostReason } from '../platform/host-platform.js';
import { gimpModule } from '../modules/gimp/index.js';
import { createPhotoCraftModule } from '../modules/photocraft/index.js';
import {
  createVerbsModule,
  surfaceModeFromEnv,
  VERBS_SURFACE_EXTRAS,
  type SurfaceMode,
  type VerbsModule,
} from '../verbs/module.js';
import { defaultEditorFromEnv, defaultEditorSetting } from '../verbs/router.js';
import { createTeamModule, teamSteps, type TeamDeps } from '../team/module.js';
import { coveringVerb, oldCall } from '../verbs/legacy.js';
import { FAMILIES, RENAMED_TOOLS, TOOL_FAMILIES } from '../verbs/catalog.js';
import {
  photoCraftConfigFromEnv,
  photoCraftSwitch,
  type PhotoCraftBackend,
} from '../backends/photocraft/backend.js';
import { GimpBackend, lateResultsNote } from '../backends/gimp/backend.js';
import { withLateNote } from '../tools/gimp-shared.js';
import {
  moduleToolFitsEditors,
  type EditorRegistrationDecision,
} from '../backends/detect-editors.js';
import { createDiagnosticsTools } from '../tools/diagnostics-tools.js';
import { createFolderTools } from '../tools/folder-tools.js';
import { RELIGHT_TOOL_NAME } from '../tools/relight-tools.js';
import type { EditmameiModule } from '../kernel/host-api.js';

/** Verbs that answer with a document of their own making, which a remote call may go on with. */
const MAKES_A_DOCUMENT = new Set(['open_photo', 'new_canvas', LAYOUT_TOOL, 'edit_set']);

/** Verbs that go on for as long as they are given: Desktop ends the engine of a call that runs over its time. */
const ENDED_BY_DESKTOP = new Set([LAYOUT_TOOL, 'batch', 'edit_set', 'make_font']);

/**
 * How long one of those may take for another device. The call itself has 150 s there, less what the look at Photoshop before it takes, and
 * the script that is running when the time is up still gets up to 30 s.
 */
const REMOTE_LONG_MS = 105_000;

/**
 * Desktop's word that the person stopped a call, with the call's id. A canceled request would get no answer, and Desktop has to know when
 * the call is over: until then it cannot tell whether the photos it had open are safe.
 */
const STOP_CALL = 'notifications/editmamei/stop';

/** How long a call that may go to several editors waits to learn which of them are installed. */
export const EDITOR_SEARCH_WAIT_MS = 5000;

/** What ps_list_capabilities says while tools that spend Adobe generative credits are off. */
export const ADOBE_CREDIT_TOOLS_OFF_NOTE =
  "Turned off by the person: tools that run Photoshop features costing Adobe generative AI credits (such as Relight). If they ask for one, say it's off and how to turn it on: in Claude Desktop, turn on 'Allow Adobe generative AI tools' in Editmamei's extension settings (if it's already on, switch it off and back on); anywhere else, run `editmamei config set automation.allow_adobe_generative_credits true`. Then restart the AI app.";

// Re-exported for tests + call sites that import the taxonomy from server.ts
// (its historical home) rather than reaching into kernel/module-lifecycle.ts.
export { classifyModuleOutcome };

// Module-scope so the LOG_SCRIPT_ON_ERROR warning fires at most once per
// process boot, no matter how many EditmameiServer instances get
// constructed. Exposed via __resetForTests so unit tests can re-arm it.
let logScriptOnErrorWarned = false;

function warnLogScriptOnErrorOnce(logger: Logger): void {
  if (logScriptOnErrorWarned) return;
  if (process.env.LOG_SCRIPT_ON_ERROR !== '1') return;
  logScriptOnErrorWarned = true;
  logger.warn(
    'LOG_SCRIPT_ON_ERROR=1 is set. Failing scripts will be dumped in full ' +
      'to stderr including any interpolated args (file paths, layer names, ' +
      'pasted code). Unset the env var before sharing terminal output.'
  );
}

/** Test-only — re-arm the one-shot warn so each test can verify it. @internal */
export function __resetLogScriptOnErrorWarnForTests(): void {
  logScriptOnErrorWarned = false;
}

/**
 * Hash a retry-detection key (tool name + args) so the raw args are never retained on the
 * server instance, logged, or emitted — only a SHA-256 digest survives past this call.
 * Returns null when `args` can't be serialized (e.g. a circular structure); the caller
 * treats that as "not a retry" rather than letting the whole onCall hook throw.
 */
function hashRetryKey(tool: string, args: unknown): string | null {
  try {
    const json = JSON.stringify({ tool, args });
    return createHash('sha256').update(json).digest('hex');
  } catch {
    return null;
  }
}

/**
 * First-run disclosure (see docs/privacy.md, "What you control"). The MCP server has no UI, so the
 * one place we can plainly state what Category-A telemetry collects + how to opt out is
 * stderr on the run that creates settings.json. Content-never guarantee stated up front.
 * Exported so a test can assert this stays word-for-word what docs/privacy.md's first-run
 * blockquote promises — the two are hand-maintained in separate files and have no other
 * mechanism keeping them in sync.
 */
export const FIRST_RUN_DISCLOSURE =
  'First run: Editmamei collects content-free usage telemetry (tool name, ' +
  'success, duration, bytes returned, version/edition/OS/PS-version, install channel, ' +
  'which AI client connected, Node/OS/architecture versions, and per-session counts like ' +
  'edits made and retries) to find what breaks. It also sends the names of editing features and ' +
  'tool options used, from fixed lists. It never sends image content, file paths, script text, or other ' +
  'free-form text. The only identifier is a random install ID. Opt out anytime: ' +
  '`editmamei config set telemetry.usage false` (or edit ~/.editmamei/settings.json), or ' +
  '`editmamei config set telemetry.features false` for feature names alone. Opt in to ' +
  'sanitized diagnostics (error messages, which can name a layer or repeat a value you ' +
  'passed): `editmamei config set telemetry.diagnostics true`.';

/**
 * Timeout for the background ps_version probe (resolveLiveVersionInBackground) —
 * deliberately short. This is a telemetry nicety piggybacking on an already-successful
 * tool call, and it rides the SAME FIFO script queue every other tool call goes
 * through (ScriptQueue in platform/script-queue.ts); left at the runners' 30s
 * DEFAULT_SCRIPT_TIMEOUT_MS default, a stuck probe would hold up the user's NEXT
 * command behind it for up to 30s. A normal pingState round trip takes ~1.2s; 3s
 * leaves generous headroom for a slow machine. Worst-case queue occupancy is this
 * value PLUS the runner's SIGTERM kill grace (killGraceMs, 2s — see run-child.ts)
 * before a timed-out probe actually releases the queue, and once more this value
 * when a busy Photoshop turns it away first: ~8s, not 3s — still a large
 * improvement over the 30s default. Abandoning the probe when Photoshop is
 * slow to answer is strictly better than making a real user wait on it — the
 * version just stays 'unknown' a while longer, which is honest, not wrong.
 */
export const BACKGROUND_VERSION_PROBE_TIMEOUT_MS = 3_000;

/** Error classes a failed pingState round trip may report as-is; see its catch in pingPhotoshop. */
const PING_ROUND_TRIP_CLASSES: ReadonlySet<string> = new Set([
  'timeout',
  'ps_busy',
  'ps_busy_after_timeout',
  'ps_full',
  'ps_no_screen',
  'ps_modal_blocking',
  'ps_not_running',
  'ps_general_error',
  'file_io',
]);

/** These say how Photoshop is doing, so they say every time that it has to be started again soon. */
const ASKS_HOW_IT_IS: ReadonlySet<string> = new Set(['status', 'ps_ping']);

/** In the text and in the data: some apps show a model only one of them. Status may have it in its text already. */
function withRestartNotice(result: ToolResult, notice: string): ToolResult {
  const said = result.content.some((c) => 'text' in c && c.text.includes(notice));
  return {
    ...result,
    content: said ? result.content : [...result.content, { type: 'text' as const, text: notice }],
    ...(result.structuredContent
      ? { structuredContent: { ...result.structuredContent, restart_photoshop: notice } }
      : {}),
  };
}

/** In the text and in the data, as above. */
function withSwitchedBack(result: ToolResult): ToolResult {
  return {
    ...result,
    content: [...result.content, { type: 'text' as const, text: SWITCHED_BACK }],
    ...(result.structuredContent
      ? { structuredContent: { ...result.structuredContent, switched_back: SWITCHED_BACK } }
      : {}),
  };
}

/** Where ps_ping's not-found answer points: how to set PHOTOSHOP_PATH. On `main`, so it tracks released docs. */
const PHOTOSHOP_PATH_DOCS_URL =
  'https://github.com/editmamei/editmamei/blob/main/docs/installation.md#optional-pin-a-specific-photoshop-install';

/**
 * Test seam for the boot-time update check wired up in the constructor — production never
 * passes either field and gets the real `shouldCheckForUpdate` / `checkForUpdateWithStatus`
 * (which is always false under vitest, so the check normally never runs in the test suite
 * at all). Lets a test force the check on and control its outcome without touching the
 * network or leaving every other server test to reckon with a real fetch.
 */
export interface EditmameiServerOptions {
  shouldCheckForUpdate?: typeof shouldCheckForUpdate;
  checkForUpdateWithStatus?: typeof checkForUpdateWithStatus;
  /**
   * Source of the `ps_ping` license advisory (see `buildLicenseAdvisoryNote`).
   * Production passes nothing and gets the real one; the default is inert under
   * the test runner because it reads `~/.editmamei`, and without that gate every
   * ping assertion in the suite would depend on the developer machine's own
   * license state. A test that wants the advisory injects one here.
   *
   * It takes the same argument the real one does, so an injected source can still
   * observe whether a background module update failed this session — that wiring
   * is the whole reason the flag exists and would otherwise be untestable.
   */
  licenseAdvisory?: (opts: { moduleUpdateFailed: boolean }) => string | null;
  /**
   * Where the module lifecycle reads the license record and the check-state
   * sidecar. Same hazard as `licenseAdvisory` above and the same cure: the stub
   * registration and the freshness poll both read `~/.editmamei`, so on a machine
   * that has ever activated Pro a lapsed record there would register Pro stubs
   * into any test that builds a server, and a test injecting a delivery
   * `fetchImpl` would write that machine's real sidecar and park its module poll.
   * Defaults to the real directory, which is what the host wants.
   */
  licenseStore?: LicenseStoreOptions;
  /**
   * Which editor tool sets to register, resolved by `index.ts`'s boot-time
   * `detectEditors()` + `resolveEditorRegistration()` BEFORE this constructor
   * runs — never resolved here, so constructing the server stays
   * filesystem/crypto-only, the same boot-ordering invariant `loadModules()`
   * keeps (nothing that talks to an editor runs before `server.connect()`;
   * `GimpBackend` itself starts its session lazily, on first `gimp_*` call,
   * so even registering it here touches no process). Omitted — the default
   * for every existing direct construction, including the whole pre-GIMP
   * test corpus — reproduces today's behaviour exactly: `ps_*` registers,
   * `gimp_*` does not.
   */
  editors?: EditorRegistrationDecision;
}

export class EditmameiServer {
  /**
   * The connected client's name and version: read from `initialize` on a 2025 connection,
   * taken from the first request's `_meta` on a 2026-07-28 one (see buildServer).
   */
  private clientInfo: () => Implementation | undefined = () => undefined;
  /** client_connected is a once-per-session event, whichever revision the client speaks. */
  private clientConnectedSent = false;
  /** The settings the consent prompt reads and writes, set in the constructor. */
  private consent: { settings: Settings; degraded: boolean } = {
    settings: {} as Settings,
    degraded: true,
  };
  private logger: Logger;
  private toolRegistry: ToolRegistry;
  /** Modules' MCP Apps panels (`HostApi.registerPanels`); served while a tool links to one. */
  private readonly panels = new PanelRegistry();
  /** The person turned off tools that spend Adobe generative credits; they aren't registered. */
  private adobeCreditToolsOff = false;
  private session: Session;
  private sessionLog: SessionLog;
  private telemetry: TelemetryClient;
  /** The call before this one, so Feature details can say what preceded a script. */
  private lastFeatureCall: { tool: string; success: boolean } | null = null;
  /** Resolved once in the constructor; see `EditmameiServerOptions.editors`. */
  private readonly editorOpts: EditorRegistrationDecision;
  /** Set only when `editorOpts.registerGimp` — the GIMP surface's session-owning backend. */
  private gimpBackend: GimpBackend | undefined;
  /** Set only when PhotoCraft is used (installed, or switched on): the MCP link to PhotoCraft. */
  private photoCraftBackend: PhotoCraftBackend | undefined;
  /** PhotoCraft is the only editor asked for and was not found: it is loaded to say so. */
  private photoCraftNotFound = false;
  /** Which tool surface this session shows: today's tools, the Engine 2 verbs, or both. */
  private readonly surfaceMode: SurfaceMode = surfaceModeFromEnv();
  /** The verbs module, when the surface includes verbs. */
  private verbsModule: VerbsModule | undefined;
  /** Last GIMP version this session has logged to the session-log meta line — avoids a redundant re-emit per gimp_* call. */
  private lastLoggedGimpVersion: string | undefined;
  /** The kernel — owns the registry, module loader, and invokeTool broker. Set in registerTools(). */
  private kernel!: Kernel;
  /**
   * Owns resolving/loading the Pro module, the module_status classification, and
   * the self-heal/freshness background tasks (see kernel/module-lifecycle.ts). Set
   * in registerTools(); `moduleSkipReason` below forwards its skip-reason state for
   * callers (and tests) that reached `this.moduleSkipReason` before the extraction.
   */
  private moduleLifecycle!: ModuleLifecycle;
  /**
   * Forwards to `this.moduleLifecycle.moduleSkipReason` — see ModuleLifecycle for
   * the full doc. Public only as a test seam (server-module-load.test.ts asserts
   * on it); `private` trips TS6133 under the build config since the S5 extraction
   * moved every production reader into ModuleLifecycle.
   * @internal
   */
  get moduleSkipReason(): 'corrupt' | 'incompatible' | null {
    return this.moduleLifecycle.moduleSkipReason;
  }
  /**
   * Latest known Photoshop version string, in the LIVE-queried format (e.g. `'27.8.0'`) —
   * the same value space `ps_ping`'s pingState round trip produces. `ps_ping` sets this
   * from its own live query; a session that never calls `ps_ping` gets it from
   * `resolveLiveVersionInBackground` instead, fired opportunistically the first time
   * some OTHER successful tool call proves Photoshop was genuinely reached (see the
   * `onCall` hook below) — without that, telemetry's `ps_version` would report
   * `'unknown'` for the whole session despite genuinely driving Photoshop.
   *
   * Never stamped from `PhotoshopConnection.getPhotoshopInfo()` OR `.getVersion()` —
   * both read the same pure disk/registry detection (on Windows: a release year or a
   * bare version parsed out of the install path), a DIFFERENT, incompatible value space
   * from the live one. `pingPhotoshop()`'s own build()-failure-but-alive degraded branch
   * is the one path that can otherwise leave `version` at `getVersion()`'s fallback
   * without a live pingState result to overwrite it — see `versionIsLive` there. If a
   * FUTURE change adds another way to resolve `version`, it must set an equivalent
   * "this came from a live query" flag before this field is stamped from it, or repeat
   * this exact bug. Mixing the two value spaces corrupts the ps_version-keyed rollups
   * downstream.
   */
  private psVersion: string | null = null;
  /**
   * Whether the most recent `ps_ping` call actually reached Photoshop — a telemetry-only
   * signal, orthogonal to the MCP response shape. `pingPhotoshop()` returns a normal
   * (non-`isError`) content payload on both the connected and not-connected paths (so the
   * user sees a helpful "not connected" message, not an alarming tool failure), which means
   * the registry's own success flag can't tell the two apart. Reset to `null` as the very
   * first thing every `pingPhotoshop()` call does, so an unexpected throw ahead of the
   * branch that would set it falls back to the registry's own (correctly-false) success
   * signal instead of reusing a stale value from a PRIOR ping.
   *
   * LOAD-BEARING ordering: the `onCall` hook below reads this field synchronously, in the
   * same microtask turn `pingPhotoshop()`'s return resolves — `ToolRegistry.execute()` has
   * no `await` between receiving the handler's result and invoking `onCall` in its
   * `finally` block. That is what makes a shared instance field safe as a side channel
   * between one `ps_ping` call and its own `onCall` invocation. Inserting an `await`
   * anywhere in that span would let a second, concurrent `ps_ping` call's assignment
   * interleave and be read by the first call's `onCall` instead of its own.
   */
  private lastPingReachedPs: boolean | null = null;
  /**
   * Why the last `ps_ping` did not reach Photoshop: the error class and message its
   * telemetry row and opt-in diagnostic carry. A not-connected ping is a normal result,
   * not an `isError`, so the registry has no error text to classify; without this every
   * unreachable ping read as `ps_not_running`, whether Photoshop was closed, not
   * installed, or running but refusing the connection. Set alongside
   * `lastPingReachedPs = false` and read by the same `onCall` hook, under the same
   * ordering constraint described there.
   */
  private lastPingFailure: { errorClass: string; message: string } | null = null;
  /**
   * SHA-256 hash of JSON(tool+args) of the immediately preceding tool call, for telemetry's
   * `retry` signal (RecordedCall.retry — mirrors SessionLog's own `lastCallKey`/
   * `retry_signal`, kept as a SEPARATE field rather than reused: this one stays in memory
   * and never leaves the process, while SessionLog's copy is built from sanitized args
   * destined for disk). Hashed, not raw, so the args themselves are never retained on the
   * instance between calls — see `hashRetryKey`.
   */
  private lastTelemetryCallKeyHash: string | null = null;
  /**
   * Photoshop's UI locale (`app.locale`), cached from the last successful `ps_ping` and
   * carried on every diagnostic thereafter — see `recordDiagnostic`'s `ps_locale` param.
   * null until the first successful ping (or on a host where the field is unavailable).
   */
  private lastPsLocale: string | null = null;
  /**
   * Active document's bit depth / color mode at the last `ps_ping` whose LIVE pingState
   * round trip actually ran, carried on every diagnostic thereafter. Unlike lastPsLocale,
   * this is overwritten (including back to null) by every ping whose round trip completed
   * — a ping that completed and found no document open means the previously cached document
   * really is gone (closed, or swapped for a different one), and reporting its stale
   * depth/mode on a later failure would describe a document that no longer exists. Only a
   * DEGRADED ping (the round trip itself did not run — see `pingStateObserved` in
   * `pingPhotoshop`) leaves an already-known value alone, since it has no live answer to
   * prefer over the cache.
   *
   * Also cleared on any of `pingPhotoshop`'s early returns that mean Photoshop itself is
   * UNREACHABLE (no install found, the "does not appear to be running" check, and the
   * "did not respond" response, which covers both the build()-failure-fallback ping and the
   * pingState round trip itself; all go through `markPingUnreachable`) — an unreachable Photoshop is direct evidence the cached document no longer
   * exists, same as a live round trip that finds none open. NOT cleared on a path that merely
   * means a signal was skipped (e.g. the disk-detected version fallback) without saying
   * anything about reachability.
   */
  private lastDocDepth: 8 | 16 | 32 | null = null;
  private lastDocMode: 'rgb' | 'cmyk' | 'lab' | 'grayscale' | 'other' | null = null;
  /**
   * One-shot latch for `resolveLiveVersionInBackground` — set only once we
   * actually commit to a round trip (Photoshop confirmed running RIGHT NOW),
   * and never cleared after that, whether the round trip succeeds or fails.
   * This is "at most one ROUND TRIP per session," not an in-flight lock and not
   * "at most one CHECK": a session where the one round trip fails leaves
   * psVersion at 'unknown' for the rest of the session, rather than re-firing a
   * fresh pingState round trip off every later successful tool call for as long
   * as Photoshop stays unreachable.
   *
   * Deliberately NOT set on a DECLINE (Photoshop not currently running) — that
   * path costs one cheap process check and never touches the script queue, so
   * it doesn't need the same one-shot budget as a real attempt. Latching on
   * decline would mean: Photoshop quits, a local-only tool call declines the
   * probe and (if latched here) permanently spends the session's only shot,
   * then the user reopens Photoshop and works for an hour without ever calling
   * ps_ping — ps_version stays 'unknown' for a session that genuinely drove
   * Photoshop the whole time. See resolveLiveVersionInBackground for the full
   * shape: callers that pass the initial guard together converge on a
   * check-and-set at the commit point, so exactly one round trip runs.
   */
  private liveVersionResolutionAttempted = false;
  /** A newer published version, if the boot-time check found one. Surfaced on ps_ping. */
  private updateInfo: UpdateInfo | null = null;
  /**
   * The in-flight boot-time check. `ps_ping` awaits this so the skill-mandated
   * FIRST ping of a session renders the notice instead of racing the network fetch
   * and silently losing (the pre-2026-08 shape: fire-and-forget assignment, first
   * ping reads null, notice only ever appears on a LATER ping most sessions never
   * make). `checkForUpdateWithStatus` self-caps at 4s and never rejects, and the
   * constructor's own `.catch` is a second line of defense (e.g. against a test-injected
   * override that does), so this await is bounded and throw-free; settled by the second
   * ping, so it costs nothing after.
   */
  private updateCheck: Promise<void> | null = null;
  /**
   * One-shot latch: the relay-shaped notice renders on the first ping that has an
   * update to report; later pings fall back to the passive one-liner so a session
   * that pings repeatedly isn't re-instructed to interrupt the user every time.
   */
  private updateNoticeShown = false;
  /**
   * `privacy.send_previews_to_llm`, read fresh from settings.json whenever a result carries an
   * image (so `editmamei config set` takes effect without a restart). A field so tests can
   * replace it without touching the real settings file.
   */
  private previewsAllowed: () => boolean = () =>
    (this.remoteGuard?.previews ?? true) && loadSettings().settings.privacy.send_previews_to_llm;
  /** Set in an engine that serves calls from another device: what those may never do is refused here. */
  private readonly remoteGuard = remoteGuardFromEnv(process.env, remoteDocuments());
  // The host/community Go snippet core seam — the CE go-core binary, used by the
  // CE module's tools, by the Pro module's composite client as the fallback for
  // the community snippets its handlers build, and by the server's own pingState
  // read (pingPhotoshop).
  private snippetClient = new GoSnippetClient();
  /**
   * Fires the self-gating license staleness refresh on every ps_ping.
   * Long-lived Claude Desktop hosts can cross the staleness line (and
   * eventually the grace cliff) without ever restarting to hit the boot
   * refresh. Outbound traffic is bounded twice: refreshIfStale's cache
   * age gate (fresh → local no-op) and the trigger's own attempt throttle
   * (PING_REFRESH_MIN_INTERVAL_MS, covering the persistent-failure case).
   * Fire-and-forget, so it adds zero latency to the ping, and a hard no-op
   * under the test runner.
   */
  private readonly refreshLicenseOnPing = createPingLicenseRefresher();

  /**
   * Set once a background Pro-module task reports a failed update this session.
   * Feeds the license advisory — a module that could not be updated is one of the
   * three things worth telling a license holder about.
   */
  private moduleUpdateFailed = false;

  /** Source of the license advisory text; see EditmameiServerOptions. */
  private readonly licenseAdvisorySource: (opts: { moduleUpdateFailed: boolean }) => string | null;
  /** Store location for the module lifecycle's license reads; see EditmameiServerOptions. */
  private readonly licenseStoreOptions: LicenseStoreOptions;

  /**
   * Whether this session has already delivered the license advisory. Once is the
   * point: the reader pays for every token of it, and an advisory repeated on
   * every ping is one the model learns to skip past.
   */
  private licenseAdvisoryShown = false;

  constructor(opts: EditmameiServerOptions = {}) {
    this.licenseStoreOptions = opts.licenseStore ?? {};
    // Reproduces today's behaviour exactly when omitted — see the option's own doc comment.
    this.editorOpts = opts.editors ?? {
      registerPhotoshop: true,
      registerGimp: false,
      gimpInstall: null,
      gimpDetectionTimedOut: false,
    };
    if (this.editorOpts.registerGimp) {
      this.gimpBackend = new GimpBackend(this.editorOpts.gimpInstall, {
        gimpDetectionTimedOut: this.editorOpts.gimpDetectionTimedOut,
        gimpPath: this.editorOpts.gimpPathOverride,
      });
    }
    this.logger = new Logger('EditmameiServer');
    this.session = new Session();

    // Session-level NDJSON tool-call log at ~/.editmamei/sessions/<id>.ndjson.
    // The registry's onCall hook fires after every dispatch; the log writes
    // are fire-and-forget so telemetry can never break a tool call.
    this.sessionLog = new SessionLog(this.session.getSessionId());
    this.logger.info(`Session ${this.session.getSessionId()} → ${this.sessionLog.path}`);

    // Telemetry client (content-free, consent-gated, fire-and-forget). loadSettings mints
    // the install_id on first run (salted random, never derived from PII, but stable —
    // pseudonymous, not anonymous) and never throws; the client is inert in the dev edition
    // and under the test runner, so this is a no-op outside CE/Pro builds.
    const { settings, created, degraded } = loadSettings();
    // In Claude Desktop (no terminal for `editmamei config`), the .mcpb manifest's toggles
    // arrive as env vars. A no-op on the npm / CLI path.
    const effectiveSettings = applyDesktopToggles(settings, process.env, { persist: !degraded });
    this.telemetry = new TelemetryClient({
      settings: effectiveSettings,
      getPsVersion: () => this.psVersion,
      // Runtime entitlement, NOT the build edition: the shipped host is always
      // EDITION='community' and Pro is a downloaded module, so without this every
      // event mis-reports 'community'. isProEntitled() is a cached read, correct here
      // (maybeActivateFromEnv already ran in index.ts) and stable for the session.
      edition: isProEntitled() ? 'pro' : 'community',
      channel: resolveInstallChannel(),
      // Read at start() time (a getter), after loadModules() has settled proModule +
      // moduleSkipReason. Null for a pure-CE install → no module_status event.
      getModuleStatus: () => this.computeModuleStatus(),
    });
    if (created) this.logger.info(FIRST_RUN_DISCLOSURE);

    // Boot-time update check (opt-out via settings.update_check; never under the test
    // runner). One anonymous, content-free GET to the npm registry, fire-and-forget — the
    // result rides ps_ping (an MCP server's stderr never reaches the user, a tool
    // result does). checkForUpdate is fail-silent, so this never throws and never blocks boot.
    const shouldCheckForUpdateFn = opts.shouldCheckForUpdate ?? shouldCheckForUpdate;
    const checkForUpdateWithStatusFn = opts.checkForUpdateWithStatus ?? checkForUpdateWithStatus;
    if (shouldCheckForUpdateFn(effectiveSettings.update_check)) {
      this.updateCheck = checkForUpdateWithStatusFn()
        .then((result) => {
          this.updateInfo = result.info;
          // setBehindLatest only on a CONFIRMED status — 'newer' -> true, 'current' -> false.
          // 'failed' calls neither, so the field stays omitted (never resolved this session)
          // rather than sending a false 'false' for a check that never actually ran.
          if (result.status === 'newer') this.telemetry.setBehindLatest(true);
          else if (result.status === 'current') this.telemetry.setBehindLatest(false);
        })
        .catch(() => undefined);
    }

    // LOG_SCRIPT_ON_ERROR=1 dumps fully-interpolated ExtendScript on every
    // failed call, including any string args (file paths, layer names,
    // freeform text). Surface the privacy implication once per process
    // (NOT per server instance — tests + hosts that re-instantiate would
    // otherwise spam stderr). Pre-Bundle-H this warning lived only in a
    // code comment inside platform/connection.ts and never reached users
    // who enabled the flag.
    warnLogScriptOnErrorOnce(this.logger);

    this.adobeCreditToolsOff = !effectiveSettings.automation.allow_adobe_generative_credits;
    this.toolRegistry = new ToolRegistry({
      // A gimp_* call that waited out an earlier, still-running operation says how that one ended.
      decorate: (tool, result) =>
        tool.startsWith('gimp_') && this.gimpBackend
          ? withLateNote(result, lateResultsNote(this.gimpBackend.takeLateResults()))
          : result,
      // Tools that spend Adobe generative credits aren't offered at all while the person has
      // them turned off (automation.allow_adobe_generative_credits).
      exclude: (def) =>
        this.adobeCreditToolsOff &&
        (def.spendsAdobeCredits === true || def.tool.name === RELIGHT_TOOL_NAME),
      onCall: (entry) => {
        // Opportunistic ps_version resolution (see the field doc above): once some
        // OTHER successful tool call has proven the connection genuinely reached
        // Photoshop AT SOME POINT, offer the one-shot background live-version probe
        // a chance to fire. hasReachedPhotoshop() is sticky (stays true even after
        // Photoshop later quits), so it alone does NOT guarantee the probe can't
        // launch Photoshop — resolveLiveVersionInBackground closes that with its own
        // isCurrentlyRunning() check immediately before touching the connection. The
        // gate here is what keeps a tool call that never touched Photoshop at all
        // (ps_list_capabilities, template listing) from being the thing that offers
        // the FIRST chance to probe. Excludes ps_ping: its handler reports success
        // even when it never reached Photoshop (see lastPingReachedPs above), so its
        // own success flag can't be trusted the way every other tool's can — ps_ping
        // resolves psVersion itself, from the same live query, only on the
        // genuinely-connected path.
        if (entry.success && entry.tool !== 'ps_ping' && this.psVersion === null) {
          if (this.session.getConnection().hasReachedPhotoshop()) {
            this.resolveLiveVersionInBackground();
          }
        }
        // Session-log meta line gains gimp_version once a GIMP session has
        // reached readiness — mirrors the ps_version wiring above, but reads
        // straight off the backend rather than needing its own probe: any
        // successful gimp_* call already proves the session started.
        // `lastLoggedGimpVersion` keeps this to one setGimpVersion call per
        // distinct version rather than one per gimp_* success.
        if (entry.success && entry.tool.startsWith('gimp_') && this.gimpBackend?.gimpVersion) {
          const version = this.gimpBackend.gimpVersion;
          if (version !== this.lastLoggedGimpVersion) {
            this.lastLoggedGimpVersion = version;
            void this.sessionLog.setGimpVersion(version);
          }
        }
        // Computed once per call and threaded through to both consumers below. Both would
        // otherwise walk the same content blocks independently, over what can be a
        // hundreds-of-KB result, on every single tool call.
        const resultBytes = computeResultBytes(entry.result);
        // A verb's own refusal carries a fixed code, which names the failure better than its
        // message text; a verb call also names the editor it ran in. The local log and telemetry
        // both class a failure from it, so the two name the same failure the same way.
        const verb = verbCallFacts(entry.tool, entry.result);
        // Local NDJSON evidence log — fire-and-forget. `append` builds its retry key with a
        // bare JSON.stringify, so args that cannot serialize (a cycle, a throwing getter)
        // would reject. Real MCP args are JSON.parse output and cannot be either, but this
        // runs on EVERY call and an unhandled rejection is fatal to the process, so the
        // evidence log is never allowed to take down a tool call it only observes.
        void this.sessionLog
          .append(
            {
              tool: entry.tool,
              args: entry.args,
              success: entry.success,
              duration_ms: entry.duration_ms,
              ...(entry.error ? { error: entry.error } : {}),
            },
            entry.result,
            resultBytes,
            entry.success
              ? undefined
              : (failedCallClass(verb, classifyError(entry.error)) ?? undefined)
          )
          .catch((err) => {
            this.logger.debug(`session log append failed: ${String(err)}`);
          });
        // Tee the same call into content-free telemetry (Category A, opt-out). Failures
        // additionally feed an opt-in Category-B diagnostic (sanitized message). Both are
        // gated/inert inside the client; nothing here can throw into the tool-call path.
        // ps_ping's registry-level success is not the right signal for telemetry — see
        // lastPingReachedPs above — so it can DOWNGRADE entry.success to false here.
        // Deliberately never upgrades: if the handler genuinely threw AFTER already
        // setting lastPingReachedPs = true (entry.success false, field stale-true), the
        // real failure must still win — telemetry success only overrides true → false,
        // never false → true.
        const telemetrySuccess =
          entry.tool === 'ps_ping' && this.lastPingReachedPs === false ? false : entry.success;
        // A downgraded ping carries no error to classify — the handler returned
        // a normal "not connected" payload, so entry.error is undefined and
        // classifyError gives null. Recording that verbatim writes a failure row
        // with no class, and the aggregate schema folds a null class to '' — the
        // value it uses to mean success. The row then says a call failed for no
        // reason anybody can name.
        //
        // Only the ping downgrade may claim ps_not_running: it is the one path
        // that knows Photoshop did not answer. Any other classless failure —
        // reachable if a handler ever returns isError with no text block — gets
        // NO_ERROR_TEXT_CLASS, the SAME sentinel SessionLog.append() falls back
        // to for the local NDJSON, so a diagnostics bundle (built from the local
        // log) and a telemetry dashboard (built from this call) agree on one
        // class for the same event instead of naming it two different things.
        // What must never happen again is null on a failure, so the ternary has
        // no branch that produces one.
        const isPingDowngrade =
          entry.tool === 'ps_ping' && !telemetrySuccess && entry.error === undefined;
        const pingFailure = isPingDowngrade ? this.lastPingFailure : null;
        const errorClass = telemetrySuccess
          ? classifyError(entry.error)
          : (failedCallClass(verb, classifyError(entry.error)) ??
            (isPingDowngrade
              ? (pingFailure?.errorClass ?? 'ps_not_running')
              : NO_ERROR_TEXT_CLASS));
        // Retry signal: same tool + deep-equal args as the IMMEDIATELY preceding call. Hashed
        // (never the raw args themselves — nothing about args is retained, logged, or
        // emitted). A hash failure (unserializable args, e.g. a circular structure) degrades
        // to "not a retry" rather than aborting this hook; the stored hash is left untouched
        // so the NEXT call still compares against the last successfully hashed key.
        //
        // KNOWN BIAS, orchestrated sessions: the wrappers (`ps_sequence`, `ps_batch`)
        // dispatch their steps through this same hook, so the stream compared here is
        // interleaved. A wrapper's own entry arrives AFTER its inner steps, meaning it is
        // compared against its last step rather than against the previous wrapper — two
        // identical back-to-back sequences therefore both read as "not a retry". The signal
        // is directional for orchestrated work, not exact; read it that way.
        //
        // "Deep-equal" is by serialization, so it is key-order sensitive: a client that
        // emits the same arguments in a different property order reads as a fresh call.
        // That under-counts rather than over-counts, which is the safe direction here.
        const telemetryCallKeyHash = hashRetryKey(entry.tool, entry.args);
        const isTelemetryRetry =
          telemetryCallKeyHash !== null && telemetryCallKeyHash === this.lastTelemetryCallKeyHash;
        if (telemetryCallKeyHash !== null) this.lastTelemetryCallKeyHash = telemetryCallKeyHash;
        const items = itemsFromResult(entry.tool, entry.result);
        // A verb's inner call says which verb it ran under, so the server counts the client's
        // call once; a call refused over its fields names them (schema names only).
        const via = this.kernel.isNestedCall()
          ? nestedVia(this.kernel.clientCallInProgress() ?? 'other')
          : undefined;
        const fields = telemetrySuccess
          ? undefined
          : refusedFields(errorClass, entry.result, (name) => this.isDeclaredField(name));
        this.telemetry.recordCall({
          tool: entry.tool,
          success: telemetrySuccess,
          duration_ms: entry.duration_ms,
          error_class: errorClass,
          result_bytes: resultBytes,
          ...(items !== undefined ? { items } : {}),
          retry: isTelemetryRetry,
          nested: this.kernel.isNestedCall(),
          ...(verb.editor ? { editor: verb.editor } : {}),
          ...(via !== undefined ? { via } : {}),
          ...(fields !== undefined ? { fields } : {}),
        });
        // Gate on the signal telemetry actually recorded, not the registry's raw
        // flag. Keying these two branches off different notions of failure is
        // what let the unclassified row through in the first place.
        if (!telemetrySuccess) {
          this.telemetry.recordDiagnostic({
            tool: entry.tool,
            error_class: errorClass ?? NO_ERROR_TEXT_CLASS,
            // `||`, not `??`: a handler can return an isError result whose text
            // block is the empty string, which `??` would pass through and
            // leave the failure just as unnamed as a missing one.
            error_message:
              entry.error ||
              (isPingDowngrade
                ? (pingFailure?.message ?? 'ps_ping did not reach Photoshop')
                : 'tool reported failure with no message'),
            ...(this.lastPsLocale !== null ? { ps_locale: this.lastPsLocale } : {}),
            ...(this.lastDocDepth !== null ? { doc_depth: this.lastDocDepth } : {}),
            ...(this.lastDocMode !== null ? { doc_mode: this.lastDocMode } : {}),
          });
        }
        const previousCall = this.lastFeatureCall;
        this.lastFeatureCall = { tool: entry.tool, success: telemetrySuccess };
        this.telemetry.recordFeatures(() =>
          callFeatures(
            entry.tool,
            this.toolRegistry.get(entry.tool)?.tool.inputSchema,
            entry.args,
            previousCall
          )
        );
      },
    });

    // A lazy getter for the MCP client identity: it is known before any tool call fires
    // (`initialize` on a 2025 connection, the call's own `_meta` on 2026-07-28), so by the
    // time the first `append` triggers meta-line emission the client name + version are there.
    this.sessionLog.setMcpClientGetter(() => this.clientInfo() ?? null);
    // What the consent prompt reads and writes, asked once a 2025 client completes its
    // handshake (buildServer).
    this.consent = { settings: effectiveSettings, degraded: degraded === true };

    // Inert under the test runner unless a test injects one — the real advisory
    // reads ~/.editmamei, and a suite whose ping output depended on the developer's
    // own license would pass or fail by machine. Mirrors how refreshIfStale and
    // ensureEntitledModuleFresh already gate their own real-world reads.
    this.licenseAdvisorySource =
      opts.licenseAdvisory ??
      ((advisoryOpts) => {
        if (process.env.VITEST !== undefined || process.env.NODE_ENV === 'test') return null;
        return licenseAdvisory(advisoryOpts);
      });

    const ours = remoteDocuments();
    if (ours) {
      ours.photoshop = async () => {
        const connection = this.session.getConnection();
        if (!(await connection.ensureDetected().catch(() => null))) return { state: 'absent' };
        // A busy computer can be too slow to say. That is not "closed", which would forget every open photo.
        for (let n = 0; n < 3; n++) {
          const ids = await connection.processIds();
          if (ids)
            return ids.length ? { state: 'running', ids: ids.map(String) } : { state: 'closed' };
        }
        throw new Error('This computer did not say whether Photoshop runs. Try again in a moment.');
      };
    }

    this.registerTools();
  }

  /** A search for the editors outlasted a call's wait and still runs: later calls don't wait for it. */
  private editorSearchSlow = false;

  /**
   * Whether an editor whose tools are registered is known not to be on this computer. Photoshop's
   * register without a check, and GIMP's do on Linux or when pinned (`resolveEditorRegistration`);
   * PhotoCraft's do only when it is the one editor asked for.
   */
  private isEditorMissing(editor: string): boolean {
    if (editor === 'photoshop') return this.session.getConnection().isKnownMissing();
    if (editor === 'gimp') return this.gimpBackend?.knownMissing ?? false;
    if (editor === 'photocraft')
      return this.photoCraftNotFound && !this.photoCraftBackend?.connected;
    return false;
  }

  /** Whether a call to `tool` may be sent to this editor unasked: it is here, and it can run the tool (and the op) now. */
  private canRunIn(editor: string, tool: string, op?: string): boolean {
    const here = this.verbsModule?.engine()?.router.here();
    if (!here?.some((e) => e === editor)) return false;
    if (this.verbsModule!.available(editor, tool, op)) return true;
    // A module's own tool says in its schema which editors it builds in.
    const editors = this.toolRegistry.get(tool)?.tool.inputSchema.properties?.editor as
      { enum?: unknown } | undefined;
    return !this.verbsModule!.registered.has(tool) && Array.isArray(editors?.enum)
      ? editors.enum.includes(editor)
      : false;
  }

  /** The search for the editors has ended, or has taken so long that a call should not wait for it. */
  private async lookedForEditors(): Promise<void> {
    if (this.editorSearchSlow) return;
    const search = Promise.allSettled([
      this.editorOpts.registerPhotoshop ? this.session.getConnection().searched() : undefined,
      this.gimpBackend?.prepare(),
    ]).then(() => {
      this.editorSearchSlow = false;
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const enough = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        this.editorSearchSlow = true;
        resolve();
      }, EDITOR_SEARCH_WAIT_MS);
    });
    await Promise.race([search, enough]);
    clearTimeout(timer);
  }

  /**
   * The license advisory suffix for a `ps_ping` response — a leading space plus the
   * advisory, or an empty string when there is nothing to say or it has already
   * been said this session.
   *
   * Silent for a Community user and for a healthy Pro user, so the common case
   * pays nothing at all. Never an error: `pingPhotoshop` deliberately answers with
   * a normal content payload on every path, connected or not, and shaping this as
   * a failure would bury the one thing we want relayed under an alarm about a ping
   * that actually worked.
   *
   * Returns a `stamp()` alongside the text rather than latching here. The advisory
   * is computed early in the ping but the response is built hundreds of lines
   * later, down any of several branches — latching at computation would spend the
   * session's one chance to speak on a ping that then threw on its way to a reply,
   * and the user would never see it. `stamp()` is called as each branch builds its
   * text, so the latch tracks delivery rather than intent.
   */
  private buildLicenseAdvisoryNote(): { note: string; stamp: () => void } {
    if (this.licenseAdvisoryShown) return { note: '', stamp: () => {} };
    const text = this.licenseAdvisorySource({ moduleUpdateFailed: this.moduleUpdateFailed });
    if (!text) return { note: '', stamp: () => {} };
    return {
      note: ' ' + text,
      stamp: () => {
        this.licenseAdvisoryShown = true;
      },
    };
  }

  private registerTools() {
    // ps_ping only registers when the ps_* set does (GIMP-only sessions get
    // gimp_ping, a real twin, instead — see gimp-core-tools.ts). The shared
    // meta tools below (ps_list_capabilities, and report_problem further
    // down) register in EVERY matrix outcome — see the decision recorded in
    // detect-editors.ts's resolveEditorRegistration doc comment.
    if (this.editorOpts.registerPhotoshop)
      this.toolRegistry.register('ps_ping', {
        tool: {
          name: 'ps_ping',
          description:
            'Test connection to Photoshop and report session-start discovery signals. Read-only and idempotent. Call this once at the start of a session to confirm liveness before invoking any other tool. **If the user has given you an open-ended editing task, ALSO call `ps_overview` after this** — it returns the workflow contract + capabilities map + verification primitives so you can plan well. Returns `version` (folds the removed get-version tool), `custom_action_sets` (count of Action Sets loaded in the Photoshop Actions palette — non-zero means recorded workflows exist; if action tools are available in this build they will appear in `tools/list`), and `open_documents` (names of documents already open in Photoshop, so the LLM can see which document to target).',
          inputSchema: {
            type: 'object',
            properties: {},
          },
          outputSchema: {
            type: 'object',
            properties: {
              connected: { type: 'boolean' },
              message: { type: 'string' },
              restart_photoshop: {
                type: 'string',
                description: 'Set when Photoshop has to be started again: what to tell the person.',
              },
              version: { type: 'string' },
              custom_action_sets: { type: 'number' },
              open_documents: { type: 'array', items: { type: 'string' } },
              degraded: {
                type: 'array',
                items: { type: 'string' },
                description:
                  'List of optional discovery signals that could not be gathered (e.g. "pingState" if the go-core snippet builder itself failed to produce the in-PS state script — a broken/missing local install, unrelated to whether Photoshop is reachable; liveness falls back to a cheap ping probe in that case). Empty when all signals were collected cleanly. Returned defaults for any degraded field cannot be trusted as ground truth.',
              },
              update_available: {
                type: ['object', 'null'],
                description:
                  'Set when a newer Editmamei version is published, else null: { current, latest, channel (npm/mcpb/dev), how_to_update, fixed_tools (tools whose recorded failures the newer version fixes) }. The relay instruction rides the ping TEXT on the first ping — see notify_user. Anonymous npm-registry check at boot; opt out with `editmamei config set update_check false`.',
                properties: {
                  current: { type: 'string' },
                  latest: { type: 'string' },
                  channel: { type: 'string' },
                  how_to_update: { type: 'string' },
                  fixed_tools: { type: 'array', items: { type: 'string' } },
                },
              },
              notify_user: {
                type: 'boolean',
                description:
                  'True on the one ping whose text carries the update notice — relay that notice to the user before continuing. False on later pings and when no update is available.',
              },
            },
          },
          annotations: {
            title: 'Ping Photoshop',
            readOnlyHint: true,
            idempotentHint: true,
          },
        },
        handler: async () => await this.pingPhotoshop(),
      });

    // ps_list_capabilities — a read-only, LIVE map of the whole tool
    // surface organized by capability group (each group's purpose + the tools
    // registered in it, for this build/edition). Complements ps_overview
    // ("how to work") and tools/list (full schemas): a compact "what exists"
    // index to re-orient mid-session, especially in clients that defer tool
    // schemas via search. Host-level meta-tool, registered ad-hoc like ping.
    this.toolRegistry.register('ps_list_capabilities', {
      tool: {
        name: 'ps_list_capabilities',
        description:
          'Live map of every tool this MCP exposes, grouped by capability — each group is a one-line purpose plus the tool names in it. Read-only and cheap. Reach for it to re-orient mid-session (what exists, what to reach for) when the overview brief has scrolled out of context, or to learn which tool names to look up. ps_overview tells you HOW to combine tools; this tells you WHAT exists, currently; tools/list has the full schema for any one you pick.',
        inputSchema: { type: 'object', properties: {} },
        outputSchema: {
          type: 'object',
          properties: {
            tool_count: { type: 'number' },
            group_count: { type: 'number' },
            groups: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  label: { type: 'string' },
                  purpose: { type: 'string' },
                  tools: { type: 'array', items: { type: 'string' } },
                },
              },
            },
            adobe_credit_tools_off: {
              type: 'string',
              description:
                'Present when the person turned off tools that spend Adobe generative credits (such as Relight): what to tell them and how to turn them back on.',
            },
          },
        },
        annotations: {
          title: 'List Capabilities',
          readOnlyHint: true,
          idempotentHint: true,
        },
      },
      handler: async () => this.listCapabilities(),
    });

    // The old dedicated version-check tool was removed on 2026-05-31 —
    // `ps_ping` already returns the version string.

    // Feature tools are owned by modules and loaded through the kernel.
    // The kernel contains no tools — only the registry, the loader, and the
    // invokeTool broker. The CE module
    // is the free built-in tool set, loaded synchronously here. The Pro module
    // is a DOWNLOADED module: dynamically imported in `loadModules()` (from
    // start()), never statically linked into the host bundle.
    // Module-lifecycle: resolving where the Pro module loads from, the load
    // itself, module_status classification, and the self-heal/freshness
    // background tasks all live in ModuleLifecycle (kernel/module-lifecycle.ts).
    // resolveProModule() must run BEFORE the Kernel is constructed — its
    // resolveModuleSnippet closure below needs the resolved location's binDir —
    // so the Kernel is threaded into the lifecycle afterwards via setKernel().
    // A boot without the Photoshop surface (pinned to 'gimp', or Linux) still loads
    // the Pro module for its gimp_* tools; its ps_* tools, and their lapsed-license
    // stubs, are dropped here because nothing on this machine could run them, except
    // the editor-neutral ones (EDITOR_NEUTRAL_TOOLS).
    // A tier-'none' name is excluded from every edition; an older downloaded module may
    // still register removed tools, or a renamed tool under its old name (RENAMED_TOOLS),
    // so they are dropped here rather than exposed or failing the module load.
    const acceptTool = (name: string): boolean =>
      !Object.hasOwn(RENAMED_TOOLS, name) &&
      TOOL_TIERS[name] !== 'none' &&
      moduleToolFitsEditors(name, this.editorOpts.registerPhotoshop);
    this.moduleLifecycle = new ModuleLifecycle({
      toolRegistry: this.toolRegistry,
      logger: this.logger,
      licenseStore: this.licenseStoreOptions,
      acceptTool,
      assertToolsClassified: () => this.assertToolsClassified(),
      classifyTool: (name) => this.classifyTool(name),
      onModuleUpdate: (outcome) => {
        if (outcome === 'failed') this.moduleUpdateFailed = true;
        this.telemetry.setModuleUpdate(outcome);
      },
    });
    const proModule = this.moduleLifecycle.resolveProModule();
    this.kernel = new Kernel({
      registry: this.toolRegistry,
      connection: this.session.getConnection(),
      snippet: this.snippetClient,
      // The host's local-vision ONNX runtime, handed to downloaded modules as
      // `HostApi.detection` so their detectors reuse the host's configured
      // onnxruntime-web + CE weights instead of resolving from their relocated
      // bundle.
      detection: hostDetectionRuntime(),
      // Handed to modules as `HostApi.gimp` — undefined unless this boot's
      // matrix decided to register the GIMP surface (`gimpModule` is the
      // only module that reads it).
      gimp: this.gimpBackend,
      acceptTool,
      panels: this.panels,
      renderHelper: () => resolveRenderHelper(),
      renderHelperReady: makeRenderHelperReady(
        () => resolveRenderHelper(),
        () => !readOffline()
      ),
      // A module that declares its own go-core snippets (the Pro module) is
      // built by its OWN binary; the kernel composes that with the host binary
      // for the community snippets its handlers also build. The Pro binary
      // (resolved alongside the module location) carries only Pro JSX, so the
      // two arms genuinely diverge: Pro snippets → Pro binary, community
      // snippets → host binary. A module with no own snippets (CE) — or no
      // resolved Pro module — uses the host/community client directly.
      resolveModuleSnippet: (manifest) =>
        manifest.goCoreSnippets && manifest.goCoreSnippets.length > 0 && proModule
          ? new GoSnippetClient({ binaryPath: join(proModule.binDir, coreBinaryName()) })
          : null,
      sessionId: this.session.getSessionId(),
      logger: this.logger,
      // Answered once the verbs module exists (it is built after the kernel).
      verbTarget: async (verb, args) => this.verbsModule?.target(verb, args),
      verbHistorySpan: async (document) => this.verbsModule?.historySpan(document),
      verbAvailable: (editor, verb, op) =>
        (this.remoteGuard?.runs(verb, op) ?? true) &&
        (this.verbsModule?.available(editor, verb, op) ?? false),
      askedChecks: (document) => this.verbsModule?.askedChecks(document) ?? [],
      teamSettings: () => readTeam(),
    });
    this.moduleLifecycle.setKernel(this.kernel);
    // The registration matrix (see resolveEditorRegistration): ceModule loads
    // when ps_* should register, gimpModule when gimp_* should — either,
    // both, or (the "neither detected" fallback) ceModule alone. Neither only
    // when the pin names PhotoCraft, which then loads even where it isn't found:
    // an empty surface could not say what is missing.
    const team: TeamDeps = {
      read: () => readTeam(),
      usable: (editor, tool, op) => this.canRunIn(editor, tool, op),
      photoEditor: () => defaultEditorSetting(),
      editorFixed: () => defaultEditorFromEnv() !== undefined || this.remoteGuard !== undefined,
    };
    // First, so what the person set comes last in an answer.
    const builtins: EditmameiModule[] = [createTeamModule(team)];
    if (this.editorOpts.registerPhotoshop) builtins.push(ceModule);
    if (this.editorOpts.registerGimp) builtins.push(gimpModule);
    // PhotoCraft: loaded when the decision allows it (photoCraftAllowed) and it is installed, or
    // EDITMAMEI_PHOTOCRAFT switches it on.
    const allowsPhotoCraft = this.editorOpts.registerPhotoCraft ?? true;
    let photoCraft = allowsPhotoCraft ? photoCraftConfigFromEnv() : null;
    // With neither other editor loading, PhotoCraft was asked for by name: when it isn't found it
    // still loads, so that status and every call say so.
    const alone =
      allowsPhotoCraft && !this.editorOpts.registerPhotoshop && !this.editorOpts.registerGimp;
    if (!photoCraft && alone && photoCraftSwitch(process.env) === 'unset') {
      this.logger.warn('PhotoCraft was not found on this computer, and no other editor may load.');
      this.photoCraftNotFound = true;
      photoCraft = photoCraftConfigFromEnv({ ...process.env, EDITMAMEI_PHOTOCRAFT: 'auto' });
    }
    if (!photoCraft && !this.editorOpts.registerPhotoshop && !this.editorOpts.registerGimp) {
      this.logger.warn(
        'No editor is loaded: the `editor` setting allows only PhotoCraft, and EDITMAMEI_PHOTOCRAFT=off leaves it out. Change one of the two.'
      );
    }
    if (photoCraft) {
      this.logger.info(`PhotoCraft: ${photoCraft.mode}, ${photoCraft.cli}`);
      const m = createPhotoCraftModule(photoCraft);
      this.photoCraftBackend = m.backend;
      builtins.push(m);
    }
    // Engine 2 verbs (src/verbs): the default surface; EDITMAMEI_SURFACE=tools opts out in a
    // development build only. Loaded last so the editor tools whose schemas the generated verbs
    // reuse are registered first.
    if (this.surfaceMode !== 'tools') {
      this.verbsModule = createVerbsModule({
        spec: (name) => this.toolRegistry.get(name)?.tool,
        ops: this.kernel.ops,
        onScriptWork: (editor) => this.recordVerbScriptWork(editor),
        missing: (editor) => this.isEditorMissing(editor),
        lookedForEditors: () => this.lookedForEditors(),
        whySilent: async (editor) =>
          editor === 'photoshop' ? this.session.getConnection().whySilent() : undefined,
        previewsAllowed: () => this.previewsAllowed(),
        strictCritic: () => readTeam().photo_critic === 'strict',
        teamSettingsFollowed: () => this.kernel.teamSettingsFollowed(),
        stepsTeam: () => teamSteps(team),
        // Only what tools/list shows, so the guide never describes a tool the surface hides.
        served: (name) => this.advertisedTools().find((t) => t.name === name),
      });
      builtins.push(this.verbsModule);
    }
    this.kernel.loadBuiltins(builtins);
    this.assertToolsClassified();

    // report_problem normally rides in via ceModule (createDiagnosticsTools,
    // part of ceFactories) — when Photoshop isn't registering (a GIMP-only
    // session), re-add it directly so problem reporting stays available.
    // It's editor-agnostic (does not touch Photoshop) and this factory is a
    // pure closure over (connection, snippetClient) — safe to call outside
    // the kernel/module path. If ceModule DID load, this is skipped, since
    // createDiagnosticsTools already registered it once.
    if (!this.editorOpts.registerPhotoshop) {
      const diagnosticsDefs = createDiagnosticsTools(
        this.session.getConnection(),
        this.snippetClient
      ).filter((def) => def.tool.name === 'report_problem');
      this.toolRegistry.registerAll(diagnosticsDefs);
      // list_folder rides in via ceFactories too, and touches no editor.
      this.toolRegistry.registerAll(createFolderTools());
    }

    this.logger.info(`Registered ${this.toolRegistry.count()} tools (edition: ${EDITION})`);
  }

  // resolveProModule, loadModules, computeModuleStatus, reprovisionIfModuleSkipped,
  // and ensureEntitledModuleFresh now live in ModuleLifecycle
  // (src/kernel/module-lifecycle.ts). The wrapper methods below keep the same
  // names so start()'s boot-order sequence and existing tests that reach through
  // the server instance (`server.loadModules()`, `server.moduleSkipReason`, etc.)
  // are unaffected.
  /**
   * @internal exposed for tests so they can register the Pro surface without
   * booting the stdio transport. Delegates to `ModuleLifecycle.loadModules` — see
   * there for the ABI gate / rollback nets and the filesystem-only boot-ordering
   * contract this must keep (awaited in start() BEFORE the transport connects).
   *
   * Runs on every boot, with or without the Photoshop surface: the kernel's
   * `acceptTool` filter (see registerTools) keeps a module's `ps_*` tools out of
   * a boot that has no Photoshop.
   */
  async loadModules(): Promise<void> {
    return this.moduleLifecycle.loadModules();
  }

  /**
   * Boot-time Pro-module outcome for the `module_status` telemetry event. Delegates
   * to `ModuleLifecycle.computeModuleStatus` — see there for the taxonomy. Read at
   * telemetry `start()` time (a getter), after `loadModules()` has settled.
   */
  private computeModuleStatus(): ModuleStatusInfo | null {
    return this.moduleLifecycle.computeModuleStatus();
  }

  /**
   * Background self-heal (v0.22.1) — delegates to
   * `ModuleLifecycle.reprovisionIfModuleSkipped`. MUST run only AFTER the transport
   * connects (the v0.20.0 no-network-before-connect invariant) and stay
   * fire-and-forget in start() — see there.
   */
  private async reprovisionIfModuleSkipped(
    delivery: Pick<ProvisionOptions, 'config' | 'fetchImpl' | 'signingKeys' | 'sleep'> = {}
  ): Promise<void> {
    return this.moduleLifecycle.reprovisionIfModuleSkipped(delivery);
  }

  /**
   * Background Pro-module freshness check (the .mcpb auto-update-gap fix) —
   * delegates to `ModuleLifecycle.ensureEntitledModuleFresh`. Same post-connect,
   * fire-and-forget boot-ordering contract as the self-heal above; mutually
   * exclusive with it on `moduleSkipReason`.
   */
  private async ensureEntitledModuleFresh(
    delivery: Pick<ProvisionOptions, 'config' | 'fetchImpl' | 'signingKeys' | 'sleep'> = {}
  ): Promise<void> {
    return this.moduleLifecycle.ensureEntitledModuleFresh(delivery);
  }

  /**
   * THE single source of the classification rule: a tool name must appear in
   * BOTH src/core/tool-tiers.ts (which EDITION it ships in) AND
   * src/core/tool-groups.ts (which capability group presents it). Throws when
   * the name is unclassified (`tierOf`/`groupOf` each throw on an unknown
   * name). Exposed to `ModuleLifecycle` via `ModuleLifecycleDeps.classifyTool`
   * so the Pro dynamic-load path's per-tool forward-compat probe (`loadModules`,
   * Net 2b) checks a single name against the exact same rule `assertToolsClassified`
   * below checks the whole registry against, rather than a second copy drifting.
   */
  private classifyTool(name: string): void {
    tierOf(name);
    groupOf(name);
  }

  /**
   * Every registered tool must be classified (see `classifyTool`) — surface a
   * startup-time error so a newly-added tool that was never tiered or grouped
   * fails fast rather than slipping into the wrong build bundle (or landing
   * ungroupable) silently. Run after each load phase (CE at construction, Pro
   * after dynamic load).
   */
  private assertToolsClassified(): void {
    for (const tool of this.toolRegistry.list()) {
      this.classifyTool(tool.name);
    }
  }

  // ---- Capability map ----

  /**
   * ps_list_capabilities handler — a read-only, LIVE map of the tool
   * surface grouped by capability (each group's purpose + the tool names
   * registered in it, for this build/edition). Groups with no registered tools
   * are omitted. Pure read; no Photoshop, no filesystem, no state.
   */
  private listCapabilities(): ToolResult {
    const registered = this.toolRegistry.list();
    const toolsByGroup = new Map<ToolGroup, string[]>();
    for (const tool of registered) {
      const g = groupOf(tool.name);
      const arr = toolsByGroup.get(g) ?? [];
      arr.push(tool.name);
      toolsByGroup.set(g, arr);
    }
    const groups = (Object.keys(GROUPS) as ToolGroup[])
      .map((id) => ({
        id,
        label: GROUPS[id].label,
        purpose: GROUPS[id].purpose,
        tools: (toolsByGroup.get(id) ?? []).sort(),
      }))
      .filter((g) => g.tools.length > 0);
    const text =
      `Editmamei exposes ${registered.length} tools across ${groups.length} capability groups. ` +
      `This is the live map of WHAT exists; ps_overview is HOW to combine them, and ` +
      `tools/list has the full schema for any one tool.\n\n` +
      groups
        .map((g) => `${g.label} (${g.tools.length}) — ${g.purpose}\n  ${g.tools.join(', ')}`)
        .join('\n') +
      (this.adobeCreditToolsOff ? `\n\n${ADOBE_CREDIT_TOOLS_OFF_NOTE}` : '');
    return {
      content: [{ type: 'text' as const, text }],
      structuredContent: {
        tool_count: registered.length,
        group_count: groups.length,
        groups,
        ...(this.adobeCreditToolsOff
          ? { adobe_credit_tools_off: ADOBE_CREDIT_TOOLS_OFF_NOTE }
          : {}),
      },
    };
  }

  /**
   * The MCP server for one connection, made by serveStdio once the client's first message
   * names its protocol revision: `legacy` for a 2025 `initialize`, `modern` for 2026-07-28's
   * per-request `_meta`. A client that probes with `server/discover` and then falls back to
   * `initialize` gets a second one, and the probe's is closed; so nothing here ends the
   * session (that is serve()'s, on the transport). @internal — exercised directly by tests.
   */
  private buildServer(era: ProtocolEra): Server {
    // MCP Apps panels (src/core/panels.ts): announced, and their resource methods answered,
    // only when a registered tool links to one, so a surface without panels is unchanged.
    const panelled = this.panels.linked(this.toolRegistry.list()).length > 0;
    const server = new Server(
      {
        name: 'editmamei',
        // Sourced from src/version.ts (hand-synced with package.json), so clients log the
        // version actually running.
        version: VERSION,
      },
      {
        capabilities: panelled
          ? { tools: {}, resources: {}, extensions: { [MCP_APPS_EXTENSION]: {} } }
          : { tools: {} },
        // The verbs surface tells the AI the names changed and how to find the new ones.
        ...(this.surfaceMode === 'verbs' ? { instructions: VERBS_INSTRUCTIONS } : {}),
      }
    );

    if (panelled) {
      server.setRequestHandler('resources/list', async (_request, ctx) => {
        if (era === 'modern') this.noteModernClient(ctx.mcpReq.envelope);
        return { resources: this.panels.resources(this.toolRegistry.list()) };
      });
      server.setRequestHandler('resources/templates/list', async () => ({ resourceTemplates: [] }));
      server.setRequestHandler('resources/read', async (request, ctx) => {
        if (era === 'modern') this.noteModernClient(ctx.mcpReq.envelope);
        const read = this.panels.read(request.params.uri, this.toolRegistry.list());
        if (read === null) {
          throw new ResourceNotFoundError(request.params.uri.slice(0, 200), 'Resource not found');
        }
        return read;
      });
    }

    if (era === 'legacy') {
      this.clientInfo = () => server.getClientVersion();
      // client_connected (Category A telemetry) on a 2025 connection: `oninitialized` fires
      // from the `notifications/initialized` handler the SDK's Server constructor wires up for
      // itself, so it is in place before any message can arrive. If the client never completes
      // the handshake, this never fires: no event is the intended behavior.
      server.oninitialized = () => {
        const info = server.getClientVersion();
        const caps = server.getClientCapabilities();
        if (!this.recordClientConnected(info, caps)) return;
        // The Feature details question, asked through elicitation. Only on a 2025 connection: in
        // 2026-07-28 a server asks nothing outside a call, so such a session leaves it for a later
        // one. Not awaited: no tool call waits on a person answering. Never rejects.
        void runConsentPrompt({
          settings: this.consent.settings,
          degraded: this.consent.degraded,
          telemetryActive: this.telemetry.isActive(),
          supportsForm: clientSupportsForm(caps?.elicitation),
          elicit: (params, options) => server.elicitInput(params, options),
          report: (outcome) =>
            this.telemetry.recordConsentResult({ clientName: info?.name, ...outcome }),
        });
      };
    }

    server.setRequestHandler('tools/list', async (_request, ctx) => {
      if (era === 'modern') this.noteModernClient(ctx.mcpReq.envelope);
      this.logger.debug('Reporting the registered tool surface');
      return { tools: this.kernel.advertise(this.advertisedTools()) };
    });

    const running = new Map<unknown, { stopped: boolean }>();
    if (this.remoteGuard) {
      server.fallbackNotificationHandler = async ({ method, params }) => {
        const call = method === STOP_CALL ? running.get(params?.requestId) : undefined;
        if (call) call.stopped = true;
      };
    }

    server.setRequestHandler('tools/call', async (request, ctx) => {
      if (era === 'modern') this.noteModernClient(ctx.mcpReq.envelope);
      this.logger.debug(`Received a call for ${request.params.name}`);
      const args = (request.params.arguments as Record<string, unknown>) || {};
      // A tool that spends something outside Editmamei asks the person first (call-approval.ts).
      // 2025 asks while the call is open; 2026-07-28 sends the question back as input_required.
      const channel = approvalChannelFor(era, {
        envelope: ctx.mcpReq.envelope as Record<string, unknown> | undefined,
        inputResponses: ctx.mcpReq.inputResponses,
        clientCapabilities: era === 'legacy' ? server.getClientCapabilities() : undefined,
        elicitInput: (params, options) => server.elicitInput(params, options),
        requestId: ctx.mcpReq.id,
        signal: ctx.mcpReq.signal,
      });
      const callerCaps =
        era === 'legacy'
          ? server.getClientCapabilities()
          : ((ctx.mcpReq.envelope as Record<string, unknown> | undefined)?.[
              CLIENT_CAPABILITIES_META_KEY
            ] as ClientCapabilities | undefined);
      const state = { stopped: false };
      running.set(ctx.mcpReq.id, state);
      const { result, inputRequired } = await runWithCallApproval(
        channel,
        request.params.name,
        () =>
          runWithClientCapabilities(callerCaps, () =>
            this.handleToolCall(request.params.name, args, () => state.stopped)
          )
      ).finally(() => running.delete(ctx.mcpReq.id));
      if (inputRequired) return inputRequired;
      // Through the connection's protocol codec, as the SDK asks of a low-level handler.
      const outputSchema = this.kernel.outputSchemaFor(request.params.name);
      return server.projectCallToolResult(
        result,
        outputSchema as Record<string, unknown> | undefined
      );
    });

    return server;
  }

  /**
   * A 2026-07-28 client has no `initialize`: it states its name, version and capabilities in
   * every request's `_meta`. The first request that carries them stands in for the handshake
   * (client identity for the session log, and client_connected). Called on 2026-07-28 connections
   * only: the SDK validates the envelope there, while on a 2025 connection reserved `_meta` keys are
   * passed through unchecked, and the client's identity is the one `initialize` stated.
   */
  private noteModernClient(envelope: Record<string, unknown> | undefined): void {
    if (envelope === undefined || this.clientConnectedSent) return;
    const info = envelope[CLIENT_INFO_META_KEY] as Implementation | undefined;
    const caps = envelope[CLIENT_CAPABILITIES_META_KEY] as ClientCapabilities | undefined;
    if (info === undefined && caps === undefined) return;
    this.clientInfo = () => info;
    this.recordClientConnected(info, caps);
  }

  /**
   * Once-latch: nothing stops a non-conforming client sending a second
   * `notifications/initialized`, and recordClientConnected does not force its own flush, so a
   * repeat would silently queue a duplicate event. client_connected is once per session.
   * Returns whether this call was the one that recorded it.
   */
  private recordClientConnected(
    info: Implementation | undefined,
    caps: ClientCapabilities | undefined
  ): boolean {
    if (this.clientConnectedSent) return false;
    this.clientConnectedSent = true;
    this.telemetry.recordClientConnected({
      clientName: info?.name,
      clientVersion: info?.version,
      // `!= null`, not `!== undefined`: an explicit `null` capability is a client saying
      // "I don't have this," the same as omitting it entirely — not a declaration.
      capSampling: caps?.sampling != null,
      capElicitation: caps?.elicitation != null,
      capRoots: caps?.roots != null,
    });
    return true;
  }

  /**
   * The tools/call dispatch wrapper, factored out of setupHandlers so it can be
   * tested without a transport. It is the DoS guard: a thrown handler
   * (or an unknown tool name, which the registry throws on) is converted into a
   * clean `{ isError: true }` result instead of propagating out and tearing down
   * the long-lived stdio server. @internal — exercised directly by server tests.
   */
  /**
   * The tools tools/list shows. On the verbs surface: the verbs and the raw escape hatches only;
   * the per-editor tools stay registered because the verbs run them.
   */
  private advertisedTools(): ReturnType<ToolRegistry['list']> {
    const guard = this.remoteGuard;
    const all = this.toolRegistry.list().filter((t) => !guard || guard.offers(t.name));
    if (this.surfaceMode !== 'verbs' || !this.verbsModule) return all;
    const verbs = this.verbsModule.registered;
    // A per-editor tool is hidden only when the verb that replaces it is registered here; one no
    // verb covers yet stays listed rather than vanishing.
    return all
      .filter((t) => {
        if (verbs.has(t.name) || VERBS_SURFACE_EXTRAS.has(t.name)) return true;
        const replacement = coveringVerb(t.name);
        return !replacement || !verbs.has(replacement);
      })
      .map((t) => {
        // A tool served under its own name carries its family as a verb does.
        if (!Object.hasOwn(TOOL_FAMILIES, t.name)) return t;
        const family = TOOL_FAMILIES[t.name];
        return {
          ...t,
          _meta: {
            ...(t._meta ?? {}),
            'editmamei/family': family,
            'editmamei/family_title': FAMILIES[family].title,
          },
        };
      });
  }

  private async handleToolCall(
    name: string,
    args: Record<string, unknown>,
    stopped: () => boolean = () => false
  ): Promise<ToolResult> {
    // First, so nothing below runs for a call that may never come from another device.
    const barred = this.remoteGuard?.problem(name, args);
    if (barred !== undefined) return remoteRefusal(barred);
    const layout = this.remoteGuard !== undefined && name === LAYOUT_TOOL;
    if (layout && !this.toolRegistry.get(name)) return remoteRefusal(NO_LAYOUTS);
    if (
      remoteDocuments() &&
      namesNoDesign(name, args) &&
      // A tool that only explains why it cannot run has no op here, and the general plan answers instead.
      this.verbsModule?.available('photoshop', 'plan_edit', 'plan') !== false &&
      !knowsNewDesigns(this.toolRegistry.get(PLAN_TOOL)?.tool)
    )
      return remoteRefusal(NO_NEW_DESIGNS);
    // On the verbs surface a client's own call to an old per-editor name is refused with the verb
    // to call. Steps inside run_steps, and the verbs' own calls, never come through here. Only
    // when that verb is registered in this session: otherwise the old name still runs, so no
    // workflow is left with nothing to call. A renamed tool's old name is refused on any surface
    // once the new name is registered (module loading drops the old name, see acceptTool).
    const replacement = coveringVerb(name);
    const renamedTo = Object.hasOwn(RENAMED_TOOLS, name) ? RENAMED_TOOLS[name] : undefined;
    if (
      (this.surfaceMode === 'verbs' &&
        this.verbsModule &&
        replacement &&
        this.verbsModule.registered.has(replacement)) ||
      (renamedTo && this.toolRegistry.get(renamedTo))
    ) {
      const props = this.toolRegistry.get(name)?.tool.inputSchema.properties as
        Record<string, { enum?: unknown[] }> | undefined;
      const decision = oldCall(name, args, props);
      if (!decision.run) {
        const refused: ToolResult = {
          content: [{ type: 'text', text: decision.message }],
          isError: true,
          structuredContent: {
            code: 'renamed',
            message: decision.message,
            ...(decision.suggested_call ? { suggested_call: decision.suggested_call } : {}),
          },
        };
        this.recordRefusedOldCall(name, args, refused, decision.message);
        return refused;
      }
    }
    try {
      const connection = this.session.getConnection();
      const scriptsBefore = connection.scriptsRun();
      const call = () => this.kernel.callTool(name, args);
      // What is cut off there stays half done, and in PhotoCraft every open photo closes with it.
      const run =
        this.remoteGuard && ENDED_BY_DESKTOP.has(name)
          ? () => runWithToolBudget({ ...budgetContextFor(name, REMOTE_LONG_MS), stopped }, call)
          : call;
      const ours = remoteDocuments();
      let result = await steadily(async () => {
        const answer = await run();
        return wasSwitchedBack() ? withSwitchedBack(answer) : answer;
      });
      if (ours && !result.isError && MAKES_A_DOCUMENT.has(name)) {
        const made = result.structuredContent as Record<string, unknown> | undefined;
        const id = photoshopId(made?.document);
        if (id !== undefined && made?.already_open !== true) {
          await ours.add(id);
          result = { ...result, structuredContent: { ...made, run: ours.run } };
        }
      }
      if (this.remoteGuard && (ours || REMOTE_VERBS[name]?.ownFolder))
        result = this.remoteGuard.withoutPaths(result);
      // Update session activity
      this.session.updateActivity();
      this.trackRawDevelopState(name, result);
      if (!result.isError && connection.scriptsRun() > scriptsBefore) {
        const asked = ASKS_HOW_IT_IS.has(name);
        if (asked) await connection.askHowFull();
        const notice = connection.restartNotice(asked);
        if (notice) result = withRestartNotice(result, notice);
      }
      if (hasImageContent(result) && !this.previewsAllowed()) return withholdImages(result);
      return result;
    } catch (error) {
      this.logger.error(`Tool execution failed: ${name}`, error);
      const failed = toolErrorResult('Error', error);
      return this.remoteGuard && (remoteDocuments() || REMOTE_VERBS[name]?.ownFolder)
        ? this.remoteGuard.withoutPaths(failed)
        : failed;
    }
  }

  /**
   * Whether some registered tool's schema declares a top-level field of this name: the only field
   * names a refused call's usage event may carry (any other is sent as `other`).
   */
  private isDeclaredField(name: string): boolean {
    for (const tool of this.toolRegistry.list()) {
      const properties = (tool.inputSchema as { properties?: Record<string, unknown> } | undefined)
        ?.properties;
      if (properties && Object.prototype.hasOwnProperty.call(properties, name)) return true;
    }
    return false;
  }

  /**
   * A changing Photoshop verb call made only of direct scripts reaches no ps_ tool, so no inner
   * usage event records its work. Record one, nested like the inner calls a verb usually makes,
   * under a fixed name: edits_ok and the editor reached then count it like any other edit.
   */
  private recordVerbScriptWork(editor: string): void {
    if (editor !== 'photoshop') return;
    try {
      const via = nestedVia(this.kernel.clientCallInProgress() ?? 'other');
      this.telemetry.recordCall({
        tool: VERB_SCRIPT_TOOL,
        success: true,
        duration_ms: 0,
        error_class: null,
        retry: false,
        nested: true,
        ...(via !== undefined ? { via } : {}),
      });
    } catch (err) {
      this.logger.debug(`verb script telemetry failed: ${String(err)}`);
    }
  }

  /**
   * A refused old-name call never reaches the registry, so its onCall hook doesn't see it. Record
   * it here, under the old name with error class `renamed` (transition step A1), so the session
   * log and telemetry show who is still calling old names, and which ones.
   */
  private recordRefusedOldCall(
    name: string,
    args: Record<string, unknown>,
    result: ToolResult,
    message: string
  ): void {
    const resultBytes = computeResultBytes(result);
    void this.sessionLog
      .append(
        { tool: name, args, success: false, duration_ms: 0, error: message },
        result,
        resultBytes
      )
      .catch((err) => this.logger.debug(`session log append failed: ${String(err)}`));
    this.telemetry.recordCall({
      tool: name,
      success: false,
      duration_ms: 0,
      error_class: 'renamed',
      result_bytes: resultBytes,
      retry: false,
      nested: false,
    });
  }

  /**
   * Maintain the one-slot "raw opened, no develop pass yet" flag off the
   * dispatch stream (see raw-develop-state.ts). Lives here rather than in the
   * onCall observer so it has synchronous access to the registry: the flag is
   * only ever set when a camera-raw develop tool is actually registered, so a
   * session without one never sees advisories about a tool it can't call.
   */
  private trackRawDevelopState(name: string, result: ToolResult): void {
    if (result.isError) return;
    if (name === 'ps_open_document') {
      const sc = result.structuredContent as { is_raw_source?: unknown } | undefined;
      if (sc?.is_raw_source === true && this.toolRegistry.get(CAMERA_RAW_TOOL)) {
        const opened = sc as { document_name?: unknown; file_path?: unknown };
        markRawOpened(String(opened.document_name ?? ''), String(opened.file_path ?? ''));
      } else {
        // The active document changed to a non-raw one — one slot, so any
        // pending flag now refers to a document that is no longer active.
        clearPendingRawDevelop();
      }
    } else if (name === RAW_DEVELOP_TOOL) {
      // ps_develop_raw develops the FILE before opening it, so a raw the model
      // opened earlier is now developed and the advisory would otherwise send
      // it into a redundant Camera Raw pass on exactly the workflow this tool
      // provides. Only an actual open counts: mode='read' just inspects the
      // sidecar and develops nothing.
      const sc = result.structuredContent as { opened?: unknown } | undefined;
      if (sc?.opened === true) clearPendingRawDevelop();
    } else if (name === CAMERA_RAW_TOOL || name === 'ps_close_document') {
      clearPendingRawDevelop();
    }
  }

  /**
   * One-shot, fire-and-forget live-version resolution for sessions that drive
   * Photoshop without ever calling `ps_ping`. Reuses the exact same `pingState`
   * round trip `ps_ping` itself uses, so the resolved value lands in the SAME
   * live-queried format (`'27.8.0'`) — never the disk-detected install record.
   *
   * Ordering is deliberate and load-bearing:
   *
   * 1. `snippetClient.build('pingState')` runs FIRST. It's a pure function of
   *    (binary, name, params) with no Photoshop dependency, so it's safe ahead
   *    of the liveness check — and `GoSnippetClient` memoizes it in-process, so
   *    every call after the session's first pays a Map lookup, not a subprocess
   *    spawn. Building first — rather than between the check and the act —
   *    shrinks the check-then-act window below to promise plumbing only.
   * 2. `isCurrentlyRunning()` — a direct, non-launching process check — runs
   *    immediately before the round trip. `hasReachedPhotoshop()` (checked by
   *    the `onCall` caller before this method is even invoked) is STICKY and
   *    never resets, so it stays true long after Photoshop quits; without this
   *    second, live check here, a probe firing after the user closed Photoshop
   *    would fall into `executeScript`'s `ensureRunning()` and silently
   *    relaunch it. This NARROWS that window rather than closing it: if
   *    Photoshop quits between the check passing and `executeScript` running,
   *    `ensureRunning()` can still launch it. Closing it outright would mean a
   *    never-launch mode threaded through `executeScript`, which no caller has
   *    needed yet. A `false` here is a DECLINE, not a failed attempt — see
   *    below.
   * 3. `liveVersionResolutionAttempted` is set ONLY once we commit to the round
   *    trip (step 2 passed) — never on a decline. A decline costs one cheap
   *    process check and never touches the script queue, so it doesn't spend
   *    the one-shot budget: the NEXT successful tool call, whenever Photoshop
   *    is next confirmed running, gets its own chance. Latching on a mere
   *    decline would strand a session that quits-then-reopens Photoshop at
   *    `ps_version: 'unknown'` even after an hour of genuine, un-pinged use —
   *    exactly the corruption this mechanism exists to prevent. See the field
   *    doc for the full scenario.
   *
   * Concurrency: the latch is set inside the async body, not synchronously at
   * the top, so several tool calls whose `onCall` fires in the same short
   * window can all pass the initial guard at line 1. They converge on the
   * check-and-set in step 3, which has no `await` between the read and the
   * write — so exactly one wins and the rest return without touching the
   * script queue. Each write to `psVersion` is separately guarded by its own
   * `=== null` check, so even a losing caller cannot install a mixed or stale
   * value.
   *
   * Best-effort throughout: any failure (including a decline) just leaves the
   * session at the honest `'unknown'` placeholder rather than a guessed value.
   */
  private resolveLiveVersionInBackground(): void {
    if (this.liveVersionResolutionAttempted || this.psVersion !== null) return;
    void apart(async () => {
      try {
        const connection = this.session.getConnection();
        const snippet = await this.snippetClient.build('pingState');
        if (!(await connection.isCurrentlyRunning())) return; // decline — latch NOT spent
        // Re-check after the two awaits above, against the same pair of conditions as the
        // entry guard: another probe may have committed, or a concurrent ps_ping may have
        // resolved the version outright (it sets psVersion without touching this latch),
        // in which case there is nothing left to go and fetch. This check and the
        // assignment below have no await between them, so exactly one caller can win the
        // latch no matter how many reach this point.
        if (this.liveVersionResolutionAttempted || this.psVersion !== null) return;
        this.liveVersionResolutionAttempted = true; // committed to the round trip
        const state = (await runScript(
          connection,
          snippet,
          BACKGROUND_VERSION_PROBE_TIMEOUT_MS
        )) as { version?: string };
        if (state.version && state.version !== 'Unknown' && this.psVersion === null) {
          this.psVersion = state.version;
          void this.sessionLog.setPsVersion(state.version);
          this.telemetry.onPsVersionResolved();
        }
      } catch (err) {
        this.logger.debug(
          `background ps_version resolution failed: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    });
  }

  /**
   * Record that this ping did not reach Photoshop, and why. Drops the cached document
   * depth/mode too: an unreachable Photoshop is evidence that document is gone (see
   * lastDocDepth/lastDocMode's field doc).
   */
  private markPingUnreachable(errorClass: string, message: string): void {
    this.lastPingReachedPs = false;
    this.lastPingFailure = { errorClass, message };
    this.lastDocDepth = null;
    this.lastDocMode = null;
  }

  private async pingPhotoshop() {
    // Reset the telemetry-only reached-Photoshop signal — see the field doc. Every
    // branch below that returns sets it explicitly; this default only survives an
    // unexpected throw ahead of all of them, in which case onCall falls back to the
    // registry's own (correctly-false) success flag rather than a stale prior value.
    // Placed before everything else in this method, including the license refresh
    // below, so nothing can throw ahead of it.
    this.lastPingReachedPs = null;
    this.lastPingFailure = null;

    // Piggyback a once-per-process license staleness refresh here (not
    // gated on the PS connection — license I/O is independent of Photoshop).
    // Fire-and-forget; never awaited, so the ping result never waits on it.
    this.refreshLicenseOnPing();

    // The boot-time update check races the skill-mandated first ping; wait for it
    // (bounded by its own 4s cap, never rejects) so the notice lands on the ping
    // that matters. Settled from the second ping on, so the await is then free.
    // Safe re lastPingReachedPs's LOAD-BEARING ordering note: that invariant
    // covers the span between the field's FINAL assignment and the handler's
    // return; the reset above is the fallback value, not a final assignment, and
    // every path's final assignment comes after this await.
    if (this.updateCheck) await this.updateCheck;
    const update = await this.buildUpdateNotice();

    // License advisory, appended to whichever branch below answers. Computed once
    // per ping and empty unless this machine has a license problem worth naming.
    // `withAdvisory` both appends it and marks it delivered, so the once-per-session
    // latch is spent only by a branch that actually returns — see
    // buildLicenseAdvisoryNote.
    const advisory = this.buildLicenseAdvisoryNote();
    const withAdvisory = (text: string): string => {
      advisory.stamp();
      return text + advisory.note;
    };

    const connection = this.session.getConnection();

    // Discovery-signal fetch. Each branch is independent; failures in one
    // path (e.g. PS hiccup mid-snippet, ~/.editmamei missing) degrade the
    // payload but never break the ping. Track each degraded signal by
    // name so the caller can see which fields it should NOT treat as
    // ground truth — the pre-2026-06-07 ping mixed defaulted-zero values
    // with real reads and the LLM had no way to tell them apart.
    let version = 'Unknown';
    let actionSetsCount = 0;
    // Whether THIS ping's pingState round trip actually reported action_sets_count — see
    // the telemetry.setInstallAssets() call near the end of this method, which sends only
    // the fields this ping genuinely observed (never a stale 0 for a degraded field).
    let actionSetsObserved = false;
    let openDocuments: string[] = [];
    // Photoshop's UI locale (app.locale), telemetry's ps_locale diagnostic dimension — see
    // lastPsLocale's field doc. null unless this ping's pingState round trip reports one.
    let psLocale: string | null = null;
    // Active document's bit depth / color mode, telemetry's doc_depth/doc_mode diagnostic
    // dimensions — see lastDocDepth/lastDocMode's field doc. null unless this ping's
    // pingState round trip had a document open to report on.
    let docDepth: 8 | 16 | 32 | null = null;
    let docMode: 'rgb' | 'cmyk' | 'lab' | 'grayscale' | 'other' | null = null;
    const degraded: string[] = [];
    // Tracks whether `version` came from the LIVE pingState query below, as opposed to
    // staying at connection.getVersion()'s disk-detected fallback from the try/catch
    // right after this block. Gates the psVersion (telemetry) stamp near the end of this
    // method — see there — but does NOT affect this response's own `version` field: the
    // disk-detected fallback in the text/structuredContent below is pre-existing,
    // user-facing behavior, unrelated to telemetry's value-space requirement.
    let versionIsLive = false;
    // Whether THIS ping's pingState round trip actually executed and reported (as opposed to
    // a degraded ping where snippetClient.build() failed and the block below never ran) —
    // gates the lastDocDepth/lastDocMode cache update near the end of this method: a live
    // round trip's own null answer (no document open) is a fact worth caching over a stale
    // one, but a degraded ping has no answer at all to prefer over the cache.
    let pingStateObserved = false;

    // C3/Q4: getVersion() runs FIRST, ahead of the pingState build/execute
    // below. On the real PhotoshopConnection this call is what populates
    // `photoshopInfo` (connection.getVersion() → detector.detect() caches
    // it there — see src/platform/connection.ts) — load-bearing, not
    // incidental: PhotoshopAPIFactory.createAPI() (inside runScript())
    // throws "Photoshop info not available" whenever getPhotoshopInfo() is
    // still null, and runScript() below wraps this SAME connection
    // instance. Keep this call ahead of anything that reaches runScript().
    // Kept rather than discarded: when it is the reason no install was found,
    // it is what the not-found telemetry row reports.
    let detectError: string | null = null;
    try {
      const detected = await connection.getVersion();
      if (detected) version = detected;
    } catch (err) {
      detectError = err instanceof Error ? err.message : String(err);
    }

    // No install detected on a host Photoshop ships for. Every script needs a
    // detected install, so nothing below could succeed; and "did not respond"
    // would send the user to open an application this machine may not have.
    // Unsupported hosts keep their own path below, which names the OS.
    if (connection.getPhotoshopInfo() === null && unsupportedHostReason() === null) {
      this.markPingUnreachable(
        'ps_not_detected',
        detectError ?? 'No Photoshop install was detected'
      );
      return {
        content: [
          {
            type: 'text' as const,
            text: withAdvisory(
              'Editmamei could not find a Photoshop install on this computer. Photoshop must be ' +
                'installed on the same computer as Editmamei. ' +
                // Already set means it is the path that failed, not a missing setting.
                (process.env.PHOTOSHOP_PATH?.trim()
                  ? 'PHOTOSHOP_PATH is set, but does not point at a Photoshop install: check it '
                  : 'If it is installed in a custom location, set PHOTOSHOP_PATH to its full path ') +
                "in your MCP client's Editmamei config (see " +
                PHOTOSHOP_PATH_DOCS_URL +
                '), restart the client, then call ps_ping again.' +
                update.note
            ),
          },
        ],
        structuredContent: {
          connected: false,
          update_available: this.updateInfo,
          notify_user: update.notify,
        },
      };
    }

    // Fast-fail when a DETECTED Photoshop install has no running process.
    // Without this, the pingState round trip below walks into executeScript's
    // ensureRunning() — which can sit out the full script budget (and even try
    // to LAUNCH Photoshop) to report an absence a process-existence check
    // answers in milliseconds. Deliberately NOT a shorter script timeout: a
    // ping against a present but cold-starting Photoshop legitimately takes
    // >10s and must keep the full budget — absence is the only case that
    // deserves the shortcut. Scoped to detection SUCCESS on purpose:
    // isCurrentlyRunning() is also false when no install was detected at all
    // (photoshopInfo null), and those cases are answered by the not-found
    // branch above or, on an unsupported host, by the paths below, rather
    // than being misdiagnosed as "not running". Runs AFTER getVersion(), which is what
    // populates photoshopInfo on the real connection. isCurrentlyRunning()
    // self-catches to false, so this guard can never throw; the hedged
    // "does not appear" wording covers a process-name miss on an exotic
    // install, where a definitive claim could send the user chasing a
    // Photoshop that is already open.
    if (connection.getPhotoshopInfo() !== null && !(await connection.isCurrentlyRunning())) {
      // The process-name probe is hedged (it can miss an exotic install), but clearing the
      // cached document here errs toward omitting doc_depth/doc_mode rather than reporting
      // a document that may already be gone.
      this.markPingUnreachable(
        'ps_not_running',
        'Photoshop is installed but no Photoshop process is running'
      );
      return {
        content: [
          {
            type: 'text' as const,
            text: withAdvisory(
              'Photoshop does not appear to be running. Start Photoshop, then call ps_ping again.' +
                update.note
            ),
          },
        ],
        structuredContent: {
          connected: false,
          message:
            'Photoshop does not appear to be running. Start Photoshop, then call ps_ping again.',
          update_available: this.updateInfo,
          notify_user: update.notify,
        },
      };
    }

    // C1+C2: build the pingState snippet OUTSIDE the liveness try/catch
    // below. A build() failure means the go-core binary is missing or
    // broken on THIS machine — a packaging/runtime problem with the
    // process, unrelated to whether Photoshop itself is reachable.
    // Conflating the two (the prior shape) misdiagnosed a broken install
    // as "Photoshop not running." Fall back to the cheap connection.ping()
    // probe for liveness instead, and — when that probe says PS IS
    // reachable — surface the missing signal as `degraded: ['pingState']`
    // with zero-valued state fields, the pre-2026-06-07 intermediate
    // shape. When the probe also fails, this collapses to the same
    // "not connected" shape a pingState SCRIPT failure produces below.
    let pingStateSnippet: string | null = null;
    try {
      pingStateSnippet = await this.snippetClient.build('pingState');
    } catch (err) {
      const buildError = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `pingState snippet build failed (go-core binary missing/broken?): ${buildError}`
      );
      // The core binary could not start at all: Windows refused it, or its file is gone.
      // Every tool needs it, and on Windows it is also what carries scripts to Photoshop,
      // so a script ping would fail on the same cause and read as "Photoshop did not
      // respond". Say what is wrong instead. Photoshop itself is running: the process
      // check above already answered the case where it is not.
      const spawnError = err as { code?: unknown; path?: unknown } | null;
      const blocked = classifyError(buildError) === 'core_blocked';
      const coreDown = blocked
        ? buildError
        : spawnError?.code === 'ENOENT'
          ? coreMissingReason(
              typeof spawnError.path === 'string' ? spawnError.path : resolveCoreBinaryPath()
            )
          : null;
      if (coreDown) {
        this.markPingUnreachable(blocked ? 'core_blocked' : 'core_missing', coreDown);
        return {
          content: [{ type: 'text' as const, text: withAdvisory(coreDown + update.note) }],
          structuredContent: {
            connected: false,
            message: coreDown,
            update_available: this.updateInfo,
            notify_user: update.notify,
          },
        };
      }
      const alive = await connection.ping().catch(() => false);
      if (!alive) {
        // On an OS Photoshop does not ship for, "did not respond" reads as a
        // closed application and sends the reader after the wrong fix. The
        // host knows the real reason; say it.
        const reason = unsupportedHostReason();
        // A ping can time out transiently, but clearing the cached document errs toward
        // omitting doc_depth/doc_mode rather than reporting a document that may be gone.
        this.markPingUnreachable(
          'ps_not_running',
          reason ?? 'pingState snippet build failed and the fallback ping did not reach Photoshop'
        );
        return {
          content: [
            {
              type: 'text' as const,
              text: withAdvisory((reason ?? 'Photoshop did not respond') + update.note),
            },
          ],
          structuredContent: {
            connected: false,
            update_available: this.updateInfo,
            notify_user: update.notify,
          },
        };
      }
      degraded.push('pingState');
    }

    // Audit finding 10: pingState IS the liveness probe now, not a
    // second full round trip after a separate connection.ping() ('pong')
    // check. A successful pingState run already proves PS is reachable
    // AND returns the state — the old double-probe paid a full extra PS
    // round trip (~300-700ms) on every ps_ping for a signal pingState
    // already carried. Since there is no longer a cheaper, separate
    // reachability probe on this path, any pingState SCRIPT failure — PS
    // unreachable, a mid-script error, a timeout — still produces exactly
    // the same "not connected" shape the old ping()-false branch did
    // (unlike a build() failure above, which is caught before this point
    // and never reaches here).
    if (pingStateSnippet !== null) {
      let state: {
        version?: string;
        action_sets_count?: number;
        open_documents?: string[];
        locale?: string;
        doc_depth?: number;
        doc_mode?: string;
      };
      try {
        state = (await runScript(connection, pingStateSnippet)) as {
          version?: string;
          action_sets_count?: number;
          open_documents?: string[];
          locale?: string;
          doc_depth?: number;
          doc_mode?: string;
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.logger.warn(`pingState snippet failed: ${message}`);
        // The round trip did not complete. The message carries the real reason (a COM
        // attach failure, a timeout). Only classes that describe a failed round trip are
        // kept: classifyError is first-match over every tool's errors, so a
        // message saying "invalid" would otherwise read as bad input to a tool that
        // takes none. Everything else stays ps_not_running.
        const errorClass = classifyError(message);
        const restart =
          errorClass === 'ps_full'
            ? FULL_NOTE
            : errorClass === 'ps_no_screen'
              ? NO_SCREEN_NOTE
              : undefined;
        this.markPingUnreachable(
          errorClass !== null && PING_ROUND_TRIP_CLASSES.has(errorClass)
            ? errorClass
            : 'ps_not_running',
          message
        );
        return {
          content: [
            {
              type: 'text' as const,
              text: withAdvisory(
                'Photoshop did not respond' + (restart ? `. ${restart}` : '') + update.note
              ),
            },
          ],
          structuredContent: {
            connected: false,
            update_available: this.updateInfo,
            notify_user: update.notify,
            ...(restart ? { restart_photoshop: restart } : {}),
          },
        };
      }
      // Reached only when the round trip above actually completed — a failure returned
      // early. Set before reading any individual field so it reflects "this ping has a
      // live answer to report," independent of which fields that answer happened to carry.
      pingStateObserved = true;
      if (state.version) {
        version = state.version;
        versionIsLive = true;
      }
      if (typeof state.action_sets_count === 'number') {
        actionSetsCount = state.action_sets_count;
        actionSetsObserved = true;
      }
      if (Array.isArray(state.open_documents)) openDocuments = state.open_documents;
      if (typeof state.locale === 'string') psLocale = state.locale;
      if (state.doc_depth === 8 || state.doc_depth === 16 || state.doc_depth === 32) {
        docDepth = state.doc_depth;
      }
      if (
        state.doc_mode === 'rgb' ||
        state.doc_mode === 'cmyk' ||
        state.doc_mode === 'lab' ||
        state.doc_mode === 'grayscale' ||
        state.doc_mode === 'other'
      ) {
        docMode = state.doc_mode;
      }
    }

    // Update the session-log meta line whenever we know SOME version — live or, on the
    // build()-failure-but-alive degraded branch above, connection.getVersion()'s
    // disk-detected fallback. The local NDJSON isn't the telemetry value space and has
    // no mixed-bucket problem to protect, so it's fine to carry the disk value there
    // even though telemetry's psVersion must not. Note this does mean a diagnostics
    // bundle's ps_version can be either format: diagnostics/collect.ts prefers the live
    // value passed in, and falls back to this meta line only when there isn't one.
    // Fire-and-forget — never affects the ping result.
    if (version !== 'Unknown') {
      void this.sessionLog.setPsVersion(version);
    }
    // Telemetry dimensions only ever take the LIVE value — see the psVersion field doc
    // for why mixing in the disk-detected fallback corrupts the ps_version-keyed
    // rollups downstream.
    if (versionIsLive && version !== 'Unknown') {
      this.psVersion = version;
      // Re-stamp the telemetry session-state snapshot now the version is known, so a later
      // hard-kill reconstructs the summary with the real ps_version, not the pre-ping
      // placeholder. Best-effort + content-free; never affects the ping result.
      this.telemetry.onPsVersionResolved();
    }
    // Cache the locale for every diagnostic recorded for the rest of the session (see
    // lastPsLocale's field doc) — only overwritten on a ping that actually reported one, so
    // a later degraded ping doesn't blank out an already-known value. Doc depth/mode instead
    // mirror the LIVE round trip's own answer whenever one ran (see lastDocDepth/
    // lastDocMode's field docs): a genuine "no document open" report clears both to null,
    // since the cached pair may describe a document the user has since closed — only a ping
    // whose round trip never ran (pingStateObserved false) leaves them alone.
    if (psLocale !== null) this.lastPsLocale = psLocale;
    if (pingStateObserved) {
      this.lastDocDepth = docDepth;
      this.lastDocMode = docMode;
    }
    // Install-asset counts, alongside the other session_summary counters — a pure count,
    // content-free like everything else this method reports. Only the fields THIS ping
    // actually observed: action_sets needs the pingState round trip to have run at all.
    // Sending an unobserved field as its stale default (0) would read as "confirmed zero"
    // rather than "didn't check this time" — client.ts's setInstallAssets merges per field,
    // so a degraded field here simply leaves an earlier good value (if any) alone instead
    // of stomping it.
    this.telemetry.setInstallAssets({
      ...(actionSetsObserved ? { action_sets: actionSetsCount } : {}),
    });

    // Every path above that didn't already return early DID reach Photoshop — the
    // build-failure branch's degraded fallback included, since it only falls through
    // here after connection.ping() confirmed liveness.
    this.lastPingReachedPs = true;

    const degradedNote = degraded.length ? ` (degraded: ${degraded.join(', ')})` : '';
    return {
      content: [
        {
          type: 'text' as const,
          text: withAdvisory(
            `Connected to Photoshop (v${version}). ` +
              `${actionSetsCount} custom action set(s), ` +
              `${openDocuments.length} open document(s)${openDocuments.length ? ': ' + openDocuments.join(', ') : ''}` +
              `${degradedNote}.` +
              update.note
          ),
        },
      ],
      structuredContent: {
        connected: true,
        version,
        custom_action_sets: actionSetsCount,
        open_documents: openDocuments,
        degraded,
        update_available: this.updateInfo,
        notify_user: update.notify,
      },
    };
  }

  /**
   * The ping-text update suffix plus the `notify_user` flag, or an empty note when
   * the boot check found nothing newer (or is disabled).
   *
   * First render with an update available: an imperative, relay-shaped block. The
   * reader of a tool RESULT is the model, and an instruction in result text is
   * attended far more reliably than a "TELL THE USER" note in an output-schema
   * description (where the old imperative lived — visible at tools/list time,
   * effectively never at result time). When the previous session's failures
   * intersect the tools this update fixes, the notice names them: "last session
   * ps_delete_layer failed 10 times — fixed" is a reason to update, not a nag.
   * Later pings fall back to the passive one-liner.
   *
   * Never throws: the session-log read is local and best-effort; any problem
   * degrades to the plain notice.
   */
  private async buildUpdateNotice(): Promise<{ note: string; notify: boolean }> {
    const u = this.updateInfo;
    if (!u) return { note: '', notify: false };
    if (this.updateNoticeShown) {
      return {
        note: ` Update available: v${u.current} → v${u.latest}. ${u.how_to_update}`,
        notify: false,
      };
    }
    this.updateNoticeShown = true;
    const offer = takeDesktopOffer({ channel: u.channel });
    let fixNote = '';
    if (u.fixed_tools.length > 0) {
      try {
        const counts = await previousSessionFailureCounts(this.session.getSessionId(), {
          dir: this.sessionLog.directory,
        });
        const hits = relevantFixes(counts, u.fixed_tools);
        if (hits.length > 0) {
          // "Fixes known failures in X (failed N times)" — not "your N failures
          // are fixed": the local log records failure COUNTS per tool, not
          // causes, so the notice must not claim every one of those failures
          // was the bug this release closes.
          const named = hits
            .map(
              (h) =>
                `${h.tool} (failed ${h.failures} time${h.failures === 1 ? '' : 's'} last session)`
            )
            .join(', ');
          fixNote = ` v${u.latest} fixes known failures in ${named}.`;
        }
      } catch {
        /* local log read is best-effort; fall through to the plain notice */
      }
    }
    return {
      note:
        ` IMPORTANT — tell the user before continuing: Editmamei v${u.latest} is available` +
        ` (this install runs v${u.current}).${fixNote} To update: ${u.how_to_update}` +
        // Empty unless the Desktop mention is due (twice in total, see src/desktop/offer.ts).
        (offer ? ` ${offer}` : '') +
        // Rides the first-render notice only, never the passive later ones, so
        // it cannot repeat within a session. It DOES recur across sessions for
        // as long as an update stays uninstalled: the server is a fresh process
        // each time and this state is per-instance. Installing the update ends
        // the notice and this line together.
        //
        // Marked not-urgent explicitly so it does not inherit the weight of the
        // imperative above, which is about the update itself.
        //
        // The URL goes LAST and carries no trailing punctuation: this text is
        // relayed verbatim into chat clients and terminals that auto-linkify,
        // and many of them swallow a trailing period into the href, which would
        // break the one link the sentence exists to offer. A test pins it.
        ` Not urgent: they can also read and subscribe to release notes at` +
        ` https://editmamei.com/blog?src=update_notice`,
      notify: true,
    };
  }

  async start() {
    // Load downloaded modules (Pro) via dynamic import BEFORE announcing the
    // transport, so the first tools/list already reflects the licensed surface.
    // This is filesystem + crypto work bounded in milliseconds; it never talks to
    // Photoshop, so it is safe to await ahead of the handshake.
    await this.loadModules();
    // Verbs whose tools a downloaded module just registered (Pro) become available now.
    this.verbsModule?.refresh();

    // Connect the transport FIRST so the MCP `initialize` handshake answers
    // immediately. The Photoshop warmup below MUST NOT gate this: session.initialize()
    // pings a running Photoshop over osascript/COM, which blocks for the runner's full
    // 30s timeout when PS doesn't answer at boot (still launching, or the macOS
    // Automation permission ungranted). Awaiting it here delayed the `initialize`
    // response by ~30s, which Claude Desktop surfaces as "Unable to connect to
    // extension server" (diagnosed 2026-06-27 from the client MCP logs).
    this.serve(new StdioServerTransport());

    // Warm the Photoshop connection in the background — fire-and-forget, and only
    // when this boot registered the Photoshop surface. Every tool call (and ps_ping)
    // establishes the connection lazily on first use, so nothing here is required for
    // correctness; this just pays the first-connect cost ahead of the first real tool
    // call when PS is already up. initialize() never launches Photoshop: when it isn't
    // running, the warmup stops after detection. It also swallows its own errors; the
    // trailing .catch is a backstop so nothing here can surface as an unhandledRejection.
    if (this.editorOpts.registerPhotoshop) {
      void this.session.initialize().catch(() => undefined);
    }

    // The module jobs run on every boot: the module loads with or without Photoshop.
    // Background self-heal — the FIRST network of boot, deliberately AFTER connect
    // (v0.20.0 invariant: loadModules stays filesystem/crypto-only; nothing reaches
    // the network before the handshake). No-op unless loadModules flagged a skipped
    // module; fully swallowed, so an offline/lapsed/down delivery just stays Community.
    void this.reprovisionIfModuleSkipped();

    // Background auto-update — the complement to the self-heal on the HEALTHY path:
    // when the on-disk Pro module loaded fine but a NEWER version is published, pull
    // it (closes the .mcpb auto-update gap).
    // Mutually exclusive with the self-heal above (that owns moduleSkipReason !== null),
    // so exactly one runs per boot. Same post-connect, fire-and-forget, swallowed shape.
    void this.ensureEntitledModuleFresh();

    // Start the periodic telemetry flush (the final batch + session summary go out when the
    // client disconnects: see onClientGone).
    this.telemetry.start();
    // Deliver anything a previous run left in the durable outbox (final batches + a
    // session_summary from a session the host killed before a clean shutdown). Fire-and-
    // forget — runs once now, while the event loop is healthy.
    void this.telemetry.flushOutboxOnStartup();

    this.logger.info('Editmamei is listening on stdio');
  }

  /**
   * Serves MCP over `wire`: serveStdio picks the protocol revision from the client's first
   * message (a 2025 `initialize`, or 2026-07-28's per-request `_meta`) and keeps one server
   * from buildServer for the connection. The session ends when the wire closes, however it
   * closes (stdin's end, a broken pipe, the connection torn down), even before any message;
   * the server instances' own closes don't count, since a discarded probe closes one.
   * @internal — start() passes stdio; tests pass an in-memory pair.
   */
  private serve(wire: Transport): void {
    serveStdio(({ era }) => this.buildServer(era), {
      transport: wire,
      onerror: (error) => this.logger.debug(`MCP connection: ${error.message}`),
    });
    // serveStdio has set its own onclose by now (it does so before starting the wire): chain it.
    const entryOnClose = wire.onclose;
    let gone = false;
    wire.onclose = () => {
      try {
        entryOnClose?.();
      } finally {
        if (!gone) {
          gone = true;
          this.onClientGone();
        }
      }
    };
  }

  /**
   * The client disconnected: flush a final telemetry batch + session summary. Transport close
   * (stdin EOF) is the session-end signal for clients that close the pipe instead of sending
   * SIGTERM — e.g. Claude Desktop on macOS. We can't await here, but shutdown()'s in-flight POST
   * (+ its 4s AbortController timer) is a ref'd handle that keeps the event loop alive until the
   * flush completes, so the process exits naturally only AFTER the summary lands. If a SIGTERM
   * also arrives, index.ts's handler awaits shutdown() too — memoized, so it waits on this same
   * flush rather than racing process.exit ahead of it. Both no-ops when telemetry is inert.
   */
  private onClientGone(): void {
    noteRunExit('client_closed');
    void this.telemetry.shutdown();
    // GIMP session shutdown is memoized (GimpSession.shutdown()'s own
    // shutdownPromise latch), so calling it from both exit paths (here AND
    // stop(), which SIGTERM/SIGINT in index.ts awaits) is safe — whichever
    // runs first does the real work, the other just awaits the same promise.
    if (this.gimpBackend) void this.gimpBackend.shutdown();
    if (this.photoCraftBackend) void this.photoCraftBackend.close();
  }

  async stop() {
    await this.telemetry.shutdown();
    if (this.gimpBackend) await this.gimpBackend.shutdown();
    if (this.photoCraftBackend) await this.photoCraftBackend.close();
    await this.session.disconnect();
    // Release the session log's held append handle (opened lazily on first
    // write; harmless if never opened). After close, late fire-and-forget
    // writes no-op by design.
    await this.sessionLog.close();
    this.logger.info('Editmamei has shut down');
  }
}
