/**
 * The stable Host ABI — the single interface the kernel hands every module's
 * `register(host)`.
 *
 * This surface is intentionally minimal and changes ONLY for a genuinely new
 * capability *type* (a kernel release). Patch-level module changes never touch
 * it. Modules receive everything they need here — connection/execution, their
 * own snippet engine, cross-module orchestration, and registration — so they
 * never reach into host internals directly.
 */

import type * as ort from 'onnxruntime-web';
import type { ClientCapabilities } from '@modelcontextprotocol/server';
import type { PhotoshopConnection } from '../platform/connection.js';
import type { SnippetClient } from '../api/snippet-client.js';
import type { TeamSettings } from '../core/team-settings.js';
import type { ToolDefinition, ToolResult } from '../core/tool-registry.js';
import type { Logger } from '../utils/logger.js';
import type { GimpBackend } from '../backends/gimp/backend.js';
import type { PhotoCraftBackend } from '../backends/photocraft/backend.js';
import type { PanelDefinition } from '../core/panels.js';

/**
 * Kernel ABI version. Bumped only when the HostApi gains a new capability type.
 * A module declares the minimum ABI it needs in its manifest; the loader refuses
 * a module whose `abi` exceeds this ("update the host first").
 *
 * ABI 2 (v0.22.x): added `HostApi.detection` — modules borrow the CE host's
 * already-configured ONNX runtime + CE-model dir instead of resolving their own
 * from the relocated bundle (which can't `require.resolve('onnxruntime-web')` and
 * ships no weights).
 *
 * ABI 3 (Engine 2): added `HostApi.registerOps` — a module supplies ops for verbs the engine
 * defines (src/verbs/providers.ts) instead of tools of its own. A module that relies on it
 * declares `abi: 3`. `HOST_MIN_ABI` is 3 since the 2.0 cut: a module built for the old surface is
 * refused at load rather than loading tools the verb surface no longer shows.
 */
export const KERNEL_ABI = 3;

/**
 * The OLDEST module ABI this host will run. A downloaded module whose
 * `InstalledModule.abi` is BELOW this is refused at load (server.ts
 * `loadModules`) — it was built against a host contract this build no longer
 * supports (e.g. a pre-rename tool surface) — and the host boots the Community
 * surface instead of crashing on it. Together with `KERNEL_ABI` this defines the
 * acceptance window `[HOST_MIN_ABI, KERNEL_ABI]`.
 *
 * 3 since the 2.0 cut (ABI 3 is the verb surface): an installed module with an `abi` below 3
 * is refused at load, and the background self-heal re-provisions a current one.
 *
 * STANDING RULE — the reason this gate exists: on ANY breaking tool-surface
 * change (rename/removal that makes an older module's tool names unclassifiable),
 * bump `KERNEL_ABI`, rebuild + republish the Pro module (so R2 serves the new
 * abi), and raise `HOST_MIN_ABI` to that new value in the host that drops support
 * for the old surface. Then the gate cleanly skips old modules and the background
 * self-heal re-provisions the new one — no thrown assertion. Skipping the bump is
 * exactly the bug this patch had to paper over.
 */
export const HOST_MIN_ABI = 3;

/**
 * The CE host's local-vision runtime, handed to downloaded modules so their
 * ONNX detectors reuse the host's already-configured `onnxruntime-web` (the host
 * has it in `node_modules`; a relocated module bundle does not). The module's own
 * Pro-only weights ship in its bundle; the shared CE weights (Ultraface, D-FINE)
 * live in `ceModelsDir`.
 */
import type { OpProvider } from '../verbs/providers.js';
export type { OpImpl, OpProvider } from '../verbs/providers.js';

export interface HostDetection {
  /** Create (and host-cache) an inference session for an absolute model path. */
  loadModel(absPath: string): Promise<ort.InferenceSession>;
  /** The host's `onnxruntime-web` namespace — modules build tensors with THIS
   *  instance so a module-side `new ort.Tensor` matches the host-run session. */
  readonly ort: typeof ort;
  /** Absolute dir of the CE detection weights in the host install (`dist/models`). */
  readonly ceModelsDir: string;
  /**
   * Name a folder of the module's own that holds more models, for the host's code to use too (an
   * editor's object selection runs in the host). Additive-optional: does not raise `KERNEL_ABI`.
   */
  offerModels?(dir: string): void;
}

/** One top-level tool call as an interceptor sees it. */
export interface InterceptedCall {
  name: string;
  args: Record<string, unknown>;
  /** Refuse the call before it runs: throws a `ToolCallRefusal`. Never returns. */
  refuse(message: string, structured?: Record<string, unknown>): never;
}

/** Marks a refusal so one thrown from a module's own copy of this class is still recognized. */
export const TOOL_CALL_REFUSAL = Symbol.for('editmamei.toolCallRefusal');

/**
 * Thrown by an interceptor BEFORE it calls `next` to refuse the call: the kernel returns an error
 * result carrying `message` (structuredContent `{ code: 'refused', message, ...structured }`)
 * without running the tool or the rest of the chain. Thrown after `next`, or anywhere else, it
 * is an ordinary failure and the tool's result stands.
 */
export class ToolCallRefusal extends Error {
  readonly [TOOL_CALL_REFUSAL] = true;
  constructor(
    message: string,
    readonly structured?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'ToolCallRefusal';
  }
}

/**
 * A call-time hook around a client's own tool calls (see `HostApi.interceptTools`).
 */
export interface ToolInterceptor {
  /** Stable id, used in log lines. */
  id: string;
  /** Whether this interceptor wraps `toolName`. Evaluated on every top-level call. */
  applies(toolName: string): boolean;
  /**
   * Extra result fields this interceptor adds, as JSON Schema per field name. They are added as
   * optional properties to the advertised output schema of every registered tool it applies to.
   */
  outputFields?: Record<string, Record<string, unknown>>;
  /**
   * Wrap one call. Run code before, call `next` (once, optionally with changed args) to run the
   * rest of the chain and the tool, then return its result or an augmented copy.
   */
  around(
    call: InterceptedCall,
    next: (args?: Record<string, unknown>) => Promise<ToolResult>
  ): Promise<ToolResult>;
}

export interface HostApi {
  /** The ABI this kernel implements (≥ a module's manifest `abi`). */
  readonly abi: number;

  /** Register this module's tools into the kernel registry. */
  registerTools(defs: ToolDefinition[]): void;

  /**
   * Invoke another loaded tool by name and get its structured result — the
   * cross-module orchestration broker (§7). Entitlement-aware: an unknown /
   * not-loaded tool throws so the caller can degrade gracefully. Recursion is
   * depth-capped. Runs on the same PS connection/queue, so calls stay serialized.
   */
  invokeTool(name: string, args: Record<string, unknown>): Promise<ToolResult>;

  /**
   * Whether `name` is registered right now — answers "would
   * invokeTool(name, …) dispatch?" without dispatching it. Backed directly by
   * the registry, so the answer always matches the live tool surface rather
   * than a fixed list computed some other way. Optional and additive: it does
   * not raise `KERNEL_ABI`, because a module that calls it defensively
   * (checking for the method before relying on it) works unchanged against an
   * older host that lacks it. A module that comes to depend on it
   * unconditionally should raise its manifest's required ABI when a future
   * kernel bump promises it outright.
   */
  hasTool?(name: string): boolean;

  /**
   * What the client making the current tool call announced: its `initialize` capabilities on a
   * 2025 connection, the request's `_meta` capabilities on a 2026-07-28 one. Read it inside a
   * handler; it is per call, so it is never another client's. Undefined outside a call or when the
   * client announced nothing. Pair with `clientTakesPanels` (src/core/client-capabilities.ts).
   * Additive-optional like `hasTool?` (does not raise `KERNEL_ABI`): a module checks for it.
   */
  clientCapabilities?(): ClientCapabilities | undefined;

  /**
   * Wrap the client's own tool calls. Additive-optional like `hasTool?` (does not raise
   * `KERNEL_ABI`): a module checks for it and skips the feature on an older host. Call it from
   * `register()`; a call after the module's load has finished is ignored, and the host drops a
   * downloaded module's interceptors if it rolls that module back.
   *
   * - Runs only for TOP-LEVEL calls of registered tools, the client's tools/call. Calls made
   *   inside a tool (`invokeTool` from any module, a sequence's steps, an interceptor's own
   *   follow-up `invokeTool` calls) are never intercepted.
   * - Interceptors chain in registration order: the first registered is outermost, and each
   *   sees the result of the ones after it.
   * - A refusal: `call.refuse(message, structured?)` (or throwing a `ToolCallRefusal`) before
   *   `next` returns an error result (isError, the message as text, structuredContent
   *   `{ code: 'refused', message, ...structured }`) without running the tool or the rest of the
   *   chain, and logs one info line. After `next` it is an ordinary failure.
   * - Otherwise, what the kernel guarantees: the tool runs exactly once; an interceptor that never calls
   *   `next` (throws, or returns without calling it) cannot replace the result, the kernel runs
   *   the rest of the chain itself; a tool that rejects rejects the call; the returned `isError`
   *   is the tool's own; an interceptor that throws after `next`, or returns something that is
   *   not a tool result, yields the tool's result unchanged. Each case is logged. A second
   *   `next()` call rejects.
   * - Budget: the tool's own time budget applies to the inner tool only. The interceptor runs
   *   inside the same client call, but its own work and any follow-up `invokeTool` calls are
   *   outside that deadline; each follow-up gets its own tool budget.
   * - Known limitation: when a tool asks the person for approval and the client answers on a
   *   retry (2026-07-28 input_required), the interceptors run again on the retry.
   */
  interceptTools?(interceptor: ToolInterceptor): void;

  /** The live Photoshop connection (Windows COM / macOS AppleScript). */
  readonly connection: PhotoshopConnection;

  /**
   * Run an inner ExtendScript body through the kernel's standard wrapper
   * (error envelope, units lock, dialog suppression) and return its result.
   * The host owns the wrapper contract; modules supply only the inner body.
   */
  executeScript(innerBody: string, timeoutMs?: number): Promise<unknown>;

  /** This module's snippet engine — spawns the module's own go-core binary. */
  readonly snippet: SnippetClient;

  /** Current session context. */
  readonly session: { readonly id: string };

  /** A logger scoped for the module. */
  readonly logger: Logger;

  /**
   * The CE host's local-vision runtime (ABI 2+). A downloaded module's ONNX
   * detectors borrow this instead of resolving `onnxruntime-web` + weights from
   * their own relocated bundle. Wire it once at `register()` via
   * `useHostRuntime(host.detection, …)` in `src/detection/runtime.ts`.
   */
  readonly detection: HostDetection;

  /**
   * The GIMP backend, when a GIMP install was detected (or the `editor` pin
   * forced it) at boot — `gimpModule.register` is the only module that reads
   * this. Additive-optional: follows the `hasTool?` precedent (does not raise
   * `KERNEL_ABI`) so an older module that never checks for it is unaffected.
   * Absent whenever this boot didn't decide to register the GIMP surface.
   */
  readonly gimp?: GimpBackend;

  /**
   * The PhotoCraft connection while PhotoCraft is switched on and this edition allows it, else
   * undefined. A getter, not a field: the PhotoCraft module connects it after the host is built.
   * A module drives PhotoCraft with it through the typed functions in src/editors/photocraft.
   * Inside a host's per-conversation scope it is that conversation's PhotoCraft, so call it on
   * each use and never keep what it returns (at register() or between calls). Additive-optional
   * like `gimp` (does not raise `KERNEL_ABI`).
   */
  photocraft?(): PhotoCraftBackend | undefined;

  /**
   * Register MCP Apps panels (src/core/panels.ts): pages a host draws next to a
   * tool's result. A tool links to one with `_meta.ui.resourceUri`, and a panel
   * is served only while a registered tool links to it. Throws on a malformed or
   * duplicate URI. Additive-optional like `hasTool?` (does not raise
   * `KERNEL_ABI`): a module checks for it, and on an older host that lacks it
   * leaves out the panel and any tool that needs one.
   */
  registerPanels?(panels: PanelDefinition[]): void;

  /**
   * Supply ops for verbs the engine defines (ABI 3, src/verbs/providers.ts): ops for one editor
   * on an engine verb, or a host-only verb's ops. The engine owns each verb's name, family and
   * (for every engine verb) schema. A batch with any provider the engine refuses is refused
   * whole, logged, and returns false. Call it from `register()`; a later call still applies.
   */
  registerOps?(providers: OpProvider[]): boolean;

  /**
   * Where a call to a verb would go: the editor and document (an editor-tagged id like "ps:12")
   * it would run on, found the way the engine finds them, without running it. Undefined for a
   * name that is not a verb, or a call the engine would refuse before reaching an editor. An
   * interceptor that works on documents reads this before the call. Additive-optional like
   * `hasTool?` (does not raise `KERNEL_ABI`).
   */
  verbTarget?(
    verb: string,
    args: Record<string, unknown>
  ): Promise<{ editor: string; document?: string } | undefined>;

  /**
   * Count a document's history for undo around a whole intercepted call: from now until the
   * returned end() is called, everything done on the document (an interceptor's own work before
   * and after the verb call, and the call itself) is one verb call that `history op=undo` takes
   * back whole. Focuses the document. Undefined when its editor keeps no such record, the document
   * isn't open, or a span is already open on it. Call end() once, also when the call fails.
   * Additive-optional like `hasTool?` (does not raise `KERNEL_ABI`).
   */
  verbHistorySpan?(document: string): Promise<(() => Promise<void>) | undefined>;

  /**
   * Whether `editor` can run `verb` (with `op`, or any of its ops when none is named) in this
   * edition, by the same check the engine makes before routing a call there: an op the editor
   * runs itself needs only its tier, one it runs through a tool needs that tool registered. It does
   * not ask whether the editor is connected. False for an editor or verb it doesn't know. Additive-optional like `hasTool?` (does not raise
   * `KERNEL_ABI`).
   */
  verbAvailable?(editor: string, verb: string, op?: string): boolean;

  /**
   * What each point of the document's checklist asks for ("darker", "neutral", "kept", ...), in the
   * order of the list: "neutral" and "kept" also where the point has no place to measure them in, and
   * "look" for what is only judged by eye. Empty when it has none, or when no such document is known. `document` is a verb document id ("ps:1234"). A module that changes a
   * photo on its own reads it first, so it doesn't work against what was asked for. Read it before
   * anything is awaited: the list is the current conversation's. A point about a part of the photo
   * is not told apart from one about all of it. Additive-optional like `hasTool?` (does not raise
   * `KERNEL_ABI`).
   */
  askedChecks?(document: string): readonly string[];

  /**
   * Absolute path of the render helper (the `editmamei-render-*` program that draws graphics,
   * video frames and sound), or undefined when none is installed. Additive-optional like `hasTool?`
   * (does not raise `KERNEL_ABI`): a module checks for the method before calling it.
   */
  renderHelper?(): string | undefined;

  /**
   * Whether the render helper can run here: undefined when it can, otherwise a message saying what
   * the system is missing and how to fix it. Installs what the engine can first (the WebView2
   * runtime on Windows). Additive-optional like `renderHelper?`; call it before the first render.
   */
  renderHelperReady?(): Promise<string | undefined>;

  /**
   * What the person set for their team (src/core/team-settings.ts), read now: ask on each use and
   * keep nothing. A module that follows one names it in its manifest (`teamSettings`), so the app
   * offers only what works. Additive-optional like `hasTool?` (does not raise `KERNEL_ABI`).
   */
  teamSettings?(): TeamSettings;
}

/** A module's self-description. */
export interface ModuleManifest {
  /** Stable unique id, e.g. 'core', 'pro', 'local-cv'. */
  id: string;
  /** Human-readable name. */
  name: string;
  /** Minimum kernel ABI this module needs. */
  abi: number;
  /**
   * The snippet names this module's OWN go-core binary emits (the Pro selections
   * + action runner, for the Pro module). When set, the kernel hands the module
   * a composite SnippetClient that routes these names to the module's own binary
   * and every OTHER name (community snippets the handlers also build, e.g.
   * renderHistoryStatePreview) to the host/community binary. Omitted/empty for a
   * built-in module whose snippets ARE the host binary's.
   */
  goCoreSnippets?: readonly string[];
  /** The team settings this module follows itself, through `HostApi.teamSettings`. */
  teamSettings?: readonly string[];
}

/**
 * A module: a manifest + a single registration entrypoint. `register` wires the
 * module's tools into the kernel via `host.registerTools(...)`. Built-in modules
 * (CE) ship in the package; downloaded modules (Pro, add-ons) are fetched +
 * decrypted and loaded through this same contract.
 */
export interface EditmameiModule {
  manifest: ModuleManifest;
  register(host: HostApi): void | Promise<void>;
}
