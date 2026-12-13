/**
 * PhotoCraft as an editor behind Editmamei, reached through PhotoCraft's OWN MCP server.
 *
 * Editmamei is the MCP server the AI talks to; this backend is an MCP *client* one level
 * down, speaking to `photocraft-cli mcp` over stdio. Two ways in:
 *
 *  - bridge:   `photocraft-cli mcp --bridge 127.0.0.1:<port> --control-token-file <file>`,
 *              driving the PhotoCraft window the person has open (`photocraft --control <port>`).
 *  - headless: `photocraft-cli mcp --headless` with explicit read/write roots, no window.
 *
 * PhotoCraft exposes ~900 engine commands behind one generic `command_run`. The verbs in
 * `tools/photocraft-tools.ts` map onto a small, pinned set of those ids; `connect()` checks
 * every one of them against the live `command_list` and the verbs refuse with a clear message
 * on a mismatch instead of sending a guess.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import { Logger } from '../../utils/logger.js';
import { ADJUSTMENT_KINDS, history, type Step } from '../../editors/photocraft/steps.js';

const logger = new Logger('PhotoCraft');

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

export type PhotoCraftMode = 'bridge' | 'headless';

export interface PhotoCraftConfig {
  cli: string;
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
  /** Headless: the read roots granted to the engine session. */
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

/** Read the configuration from the environment. Null when PhotoCraft is not switched on. */
export function photoCraftConfigFromEnv(
  env: typeof process.env = process.env
): PhotoCraftConfig | null {
  const modeRaw = (env.EDITMAMEI_PHOTOCRAFT ?? '').trim().toLowerCase();
  if (!modeRaw || modeRaw === '0' || modeRaw === 'off' || modeRaw === 'false') return null;
  const mode: PhotoCraftMode = modeRaw === 'headless' ? 'headless' : 'bridge';
  const cli = env.EDITMAMEI_PHOTOCRAFT_CLI?.trim() || defaultCliPath(env);
  const writeRoot = env.EDITMAMEI_PHOTOCRAFT_WRITE_ROOT?.trim() ?? '';
  const readRoots = (env.EDITMAMEI_PHOTOCRAFT_READ_ROOTS ?? '')
    .split(delimiter)
    .map((s) => s.trim())
    .filter(Boolean);
  const port = Number(env.EDITMAMEI_PHOTOCRAFT_PORT ?? 0) || undefined;
  return {
    cli,
    mode,
    port,
    tokenFile: env.EDITMAMEI_PHOTOCRAFT_TOKEN_FILE?.trim() || undefined,
    writeRoot,
    readRoots,
  };
}

/** Where PhotoCraft's installers put the CLI: per-user, then per-machine; else on PATH. */
export function defaultCliPath(env: typeof process.env): string {
  const exe = process.platform === 'win32' ? 'photocraft-cli.exe' : 'photocraft-cli';
  if (process.platform === 'win32') {
    const roots = [
      env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs'),
      env.ProgramFiles ?? env.PROGRAMFILES,
    ];
    for (const root of roots) {
      if (!root) continue;
      const msi = join(root, 'ArtCraft', 'PhotoCraft', exe);
      if (existsSync(msi)) return msi;
    }
  }
  return exe; // on PATH (Linux packages install /usr/bin/photocraft-cli)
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
  callTool(name: string, args: Record<string, unknown>): Promise<CallOutcome>;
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

export interface PhotoCraftBackendDeps {
  /** Opens the MCP link (default: spawn `photocraft-cli mcp …` over stdio). */
  openLink?: (config: PhotoCraftConfig) => Promise<PhotoCraftLink>;
}

export class PhotoCraftBackend {
  readonly config: PhotoCraftConfig;
  private readonly openLink: (config: PhotoCraftConfig) => Promise<PhotoCraftLink>;
  private link: PhotoCraftLink | null = null;
  private connecting: Promise<PhotoCraftLink> | null = null;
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
  /** Inside a verb call: whether it has read the History yet. null: no verb call is open. */
  private callMarked: boolean | null = null;
  /** The History before the open call's first run, and the document it ran on. */
  private pending: { index: number; before: HistoryRead } | null = null;
  /**
   * Verb calls run one at a time: a call makes its document active, then runs against "the active
   * document", so two calls interleaved would land in each other's documents (and undo units).
   */
  private calling: Promise<unknown> = Promise.resolve();
  /** Set inside a verb call, so a call nested in it runs as part of it instead of waiting. */
  private readonly inCall = new AsyncLocalStorage<true>();

  constructor(config: PhotoCraftConfig, deps: PhotoCraftBackendDeps = {}) {
    this.config = config;
    this.openLink = deps.openLink ?? openStdioLink;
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
        } catch (e) {
          await link.close().catch(() => undefined);
          throw e;
        }
        this.link = link;
        return link;
      })().finally(() => {
        this.connecting = null;
      });
    }
    return this.connecting;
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

  /** Call one PhotoCraft MCP tool, serialized behind every earlier call. */
  call<T = unknown>(tool: string, args: Record<string, unknown> = {}): Promise<CallOutcome<T>> {
    const run = async (): Promise<CallOutcome<T>> => {
      const link = await this.connect();
      try {
        return (await link.callTool(tool, args)) as CallOutcome<T>;
      } catch (e) {
        if (e instanceof PhotoCraftError) throw e;
        // A broken pipe means PhotoCraft (or its CLI) went away: drop the link so the next call
        // reconnects instead of failing forever.
        const msg = e instanceof Error ? e.message : String(e);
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
    if (!this.inCall.getStore()) return this.verbCall(() => this.run(label, steps));
    await this.connect();
    this.requireCommands(steps.map((s) => s.id));
    await this.markHistory();
    return this.runSteps(label, steps);
  }

  /**
   * Run `fn` as one verb call: however many runs it makes, undo takes it back in one step, and a
   * call that fails part way is stepped back to where it began. Calls wait for each other; a call
   * made inside one is part of it.
   */
  verbCall<T>(fn: () => Promise<T>): Promise<T> {
    if (this.inCall.getStore()) return fn();
    const whole = () =>
      this.inCall.run(true, async () => {
        this.callMarked = false;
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
    if (sameHistory(h.last, await this.readHistory())) return { calls: h, changed: false };
    this.calls.delete(index);
    return { changed: true };
  }

  /** Drop every document's record: closing a document renumbers the ones after it. */
  forgetHistory(): void {
    this.calls.clear();
  }

  private async markHistory(): Promise<void> {
    if (this.callMarked === true || this.activeIndex === null) return;
    const index = this.activeIndex;
    const before = await this.readHistory();
    const h = this.calls.get(index);
    // Changed since our last call: what is on top isn't ours any more.
    if (h && !sameHistory(h.last, before)) this.calls.delete(index);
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
    try {
      if (this.activeIndex !== p.index) await this.activate(p.index);
      let now = await this.readHistory();
      let added = rowsAdded(p.before, now);
      if (failed && added !== undefined && added > 0) {
        const back = history.selectState(now.names.length - 1 - added);
        await this.command(back.id, back.params);
        now = await this.readHistory();
        added = 0;
      }
      if (added === undefined) {
        this.calls.set(p.index, { done: [], undone: [], last: now, lost: true });
        return;
      }
      const h = this.calls.get(p.index) ?? { done: [], undone: [] };
      if (added > 0) {
        h.done.push(added);
        h.undone = [];
      }
      h.last = now;
      this.calls.set(p.index, h);
    } catch {
      this.calls.delete(p.index);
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
      failure = e instanceof Error ? e.message : String(e);
    }
    const drop = history.deleteSnapshot(snap.snapshot);
    if (failure) {
      const back = history.selectSnapshot(snap.snapshot);
      await this.command(back.id, back.params);
      if (this.hasCommand(drop.id)) await this.command(drop.id, drop.params).catch(() => undefined);
      throw new PhotoCraftError(
        `${failure}. Rolled back: the document is as it was before this call.`,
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
   * Bridge only: refuse to act while a dialog is up in the person's window. Answering a dialog
   * the person may be reading (an unsaved-changes prompt, say) is theirs to do, not ours.
   */
  async ensureNoDialog(): Promise<void> {
    if (this.config.mode !== 'bridge') return;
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

  /** A path under the engine's write root (created by the caller as needed). */
  writePath(...parts: string[]): string {
    if (!this.config.writeRoot) {
      throw new PhotoCraftError(
        'EDITMAMEI_PHOTOCRAFT_WRITE_ROOT is not set: the engine needs a folder it writes and PhotoCraft reads.',
        'not_configured'
      );
    }
    return join(this.config.writeRoot, ...parts);
  }

  /** True when `p` resolves inside the write root (exports may only go there). */
  insideWriteRoot(p: string): boolean {
    if (!this.config.writeRoot) return false;
    const root = resolve(this.config.writeRoot).toLowerCase();
    const full = resolve(isAbsolute(p) ? p : join(this.config.writeRoot, p)).toLowerCase();
    return full === root || full.startsWith(root + (process.platform === 'win32' ? '\\' : '/'));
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

/** Spawn `photocraft-cli mcp …` and connect an MCP client to it over stdio. */
async function openStdioLink(config: PhotoCraftConfig): Promise<PhotoCraftLink> {
  if (config.mode === 'bridge' && !config.port) {
    throw new PhotoCraftError(
      'EDITMAMEI_PHOTOCRAFT_PORT is not set: bridge mode needs the port PhotoCraft was started with (photocraft --control <port>).',
      'not_configured'
    );
  }
  if (isAbsolute(config.cli) && !existsSync(config.cli)) {
    throw new PhotoCraftError(`photocraft-cli was not found at ${config.cli}.`, 'not_configured');
  }
  if (!isAbsolute(config.cli)) {
    const probe = spawnSync(config.cli, ['--version'], { encoding: 'utf8', timeout: 10_000 });
    if (probe.error) {
      throw new PhotoCraftError(
        'photocraft-cli is not on PATH; set EDITMAMEI_PHOTOCRAFT_CLI to its full path.',
        'not_configured'
      );
    }
  }
  const args =
    config.mode === 'bridge'
      ? [
          'mcp',
          '--bridge',
          `127.0.0.1:${config.port}`,
          ...(config.tokenFile ? ['--control-token-file', config.tokenFile] : []),
        ]
      : [
          'mcp',
          '--headless',
          '--no-gpu',
          ...config.readRoots.flatMap((r) => ['--automation-read-root', r]),
          ...(config.writeRoot ? ['--automation-read-root', config.writeRoot] : []),
          ...(config.writeRoot ? ['--automation-write-root', config.writeRoot] : []),
        ];
  // Only what the CLI needs: never hand PhotoCraft the engine's whole environment.
  const env: Record<string, string> = {};
  for (const k of [
    'PATH',
    'SYSTEMROOT',
    'WINDIR',
    'TEMP',
    'TMP',
    'HOME',
    'USERPROFILE',
    'LOCALAPPDATA',
    'APPDATA',
  ]) {
    if (process.env[k]) env[k] = process.env[k] as string;
  }
  // A development dependency: loaded only when PhotoCraft is switched on.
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
  return {
    async callTool(name, args) {
      const r = await client.callTool({ name, arguments: args });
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
