/**
 * PhotoCraft as an editor behind Editmamei, reached through PhotoCraft's OWN MCP server.
 *
 * Editmamei is the MCP server the AI talks to; this backend is an MCP *client* one level
 * down, speaking to `photocraft-cli mcp` over stdio. Three ways in:
 *
 *  - auto:     `photocraft-cli mcp --when-closed headless` with read/write roots: the open
 *              PhotoCraft window when the person lets agents use it, otherwise headless. The
 *              default, used when PhotoCraft is installed (see detect.ts) and the `editor` pin allows it.
 *  - bridge:   `photocraft-cli mcp --bridge 127.0.0.1:<port> --control-token-file <file>`,
 *              driving the PhotoCraft window the person has open (`photocraft --control <port>`).
 *  - headless: `photocraft-cli mcp --headless` with read/write roots, no window.
 *
 * PhotoCraft exposes ~900 engine commands behind one generic `command_run`. The verbs
 * (src/editors/photocraft) map onto a pinned set of those ids; `connect()` checks
 * every one of them against the live `command_list` and the verbs refuse with a clear message
 * on a mismatch instead of sending a guess.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import { namedInside, reallyInside } from '../../utils/inside-folder.js';
import { localPathProblem } from '../../utils/local-path.js';
import { Logger } from '../../utils/logger.js';
import { currentToolBudget } from '../../utils/tool-budget-context.js';
import { findPhotoCraftCli, type PhotoCraftCli } from './detect.js';
import { ADJUSTMENT_KINDS, history, type Step } from '../../editors/photocraft/steps.js';

const logger = new Logger('PhotoCraft');

/** How long one PhotoCraft call may take before the engine stops waiting, ms. */
export interface CallLimits {
  /** In the window, or when it can't be told: a call this long is most likely behind a dialog. */
  windowMs: number;
  /** Headless: no dialog can open, so a long call is a long job (a big save). */
  headlessMs: number;
}

const CALL_LIMITS: CallLimits = { windowMs: 60_000, headlessMs: 600_000 };

/** The longest delay a timer takes; a longer one fires at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** The MCP client's timeout: its own code, or JSON-RPC's (-32001) from an older client or server. */
function isTimeout(e: unknown): boolean {
  const code = (e as { code?: unknown } | null)?.code;
  if (code === 'REQUEST_TIMEOUT' || code === -32001) return true;
  return e instanceof Error && /-32001(?!\d)/.test(e.message);
}

/** Whether two folder paths name one folder; Windows ignores letter case. */
function sameFolder(a: string, b: string): boolean {
  const [x, y] = [resolve(a), resolve(b)];
  return x === y || (process.platform === 'win32' && x.toLowerCase() === y.toLowerCase());
}

/** "a minute", "10 minutes", "45 seconds". */
function waited(ms: number): string {
  if (ms < 60_000) return `${Math.max(1, Math.round(ms / 1000))} seconds`;
  const min = Math.round(ms / 60_000);
  return min === 1 ? 'a minute' : `${min} minutes`;
}

export class PhotoCraftError extends Error {
  constructor(
    message: string,
    readonly code:
      | 'not_configured'
      | 'not_connected'
      | 'contract'
      | 'dialog_open'
      | 'command_failed'
      | 'bad_input' = 'command_failed'
  ) {
    super(message);
    this.name = 'PhotoCraftError';
  }
}

/** The engine stopped waiting for a call; PhotoCraft goes on with it, so its outcome is unknown. */
export class PhotoCraftUnansweredError extends PhotoCraftError {}

/**
 * - auto: `photocraft-cli mcp`, which works in the open PhotoCraft window when the person lets
 *   agents use it (ArtCraft Launcher › Settings › AI agents) and headless otherwise. The default.
 * - bridge: a PhotoCraft started with `--control <port>`, reached through that port.
 * - headless: never the window.
 */
export type PhotoCraftMode = 'auto' | 'bridge' | 'headless';

export interface PhotoCraftConfig {
  cli: string;
  /** Arguments before the CLI's own: `['--cli']` when `cli` is a PhotoCraft AppImage. */
  cliPrefixArgs?: string[];
  mode: PhotoCraftMode;
  /** Bridge: the app's control port. */
  port?: number;
  /** Bridge: the token file the app was started with. */
  tokenFile?: string;
  /**
   * Where this engine writes files PhotoCraft must open (AI masks) and where exports go.
   * PhotoCraft must also be allowed to READ it (one of its read roots).
   */
  writeRoot: string;
  /** The folders PhotoCraft may read. Bridge: as the person set them in the window. */
  readRoots: string[];
}

/**
 * The PhotoCraft command ids the engine depends on, pinned. `connect()` reads `command_list` and
 * records which of these are missing; `run` refuses a step whose id this PhotoCraft lacks.
 */
export const PINNED_COMMANDS = [
  'history.newSnapshot',
  'history.selectSnapshot',
  'select.loadSelection',
  'select.modify.feather',
  'select.inverse',
  'select.deselect',
  'select.all',
  'select.sky',
  'select.subject',
  'file.close',
  ...ADJUSTMENT_KINDS.map((k) => `layer.newAdjustmentLayer.${k}`),
] as const;

export interface PhotoCraftConfigDeps {
  /** Defaults to `findPhotoCraftCli` over the given environment. */
  find?: (env: Record<string, string | undefined>) => PhotoCraftCli | null;
  /** Defaults to `os.homedir()`. */
  homedir?: string;
  /** Whose path rules the settings are checked against; defaults to `process.platform`. */
  platform?: string;
}

/** What `EDITMAMEI_PHOTOCRAFT` says: switched on by hand, switched off, or nothing. */
export function photoCraftSwitch(env: Record<string, string | undefined>): 'on' | 'off' | 'unset' {
  const raw = (env.EDITMAMEI_PHOTOCRAFT ?? '').trim().toLowerCase();
  if (!raw) return 'unset';
  return ['0', 'off', 'false', 'no'].includes(raw) ? 'off' : 'on';
}

/**
 * The configuration, or null when PhotoCraft is not used. With `EDITMAMEI_PHOTOCRAFT` unset,
 * PhotoCraft is used when it is installed (mode `auto`), as GIMP is; `off` turns it off. Whether the
 * `editor` pin allows it is decided before this (`photoCraftAllowed`).
 *
 * Unless the settings name them, PhotoCraft may read from the home folder and write only to
 * `Pictures/Editmamei`: the engine hands these folders to PhotoCraft when it starts it, so they
 * bound what PhotoCraft can write without anyone choosing them.
 *
 * `bridge` (PhotoCraft's control server) is chosen by name, or by a control port with any other
 * "on" value, which is how it was switched on before `auto` existed.
 */
export function photoCraftConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
  deps: PhotoCraftConfigDeps = {}
): PhotoCraftConfig | null {
  const modeRaw = (env.EDITMAMEI_PHOTOCRAFT ?? '').trim().toLowerCase();
  const platform = deps.platform ?? process.platform;
  if (photoCraftSwitch(env) === 'off') return null;
  const find = deps.find ?? ((e) => findPhotoCraftCli({ env: e }));
  const named = env.EDITMAMEI_PHOTOCRAFT_CLI?.trim();
  let cli: PhotoCraftCli | null;
  let mode: PhotoCraftMode;
  if (!modeRaw) {
    cli = find(env);
    if (!cli) return null;
    mode = 'auto';
  } else {
    // Switched on by hand: a CLI that can't be found is reported when the engine connects. A
    // named path that isn't absolute and local is passed over (find warns and searches on).
    cli =
      named && !localPathProblem(named, platform)
        ? { command: named, prefixArgs: [], source: 'env' }
        : find(env);
    mode =
      modeRaw === 'headless'
        ? 'headless'
        : modeRaw === 'bridge' || (modeRaw !== 'auto' && env.EDITMAMEI_PHOTOCRAFT_PORT?.trim())
          ? 'bridge'
          : 'auto';
  }
  const command =
    cli?.command ?? (process.platform === 'win32' ? 'photocraft-cli.exe' : 'photocraft-cli');
  const home = deps.homedir ?? homedir();
  const readRoots = (env.EDITMAMEI_PHOTOCRAFT_READ_ROOTS ?? '')
    .split(delimiter)
    .map((s) => s.trim())
    .filter((s) => s && localFolder('EDITMAMEI_PHOTOCRAFT_READ_ROOTS', s, platform));
  const namedWrite = env.EDITMAMEI_PHOTOCRAFT_WRITE_ROOT?.trim();
  const port = Number(env.EDITMAMEI_PHOTOCRAFT_PORT ?? 0) || undefined;
  return {
    cli: command,
    cliPrefixArgs: cli?.prefixArgs.length
      ? cli.prefixArgs
      : /\.appimage$/i.test(command)
        ? ['--cli']
        : [],
    mode,
    port,
    tokenFile: env.EDITMAMEI_PHOTOCRAFT_TOKEN_FILE?.trim() || undefined,
    writeRoot:
      namedWrite && localFolder('EDITMAMEI_PHOTOCRAFT_WRITE_ROOT', namedWrite, platform)
        ? namedWrite
        : join(home, 'Pictures', 'Editmamei'),
    readRoots: readRoots.length ? readRoots : [home],
  };
}

/** Whether a folder setting is an absolute local path; warns and passes it over when not. */
function localFolder(setting: string, value: string, platform: string): boolean {
  const problem = localPathProblem(value, platform);
  if (problem)
    logger.warn(`ignoring ${value} in ${setting} (${problem}): it must be an absolute local path`);
  return !problem;
}

/** `photocraft-cli` where PhotoCraft's packages put it, else its bare name (which is never started, see `cliToStart`). */
export function defaultCliPath(env: Record<string, string | undefined>): string {
  return (
    findPhotoCraftCli({ env })?.command ??
    (process.platform === 'win32' ? 'photocraft-cli.exe' : 'photocraft-cli')
  );
}

/**
 * The arguments `photocraft-cli` is started with. Folders go only where the CLI takes them:
 * bridge refuses them (the window's own settings apply). The write folder is also a read folder,
 * since PhotoCraft opens files the engine writes there (AI masks).
 */
export function photoCraftCliArgs(config: PhotoCraftConfig): string[] {
  const prefix = config.cliPrefixArgs ?? [];
  if (config.mode === 'bridge') {
    return [
      ...prefix,
      'mcp',
      '--bridge',
      `127.0.0.1:${config.port}`,
      ...(config.tokenFile ? ['--control-token-file', config.tokenFile] : []),
    ];
  }
  const roots = [
    ...config.readRoots.flatMap((r) => ['--automation-read-root', r]),
    ...(config.writeRoot ? ['--automation-read-root', config.writeRoot] : []),
    ...(config.writeRoot ? ['--automation-write-root', config.writeRoot] : []),
  ];
  return config.mode === 'headless'
    ? [...prefix, 'mcp', '--headless', '--no-gpu', ...roots]
    : // auto: the window when the person allows it; never start the app, serve headless instead.
      [...prefix, 'mcp', '--when-closed', 'headless', '--no-gpu', ...roots];
}

/** A document as PhotoCraft's session lists it. */
export interface PhotoCraftDocument {
  index: number;
  name: string;
  width: number;
  height: number;
  dirty: boolean;
  path: string | null;
}

/** What a tool call returned, decoded. */
export interface CallOutcome<T = unknown> {
  data: T;
  images: Array<{ data: string; mimeType: string }>;
}

/** The narrow surface the verbs need: lets tests inject a fake without a PhotoCraft install. */
export interface PhotoCraftLink {
  /** `timeoutMs`: how long to wait for the answer (the client's own default when left out). */
  callTool(name: string, args: Record<string, unknown>, timeoutMs?: number): Promise<CallOutcome>;
  /** Whether PhotoCraft offers this tool in this session; absent when the link can't tell. */
  hasTool?(name: string): boolean;
  close(): Promise<void>;
  serverVersion(): string | null;
}

/** A document's History rows as doc_inspect lists them (up to the current one), and its revision. */
export interface HistoryRead {
  names: string[];
  /** PhotoCraft's change counter: at least one step per row added, more for changes with none. */
  revision: number;
}

/**
 * The History rows each verb call added to a document, so undo takes back whole calls. PhotoCraft
 * keeps 50 states and then drops the oldest row, so positions drift: counts, not positions.
 */
export interface CallHistory {
  /** Rows each undoable call added, oldest first. */
  done: number[];
  /** Rows each undone call had added, the next to redo last. */
  undone: number[];
  /** The History as the last tracked call left it. */
  last?: HistoryRead;
  /** A call before `done` added rows that couldn't be counted: undo can't reach past it. */
  lost?: boolean;
  /** PhotoCraft left a call before `done` unanswered: whether it landed is unknown. */
  unanswered?: boolean;
}

/**
 * How many rows a call added, from the History before and after it. The old rows survive the call,
 * shifted left by however many PhotoCraft dropped from the start (only once the History is full).
 * Rows with the same names can fit more than one shift: the revision bounds the count, and a count
 * that still can't be told is undefined.
 */
export function rowsAdded(before: HistoryRead, after: HistoryRead): number | undefined {
  const bound =
    Number.isFinite(before.revision) && Number.isFinite(after.revision)
      ? after.revision - before.revision
      : Infinity;
  const found = new Set<number>();
  for (let shift = 0; shift < before.names.length; shift++) {
    if (shift > 0 && after.names.length < before.names.length) break;
    const kept = before.names.slice(shift);
    if (kept.length > after.names.length) continue;
    if (!kept.every((n, i) => after.names[i] === n)) continue;
    const added = after.names.length - kept.length;
    if (added <= bound) found.add(added);
  }
  return found.size === 1 ? [...found][0] : undefined;
}

export function sameHistory(a: HistoryRead | undefined, b: HistoryRead | undefined): boolean {
  return (
    a !== undefined &&
    b !== undefined &&
    a.names.length === b.names.length &&
    a.names.every((n, i) => b.names[i] === n)
  );
}

/** A checkpoint made through Editmamei: PhotoCraft does not list its snapshots. */
export interface KeptCheckpoint {
  checkpoint_id: string;
  created_at: string;
}

export interface PhotoCraftBackendDeps {
  /** Opens the MCP link (default: spawn `photocraft-cli mcp …` over stdio). */
  openLink?: (config: PhotoCraftConfig) => Promise<PhotoCraftLink>;
  /** Shorter waits, for tests. */
  limits?: Partial<CallLimits>;
}

/**
 * The backend whose verb call the running code belongs to. One storage for all backends: Node 22
 * pays for every live storage on every promise.
 */
const openCall = new AsyncLocalStorage<PhotoCraftBackend>();

export class PhotoCraftBackend {
  readonly config: PhotoCraftConfig;
  private readonly openLink: (config: PhotoCraftConfig) => Promise<PhotoCraftLink>;
  private link: PhotoCraftLink | null = null;
  private connecting: Promise<PhotoCraftLink> | null = null;
  /** The write folder PhotoCraft last reported; undefined until connected or when unknown. */
  private grantedWriteRoot: string | undefined;
  /** The read folders PhotoCraft last reported; undefined until connected or when unknown. */
  private grantedReadRoots: string[] | undefined;
  /** Every command id PhotoCraft listed at connect time. */
  private known = new Set<string>();
  /** Pinned ids PhotoCraft did not list (a version drift). */
  missing: string[] = [];
  /** Calls are serialized: one editor, one queue (as the Photoshop and GIMP paths do). */
  private queue: Promise<unknown> = Promise.resolve();
  /** The document the last `target` made active. */
  private activeIndex: number | null = null;
  /** The rows each verb call added, by document index (see `CallHistory`). */
  private readonly calls = new Map<number, CallHistory>();
  /** The checkpoints of each document, oldest first, by document index. */
  private readonly checkpoints = new Map<number, { name: string; kept: KeptCheckpoint[] }>();
  /** Inside a verb call: whether it has read the History yet. null: no verb call is open. */
  private callMarked: boolean | null = null;
  /** The History before the open call's first run, and the document it ran on. */
  private pending: { index: number; before: HistoryRead } | null = null;
  /**
   * Verb calls run one at a time: a call makes its document active, then runs against "the active
   * document", so two calls interleaved would land in each other's documents (and undo units).
   */
  private calling: Promise<unknown> = Promise.resolve();
  private readonly limits: CallLimits;
  /** A call in the open verb call went unanswered: PhotoCraft may still finish it. */
  private unanswered = false;

  constructor(config: PhotoCraftConfig, deps: PhotoCraftBackendDeps = {}) {
    this.config = config;
    this.openLink = deps.openLink ?? openStdioLink;
    this.limits = { ...CALL_LIMITS, ...deps.limits };
  }

  get connected(): boolean {
    return this.link !== null;
  }

  get version(): string | null {
    return this.link?.serverVersion() ?? null;
  }

  /** Connect (once) and run the command-id contract check. */
  async connect(): Promise<PhotoCraftLink> {
    if (this.link) return this.link;
    if (!this.connecting) {
      this.connecting = (async () => {
        const link = await this.openLink(this.config);
        try {
          const listed = await link.callTool('command_list', { compact: true });
          const rows = Array.isArray(listed.data) ? (listed.data as Array<{ id?: string }>) : [];
          this.known = new Set(rows.map((r) => String(r.id)));
          this.missing = PINNED_COMMANDS.filter((id) => !this.known.has(id));
          if (this.missing.length) {
            logger.warn(`PhotoCraft lacks pinned commands: ${this.missing.join(', ')}`);
          }
          await this.readGrantedFolders(link);
        } catch (e) {
          await link.close().catch(() => undefined);
          if (isTimeout(e)) {
            throw new PhotoCraftError(
              'PhotoCraft started but did not answer. If its window is open, a dialog there may be waiting: close it, then try again.',
              'not_connected'
            );
          }
          throw e;
        }
        this.link = link;
        // Another PhotoCraft may answer now, with other documents.
        this.checkpoints.clear();
        return link;
      })().finally(() => {
        this.connecting = null;
      });
    }
    return this.connecting;
  }

  /** Whether this runs inside a verb call: a call nested in one is part of it instead of waiting. */
  private inCall(): boolean {
    return openCall.getStore() === this;
  }

  /**
   * The folders PhotoCraft actually lets this session read and write, as its `agent_folders`
   * reports them. In the PhotoCraft window the app's own folder settings apply, not the ones the
   * engine passed, so the engine keeps to what PhotoCraft allows. Read in auto mode only: headless
   * gets the engine's folders, and bridge users name the window's folders in the settings. A
   * PhotoCraft without the tool keeps the configured folders; a report with no write folder means
   * none (writes are then refused with a reason).
   */
  private async readGrantedFolders(link: PhotoCraftLink): Promise<void> {
    this.grantedWriteRoot = undefined;
    this.grantedReadRoots = undefined;
    if (this.config.mode !== 'auto') return;
    let data: unknown;
    try {
      data = (await link.callTool('agent_folders', {})).data;
    } catch {
      return;
    }
    this.takeGrantedFolders(data);
  }

  /** Keep what an `agent_folders` report says; what it leaves out stays as it was. */
  private takeGrantedFolders(data: unknown): void {
    if (typeof data !== 'object' || data === null) return;
    if ('read_folders' in data && Array.isArray(data.read_folders)) {
      this.grantedReadRoots = data.read_folders.filter(
        (f): f is string => typeof f === 'string' && !localPathProblem(f)
      );
    }
    if (!('write_folder' in data)) return;
    const named = typeof data.write_folder === 'string' ? data.write_folder.trim() : '';
    // Only an absolute local folder: anything else can't bound a write, so it counts as none.
    const granted = named && !localPathProblem(named) ? named : '';
    const before = this.writeRoot;
    if (granted !== before) {
      logger.info(
        granted
          ? `PhotoCraft writes to ${granted} (its own setting), not ${before}`
          : 'PhotoCraft grants this session no write folder'
      );
    }
    this.grantedWriteRoot = granted;
  }

  /** Where this session's files go: the folder PhotoCraft granted, else the configured one. */
  get writeRoot(): string {
    return this.grantedWriteRoot ?? this.config.writeRoot;
  }

  /**
   * The folders this session may read from: those PhotoCraft granted, else the configured ones. The
   * write folder is always one of them, as it is for PhotoCraft (see photoCraftCliArgs).
   */
  get readRoots(): string[] {
    const roots = this.grantedReadRoots ?? this.config.readRoots;
    const own = this.writeRoot;
    return own && !roots.some((r) => sameFolder(r, own)) ? [...roots, own] : [...roots];
  }

  async close(): Promise<void> {
    const l = this.link;
    this.link = null;
    if (l) await l.close().catch(() => undefined);
  }

  hasCommand(id: string): boolean {
    return this.known.has(id);
  }

  /** Refuse when a pinned id this verb needs is missing from the running PhotoCraft. */
  requireCommands(ids: readonly string[]): void {
    const absent = ids.filter((id) => this.link && !this.known.has(id));
    if (absent.length) {
      throw new PhotoCraftError(
        `This PhotoCraft (${this.version ?? 'unknown version'}) has no ${absent.join(', ')}; ` +
          'the verb was written for a version that had it. Nothing was changed.',
        'contract'
      );
    }
  }

  /**
   * Whether this session is PhotoCraft's window. In auto mode PhotoCraft decides: only the window
   * offers control_call, and only the window puts its own folder setting in place of the folder
   * the engine passed. A session that shows neither sign of one or the other is `unsure`.
   */
  private sessionKind(link: PhotoCraftLink): 'window' | 'headless' | 'unsure' {
    if (this.config.mode === 'bridge') return 'window';
    if (this.config.mode === 'headless') return 'headless';
    if (link.hasTool?.('control_call')) return 'window';
    const ours =
      !!this.grantedWriteRoot &&
      !!this.config.writeRoot &&
      sameFolder(this.grantedWriteRoot, this.config.writeRoot);
    // agent_folders listed: the tool list was read, so the missing control_call means something.
    return ours && link.hasTool?.('agent_folders') ? 'headless' : 'unsure';
  }

  /** Whether this session is known to be headless, and not PhotoCraft's window. */
  async isHeadless(): Promise<boolean> {
    return this.sessionKind(await this.connect()) === 'headless';
  }

  /**
   * How long the next call may take. Headless, a host that lets the work outlast its reply
   * (`waitDeadline`) decides; a tool's own `deadline` does not, because PhotoCraft finishes a call
   * the engine stops waiting for, and the outcome would go unreported.
   */
  private callLimit(link: PhotoCraftLink): number {
    if (this.sessionKind(link) !== 'headless') return this.limits.windowMs;
    // The rest of a verb call that already went unanswered (its clean-up) doesn't wait that long again.
    if (this.unanswered && this.inCall()) return this.limits.windowMs;
    const until = currentToolBudget()?.waitDeadline;
    if (until === undefined || !Number.isFinite(until)) return this.limits.headlessMs;
    return Math.min(Math.max(until - Date.now(), this.limits.windowMs), MAX_TIMER_MS);
  }

  /** Call one PhotoCraft MCP tool, serialized behind every earlier call. */
  call<T = unknown>(tool: string, args: Record<string, unknown> = {}): Promise<CallOutcome<T>> {
    const run = async (): Promise<CallOutcome<T>> => {
      const link = await this.connect();
      const limit = this.callLimit(link);
      try {
        return (await link.callTool(tool, args, limit)) as CallOutcome<T>;
      } catch (e) {
        if (e instanceof PhotoCraftError) throw e;
        // A broken pipe means PhotoCraft (or its CLI) went away: drop the link so the next call
        // reconnects instead of failing forever.
        const msg = e instanceof Error ? e.message : String(e);
        // The wait is over, not the call: PhotoCraft goes on with it. Headless that is a long
        // job; in the window it is most likely a dialog waiting for the person.
        if (isTimeout(e)) {
          if (this.inCall()) this.unanswered = true;
          const kind = this.sessionKind(link);
          throw new PhotoCraftUnansweredError(
            `PhotoCraft did not answer ${tool} within ${waited(limit)}. ` +
              (kind === 'window'
                ? 'A dialog may be open in the PhotoCraft window: ask the person to close it, then check the document before trying again.'
                : kind === 'unsure'
                  ? 'It may still be working, or, if the PhotoCraft window is open, a dialog there may be waiting: check the document before trying again.'
                  : 'It may still be working: check the document before trying again.'),
            kind === 'window' ? 'dialog_open' : 'command_failed'
          );
        }
        if (/closed|EPIPE|not connected|ECONNRESET|exited/i.test(msg)) {
          this.link = null;
          throw new PhotoCraftError(`Lost the connection to PhotoCraft: ${msg}`, 'not_connected');
        }
        throw e;
      }
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => undefined);
    return p;
  }

  /**
   * Run steps on the active document as one unit, and return each step's result. With more than
   * one step, a history snapshot comes first and any failure puts the document back to it
   * (PhotoCraft's own batch has no rollback); the snapshot is deleted once the steps succeed.
   */
  async run(label: string, steps: readonly Step[]): Promise<unknown[]> {
    if (!steps.length) return [];
    // A run outside any verb call (the raw escape hatch) is a call of its own.
    if (!this.inCall()) return this.verbCall(() => this.run(label, steps));
    await this.connect();
    this.requireCommands(steps.map((s) => s.id));
    await this.markHistory();
    return this.runSteps(label, steps);
  }

  /**
   * Run `fn` as one verb call: however many runs it makes, undo takes it back in one step, and a
   * call that fails part way is stepped back to where it began, unless PhotoCraft left a call in it
   * unanswered (it may still be working on the document). Calls wait for each other; a call
   * made inside one is part of it.
   */
  verbCall<T>(fn: () => Promise<T>): Promise<T> {
    if (this.inCall()) return fn();
    const whole = () =>
      openCall.run(this, async () => {
        this.callMarked = false;
        this.unanswered = false;
        let failed = false;
        try {
          return await fn();
        } catch (e) {
          failed = true;
          throw e;
        } finally {
          this.callMarked = null;
          await this.settleHistory(failed);
        }
      });
    const p = this.calling.then(whole, whole);
    this.calling = p.catch(() => undefined);
    return p;
  }

  /** The active document's History now. */
  async readHistory(): Promise<HistoryRead> {
    const d =
      (await this.call<{ history?: string[]; revision?: number }>('doc_inspect', {})).data ?? {};
    return { names: (d.history ?? []).map(String), revision: Number(d.revision ?? NaN) };
  }

  /**
   * The verb calls that can be undone and redone in document `index` (made active first). When the
   * History changed since the last tracked call (an edit by hand), the record is dropped and
   * `changed` is set: undoing would take back someone else's work.
   */
  async callHistory(index: number): Promise<{ calls?: CallHistory; changed: boolean }> {
    const h = this.calls.get(index);
    if (!h) return { changed: false };
    // No edit counted since a call went unanswered: there is no History to compare with.
    if (!h.last) return { calls: h, changed: false };
    if (sameHistory(h.last, await this.readHistory())) return { calls: h, changed: false };
    this.calls.delete(index);
    return { changed: true };
  }

  /** How many verb calls can be undone in document `index`, from the record alone. */
  undoable(index: number): number {
    return this.calls.get(index)?.done.length ?? 0;
  }

  /** Drop every document's record: closing a document renumbers the ones after it. */
  forgetHistory(): void {
    this.calls.clear();
    this.checkpoints.clear();
  }

  /** The checkpoints of a document, oldest first. */
  checkpointsOf(doc: { index: number; name: string }): readonly KeptCheckpoint[] {
    const had = this.checkpoints.get(doc.index);
    // Another name: a document closed by hand renumbered the rest, so this list is another's.
    return had?.name === doc.name ? had.kept : [];
  }

  keepCheckpoint(doc: { index: number; name: string }, id: string): void {
    const kept = [
      ...this.checkpointsOf(doc),
      { checkpoint_id: id, created_at: new Date().toISOString() },
    ];
    this.checkpoints.set(doc.index, { name: doc.name, kept });
  }

  dropCheckpoint(doc: { index: number; name: string }, id: string): void {
    const kept = this.checkpointsOf(doc).filter((c) => c.checkpoint_id !== id);
    this.checkpoints.set(doc.index, { name: doc.name, kept });
  }

  private async markHistory(): Promise<void> {
    if (this.callMarked === true || this.activeIndex === null) return;
    const index = this.activeIndex;
    const before = await this.readHistory();
    const h = this.calls.get(index);
    // Changed since our last call: what is on top isn't ours any more.
    if (h?.last && !sameHistory(h.last, before)) this.calls.delete(index);
    this.pending = { index, before };
    if (this.callMarked === false) this.callMarked = true;
  }

  /**
   * Record the rows the call added. A failed call is stepped back over every row it added (the
   * runs that succeeded before the failure too), so the document is as it was before the call and
   * the record as it was before it.
   */
  private async settleHistory(failed: boolean): Promise<void> {
    const p = this.pending;
    this.pending = null;
    if (!p) return;
    // Which rows an unanswered call adds is unknown until it ends: nothing to step back or count.
    if (this.unanswered) {
      this.calls.set(p.index, { done: [], undone: [], unanswered: true });
      return;
    }
    try {
      if (this.activeIndex !== p.index) await this.activate(p.index);
      let now = await this.readHistory();
      let added = rowsAdded(p.before, now);
      let steppedBack = false;
      if (failed && added !== undefined && added > 0) {
        const back = history.selectState(now.names.length - 1 - added);
        await this.command(back.id, back.params);
        now = await this.readHistory();
        added = 0;
        steppedBack = true;
      }
      if (added === undefined) {
        this.calls.set(p.index, { done: [], undone: [], last: now, lost: true });
        return;
      }
      const h = this.calls.get(p.index) ?? { done: [], undone: [] };
      // The rows of a failed call took the place of the undone ones: redo would bring those back.
      if (steppedBack) h.undone = [];
      if (added > 0) {
        h.done.push(added);
        h.undone = [];
      }
      h.last = now;
      this.calls.set(p.index, h);
    } catch {
      if (this.unanswered) this.calls.set(p.index, { done: [], undone: [], unanswered: true });
      else this.calls.delete(p.index);
    }
  }

  private async runSteps(label: string, steps: readonly Step[]): Promise<unknown[]> {
    if (steps.length === 1) return [await this.command(steps[0].id, steps[0].params)];
    this.requireCommands(['history.newSnapshot', 'history.selectSnapshot']);
    const before = history.newSnapshot(`Before ${label}`);
    const snap = await this.command<{ snapshot: number }>(before.id, before.params);
    type BatchOutcome = {
      completed?: number;
      failed?: number;
      results?: Array<{ ok: boolean; error?: string; result?: unknown }>;
    };
    let outcome: BatchOutcome = {};
    let failure: string | null = null;
    try {
      outcome = (await this.call<BatchOutcome>('command_batch', { steps })).data ?? {};
      const bad = outcome.results?.findIndex((r) => !r.ok) ?? -1;
      if ((outcome.failed ?? 0) > 0 || bad >= 0) {
        const i = bad >= 0 ? bad : (outcome.completed ?? 0);
        failure = `step ${i + 1} (${steps[i]?.id}) failed: ${outcome.results?.[i]?.error ?? 'unknown error'}`;
      }
    } catch (e) {
      // Unanswered, not failed: a roll back now would land after the steps, whenever they end.
      if (e instanceof PhotoCraftUnansweredError) throw e;
      failure = e instanceof Error ? e.message : String(e);
    }
    const drop = history.deleteSnapshot(snap.snapshot);
    if (failure) {
      const back = history.selectSnapshot(snap.snapshot);
      await this.command(back.id, back.params);
      if (this.hasCommand(drop.id)) await this.command(drop.id, drop.params).catch(() => undefined);
      throw new PhotoCraftError(
        `${failure}. ` +
          (this.unanswered
            ? 'These steps were rolled back, but PhotoCraft left an earlier part of this call unanswered: check the document before trying again.'
            : 'Rolled back: the document is as it was before this call.'),
        'command_failed'
      );
    }
    if (this.hasCommand(drop.id)) await this.command(drop.id, drop.params).catch(() => undefined);
    return (outcome.results ?? []).map((r) => r.result);
  }

  /**
   * Make the document (index, name, or the active one when left out) active before changing it, refusing while a dialog is open in the
   * person's window.
   */
  async editing(document?: unknown): Promise<PhotoCraftDocument> {
    await this.ensureNoDialog();
    return this.target(document);
  }

  /**
   * Call `doc_export` or `doc_save` with a JPEG/WebP `quality` where this session takes one. The
   * PhotoCraft window exports with its own settings and refuses a quality: bridge never sends one,
   * and in auto mode (the window or headless, decided by PhotoCraft) a refused quality is sent
   * again without it. `qualityApplied` says whether the quality was used.
   */
  async exportCall<T = unknown>(
    tool: 'doc_export' | 'doc_save',
    params: Record<string, unknown>,
    quality: number | undefined
  ): Promise<{ outcome: CallOutcome<T>; qualityApplied: boolean }> {
    if (quality === undefined || this.config.mode === 'bridge') {
      return { outcome: await this.call<T>(tool, params), qualityApplied: false };
    }
    if (this.config.mode === 'headless') {
      return { outcome: await this.call<T>(tool, { ...params, quality }), qualityApplied: true };
    }
    try {
      return { outcome: await this.call<T>(tool, { ...params, quality }), qualityApplied: true };
    } catch (e) {
      if (!(e instanceof PhotoCraftError && /quality/i.test(e.message))) throw e;
      return { outcome: await this.call<T>(tool, params), qualityApplied: false };
    }
  }

  /** Run one engine command by id. */
  async command<T = unknown>(id: string, params: Record<string, unknown> = {}): Promise<T> {
    return (await this.call<T>('command_run', { id, params })).data;
  }

  /** The open documents and which is active. */
  async session(): Promise<{ active: number | null; documents: PhotoCraftDocument[] }> {
    if (this.config.mode === 'bridge') {
      const ui = (
        await this.call<{ session?: SessionShape }>('control_call', { method: 'ui.inspect' })
      ).data;
      return normalizeSession(ui?.session);
    }
    return normalizeSession((await this.call<SessionShape>('session_list', {})).data);
  }

  /**
   * Refuse to act while a dialog is up in the person's window. Answering a dialog the person may
   * be reading (an unsaved-changes prompt, say) is theirs to do, not ours. Checked in bridge
   * mode, and in auto mode whenever PhotoCraft offers its window inspector (a session attached
   * to the window); a headless session has no window and no dialogs. Where the window can't be
   * inspected, a call that stalls behind a dialog ends with a refusal (see call).
   */
  async ensureNoDialog(): Promise<void> {
    if (this.config.mode === 'headless') return;
    if (this.config.mode === 'auto' && !(await this.connect()).hasTool?.('control_call')) return;
    const ui = (
      await this.call<{ dialogs?: Array<{ id: string; key: string | null }> }>('control_call', {
        method: 'ui.inspect',
      })
    ).data;
    const open = ui?.dialogs ?? [];
    if (open.length) {
      const names = open.map((d) => d.key ?? `dialog ${d.id}`).join(', ');
      throw new PhotoCraftError(
        `A dialog is open in PhotoCraft (${names}). Ask the person to close it, then try again. Nothing was changed.`,
        'dialog_open'
      );
    }
  }

  /** Make `index` the active document (the tab in the window; the session headless). */
  async activate(index: number): Promise<void> {
    if (this.config.mode === 'bridge') {
      await this.call('ui_menu_invoke', { id: `window.document.${index}` });
    } else {
      await this.call('doc_select', { index });
    }
    this.activeIndex = index;
  }

  /**
   * Resolve a `document` argument (index, name, or omitted = active) to an index and make it
   * active, so every following command lands on it.
   */
  async target(document: unknown): Promise<PhotoCraftDocument> {
    const s = await this.session();
    if (!s.documents.length) {
      throw new PhotoCraftError(
        'No document is open in PhotoCraft. Open one with open_photo.',
        'bad_input'
      );
    }
    let doc: PhotoCraftDocument | undefined;
    if (document === undefined || document === null || document === '') {
      doc = s.documents.find((d) => d.index === s.active) ?? s.documents[s.documents.length - 1];
    } else if (typeof document === 'number') {
      doc = s.documents.find((d) => d.index === document);
    } else {
      const want = String(document).toLowerCase();
      doc = s.documents.find((d) => d.name.toLowerCase() === want);
    }
    if (!doc) {
      throw new PhotoCraftError(
        `No open document matches ${JSON.stringify(document)}. Open: ${s.documents.map((d) => `${d.index}: ${d.name}`).join('; ')}`,
        'bad_input'
      );
    }
    if (s.active !== doc.index) await this.activate(doc.index);
    this.activeIndex = doc.index;
    return doc;
  }

  /** A path under the write folder (created by the caller as needed). */
  writePath(...parts: string[]): string {
    if (!this.writeRoot) {
      throw new PhotoCraftError(
        "PhotoCraft has no folder this session may write to. In the PhotoCraft window, set one in PhotoCraft's AI agent settings; " +
          'otherwise set EDITMAMEI_PHOTOCRAFT_WRITE_ROOT.',
        'not_configured'
      );
    }
    return join(this.writeRoot, ...parts);
  }

  /**
   * True when `p` is inside the write folder, by name and with its links followed (exports may only
   * go there). The engine moves finished files into place itself, so it holds PhotoCraft's own line.
   */
  insideWriteRoot(p: string): boolean {
    if (!this.writeRoot) return false;
    const full = resolve(isAbsolute(p) ? p : join(this.writeRoot, p));
    return namedInside(this.writeRoot, full) && reallyInside(this.writeRoot, full);
  }

  /**
   * True when the absolute path `p` is inside a folder this session may read, by name and with its
   * links followed. Goes by PhotoCraft's last report: `mayRead` asks for a new one first.
   */
  insideReadRoots(p: string): boolean {
    const full = resolve(p);
    return this.readRoots.some((root) => namedInside(root, full) && reallyInside(root, full));
  }

  /**
   * `insideReadRoots` by the folders PhotoCraft allows now: the person can change them in its window
   * at any time, also because a refusal told them to. The engine has to hold this line for a file it
   * reads itself: PhotoCraft holds it only for the files it opens.
   */
  async mayRead(p: string): Promise<boolean> {
    await this.connect();
    if (this.grantedReadRoots) this.takeGrantedFolders((await this.call('agent_folders')).data);
    return this.insideReadRoots(p);
  }

  /**
   * Whether `readRoots` are the folders PhotoCraft itself goes by: headless it gets the engine's,
   * and otherwise only its own report tells. Where it gave none, its answer to a file decides.
   */
  get knowsReadRoots(): boolean {
    return this.config.mode === 'headless' || this.grantedReadRoots !== undefined;
  }

  /** What to say about a `file_path` outside `readRoots`; `after` says what was left alone. */
  outsideReadRoots(after: string): string {
    return (
      `file_path is outside the folders PhotoCraft may read (${this.readRoots.join(', ') || 'none'}). ${after} ` +
      'Move the file into one of them, or allow its folder: with the setting EDITMAMEI_PHOTOCRAFT_READ_ROOTS, ' +
      "or in PhotoCraft's AI agent settings while its window is open."
    );
  }
}

interface SessionShape {
  active?: number | null;
  documents?: Array<Partial<PhotoCraftDocument>>;
}

function normalizeSession(s: SessionShape | undefined): {
  active: number | null;
  documents: PhotoCraftDocument[];
} {
  const documents = (s?.documents ?? []).map((d) => ({
    index: Number(d.index),
    name: String(d.name ?? ''),
    width: Number(d.width ?? 0),
    height: Number(d.height ?? 0),
    dirty: Boolean(d.dirty),
    path: (d.path as string | null | undefined) ?? null,
  }));
  return { active: typeof s?.active === 'number' ? s.active : null, documents };
}

/**
 * The configuration with a full path to start. A bare name means PhotoCraft was not found, so it is
 * looked for again (it may be installed since) and never started by that name: Windows looks in the
 * folder the server was started in before PATH.
 */
export function cliToStart(
  config: PhotoCraftConfig,
  find: () => PhotoCraftCli | null = findPhotoCraftCli
): PhotoCraftConfig {
  if (isAbsolute(config.cli)) {
    if (existsSync(config.cli)) return config;
    throw new PhotoCraftError(`photocraft-cli was not found at ${config.cli}.`, 'not_configured');
  }
  const cli = find();
  if (!cli) {
    throw new PhotoCraftError(
      'PhotoCraft was not found on this computer. Install it, or set EDITMAMEI_PHOTOCRAFT_CLI to the full path of photocraft-cli.',
      'not_configured'
    );
  }
  return { ...config, cli: cli.command, cliPrefixArgs: cli.prefixArgs };
}

/** Spawn `photocraft-cli mcp …` and connect an MCP client to it over stdio. */
async function openStdioLink(given: PhotoCraftConfig): Promise<PhotoCraftLink> {
  let config = given;
  if (config.mode === 'bridge' && !config.port) {
    throw new PhotoCraftError(
      'EDITMAMEI_PHOTOCRAFT_PORT is not set: bridge mode needs the port PhotoCraft was started with (photocraft --control <port>).',
      'not_configured'
    );
  }
  config = cliToStart(config);
  // PhotoCraft refuses a write folder that doesn't exist; the default one is made on first use.
  if (config.mode !== 'bridge' && config.writeRoot) {
    try {
      mkdirSync(config.writeRoot, { recursive: true });
    } catch (e) {
      throw new PhotoCraftError(
        `Could not create PhotoCraft's write folder ${config.writeRoot}: ${e instanceof Error ? e.message : String(e)}. ` +
          'Set EDITMAMEI_PHOTOCRAFT_WRITE_ROOT to a folder that can be written.',
        'not_configured'
      );
    }
  }
  const args = photoCraftCliArgs(config);
  // Only what the CLI needs: never hand PhotoCraft the engine's whole environment. The XDG and
  // TMPDIR entries let it find the person's PhotoCraft settings and open window on macOS and Linux.
  const env: Record<string, string> = {};
  for (const k of [
    'PATH',
    'SYSTEMROOT',
    'WINDIR',
    'TEMP',
    'TMP',
    'TMPDIR',
    'HOME',
    'USERPROFILE',
    'LOCALAPPDATA',
    'APPDATA',
    'XDG_CONFIG_HOME',
    'XDG_DATA_HOME',
    'XDG_RUNTIME_DIR',
  ]) {
    if (process.env[k]) env[k] = process.env[k] as string;
  }
  // Imported here, not at the top, so a session without PhotoCraft never loads the client.
  const { Client } = await import('@modelcontextprotocol/client');
  const { StdioClientTransport } = await import('@modelcontextprotocol/client/stdio');
  const transport = new StdioClientTransport({ command: config.cli, args, env, stderr: 'pipe' });
  transport.stderr?.on('data', (d: Buffer) => logger.debug(`photocraft-cli: ${String(d).trim()}`));
  const client = new Client({ name: 'editmamei', version: '0' });
  try {
    await client.connect(transport);
  } catch (e) {
    throw new PhotoCraftError(
      `Could not reach PhotoCraft (${config.mode}): ${e instanceof Error ? e.message : String(e)}`,
      'not_connected'
    );
  }
  // What this session offers: attached to the window, PhotoCraft may offer tools that a headless
  // session lacks. Unknown (an empty set) when the list can't be read.
  let tools = new Set<string>();
  try {
    tools = new Set((await client.listTools()).tools.map((t) => t.name));
  } catch {
    /* unknown */
  }
  return {
    hasTool(name) {
      return tools.has(name);
    },
    async callTool(name, args, timeoutMs) {
      const r = await client.callTool(
        { name, arguments: args },
        timeoutMs === undefined ? undefined : { timeout: timeoutMs }
      );
      const content = (r.content ?? []) as Array<{
        type: string;
        text?: string;
        data?: string;
        mimeType?: string;
      }>;
      const texts = content.filter((c) => c.type === 'text').map((c) => c.text ?? '');
      const images = content
        .filter((c) => c.type === 'image' && c.data)
        .map((c) => ({ data: c.data as string, mimeType: c.mimeType ?? 'image/png' }));
      let data: unknown = (r as { structuredContent?: unknown }).structuredContent ?? null;
      if (data === null || data === undefined) {
        if (texts.length === 1) {
          try {
            data = JSON.parse(texts[0]);
          } catch {
            data = texts[0];
          }
        } else data = texts;
      }
      if (r.isError) {
        const detail = typeof data === 'string' ? data : JSON.stringify(data);
        throw new PhotoCraftError(`PhotoCraft refused ${name}: ${detail}`, 'command_failed');
      }
      return { data, images };
    },
    async close() {
      await client.close();
    },
    serverVersion() {
      const v = client.getServerVersion?.();
      return v ? `${v.name} ${v.version}` : null;
    },
  };
}
