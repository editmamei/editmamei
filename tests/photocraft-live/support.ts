/**
 * The PhotoCraft live suite drives the built engine (`dist/index.js`) over MCP, the way an AI app
 * does, against a real PhotoCraft install. No test here names `photocraft-cli`: the engine finds
 * PhotoCraft itself, as it does on a person's machine, so every file also proves the discovery.
 *
 * Each engine runs with a scratch home (`EDITMAMEI_PC_LIVE_HOME` names one instead, for a CI job
 * that installs PhotoCraft under a home folder, such as an AppImage in ~/Applications) and with
 * every EDITMAMEI_* setting of the person running it removed. The tests open only images they
 * write into that home, pass the document id they got back on every call, and close without
 * saving.
 *
 * Mode: `headless` unless `EDITMAMEI_PC_LIVE_MODE` says otherwise, so a run on a desktop never
 * attaches to a PhotoCraft window someone has open. CI sets `auto` (the default a person gets),
 * which is headless there because a runner has no window.
 */
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { decodeImage, type RgbaImage } from '@editmamei/verbs/reference/image.ts';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DIST = join(REPO, 'dist', 'index.js');

/**
 * Per call: a headless PhotoCraft's first start on a fresh runner (font and engine caches) takes
 * longer than any later call, and the engine waits on it inside the first call it makes.
 */
export const CALL_TIMEOUT_MS = 180_000;

/** A file's own timeout for its `beforeAll` (start the engine, open the first photo). */
export const START_TIMEOUT_MS = CALL_TIMEOUT_MS + 30_000;

export interface ToolResult {
  isError?: boolean;
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
}

export interface LiveEngine {
  /** The engine's home: open and write only inside it. */
  home: string;
  /** Where PhotoCraft may write by default: `Pictures/Editmamei` in the home. */
  writeRoot: string;
  call(name: string, args?: Record<string, unknown>): Promise<ToolResult>;
  /** Like `call`, but throws with the result's text when the call fails. */
  ok(name: string, args?: Record<string, unknown>): Promise<ToolResult>;
  /** How the engine loaded PhotoCraft (its boot log line), or null when it did not. */
  photoCraftLoad(): Promise<{ mode: string; cli: string } | null>;
  /** Stop the engine, and remove its home when it is a scratch folder and every test passed. */
  close(): Promise<void>;
}

export function textOf(r: ToolResult): string {
  return (r.content ?? [])
    .filter((c) => c.type === 'text')
    .map((c) => c.text ?? '')
    .join(' ')
    .slice(0, 800);
}

/** How each test of this file ended, for `keepsHome`. Registered here, so for every file here. */
const ended: (string | undefined)[] = [];
afterEach((ctx) => {
  ended.push(ctx.task.result?.state);
});

/**
 * Whether a scratch home stays after its file, for the engine's log in it: when a test failed, and
 * when none got to run, because the start itself failed.
 */
export const keepsHome = (states: readonly (string | undefined)[]): boolean =>
  states.length === 0 || states.includes('fail');

/** The home folder for one engine, and whether it is a scratch folder this suite made. */
export function liveHome(label: string): { home: string; scratch: boolean } {
  const named = process.env.EDITMAMEI_PC_LIVE_HOME?.trim();
  if (named) {
    mkdirSync(named, { recursive: true });
    return { home: named, scratch: false };
  }
  return { home: mkdtempSync(join(tmpdir(), `em-pc-live-${label}-`)), scratch: true };
}

/**
 * Start the built engine with a clean environment. `settings` are EDITMAMEI_* values to add (none
 * by default: PhotoCraft must be found with no settings at all).
 */
export async function startEngine(
  label: string,
  settings: Record<string, string> = {}
): Promise<LiveEngine> {
  if (!existsSync(DIST)) throw new Error(`${DIST} is missing: run npm run build first`);
  const { home, scratch } = liveHome(label);
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !/^EDITMAMEI_/i.test(k)) env[k] = v;
  }
  Object.assign(env, {
    HOME: home,
    USERPROFILE: home,
    EDITMAMEI_TELEMETRY_URL: 'off',
    // The mode check reads an info line from the engine's log.
    LOG_LEVEL: 'info',
    ...settings,
  });
  const logDir = join(home, 'engine-logs');
  mkdirSync(logDir, { recursive: true });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [DIST],
    env,
    stderr: 'pipe',
  });
  transport.stderr?.pipe(createWriteStream(join(logDir, `${label}.log`)));
  // Whole bytes, decoded together: a path with a multi-byte character can span two chunks.
  const logChunks: Buffer[] = [];
  let load: { mode: string; cli: string } | undefined;
  transport.stderr?.on('data', (d: Buffer) => {
    if (load) return;
    logChunks.push(d);
    const m = /PhotoCraft: (auto|bridge|headless), (.+?)\r?\n/.exec(
      Buffer.concat(logChunks).toString('utf8')
    );
    if (m) load = { mode: m[1], cli: m[2] };
  });
  const client = new Client({ name: 'editmamei-photocraft-live', version: '0' });
  await client.connect(transport);
  const call = (name: string, args: Record<string, unknown> = {}) =>
    client.callTool({ name, arguments: args }, { timeout: CALL_TIMEOUT_MS }) as Promise<ToolResult>;
  return {
    home,
    writeRoot: join(home, 'Pictures', 'Editmamei'),
    call,
    async ok(name, args = {}) {
      const r = await call(name, args);
      if (r.isError) throw new Error(`${name} failed: ${textOf(r)}`);
      return r;
    },
    async photoCraftLoad() {
      // The engine logs this line while it boots, before it answers its first request.
      const deadline = Date.now() + 10_000;
      for (;;) {
        if (load) return load;
        if (Date.now() > deadline) return null;
        await new Promise((r) => setTimeout(r, 100));
      }
    },
    async close() {
      await client.close();
      // Only a folder this suite made; a named home belongs to whoever named it.
      if (!scratch) return;
      if (keepsHome(ended)) {
        console.warn(`a test failed: the engine's log is kept in ${logDir}`);
        return;
      }
      try {
        rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
      } catch (e) {
        // A PhotoCraft still exiting can hold a file on Windows: leave the folder, keep the result.
        console.warn(`could not remove ${home}: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
  };
}

/**
 * Refuse to go on unless the engine loaded PhotoCraft in the mode this run asked for. Called
 * before a file opens anything: a run meant to be headless must never reach someone's open
 * PhotoCraft window, where switching documents would change theirs.
 */
export async function requireMode(engine: LiveEngine): Promise<void> {
  const want = process.env.EDITMAMEI_PC_LIVE_MODE?.trim() || 'headless';
  const load = await engine.photoCraftLoad();
  if (load?.mode !== want) {
    throw new Error(
      `the engine loaded PhotoCraft as ${load ? load.mode : 'nothing'}, not ${want}: stopping before any document is opened`
    );
  }
}

/** The settings every editing file runs with: the mode, and nothing else. */
export function liveSettings(): Record<string, string> {
  const mode = process.env.EDITMAMEI_PC_LIVE_MODE?.trim() || 'headless';
  return mode === 'auto' ? {} : { EDITMAMEI_PHOTOCRAFT: mode };
}

/** Open a file in PhotoCraft and return the document id the engine gave it (`pc:<n>`). */
export async function openInPhotoCraft(engine: LiveEngine, file: string): Promise<string> {
  const r = await engine.ok('open_photo', { file_path: file, editor: 'photocraft' });
  const document = r.structuredContent?.document;
  if (typeof document !== 'string' || !document.startsWith('pc:')) {
    throw new Error(`open_photo returned no PhotoCraft document id: ${JSON.stringify(r)}`);
  }
  return document;
}

/**
 * Close a document when a test is over, passed or failed. A close that fails is written to the log
 * and not thrown: in a `finally` it would take the place of the test's own failure.
 */
export async function closeAfter(
  engine: Pick<LiveEngine, 'call'>,
  document: string
): Promise<void> {
  const why = await engine.call('close_photo', { document }).then(
    (r) => (r.isError ? textOf(r) : undefined),
    (e: unknown) => (e instanceof Error ? e.message : String(e))
  );
  if (why !== undefined) console.warn(`could not close ${document}: ${why}`);
}

export function readImage(path: string): RgbaImage {
  return decodeImage(readFileSync(path));
}

/** An image of one color. */
export const flat = (width: number, height: number, rgb: number[]): RgbaImage =>
  painted(width, height, () => rgb);

/** An image with `color`'s [r, g, b] at each point. */
export function painted(
  width: number,
  height: number,
  color: (x: number, y: number) => number[]
): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set([...color(x, y), 255], (y * width + x) * 4);
  }
  return { width, height, data };
}

export type Answer = Record<string, any>;

/** One open document, named on every call. */
export class LiveDoc {
  constructor(
    readonly engine: LiveEngine,
    readonly id: string
  ) {}

  /** A call that must work: what it answered in fields. */
  async ok(verb: string, args: Record<string, unknown> = {}): Promise<Answer> {
    const r = await this.engine.ok(verb, { document: this.id, ...args });
    return (r.structuredContent ?? {}) as Answer;
  }

  /** A call that must be refused: the text of it. */
  async refused(verb: string, args: Record<string, unknown>): Promise<string> {
    const r = await this.engine.call(verb, { document: this.id, ...args });
    if (!r.isError) throw new Error(`${verb} was not refused: ${textOf(r)}`);
    return textOf(r);
  }

  /** The picture as an export of it shows it. */
  async picture(): Promise<RgbaImage> {
    // Engines share a home on CI, and test files run side by side: a name of this process's own.
    const out = join(this.engine.writeRoot, `look-${process.pid}.png`);
    await this.ok('export_photo', { file_path: out, overwrite: true });
    return readImage(out);
  }

  /** The picture's color at each point. */
  async at(...points: Array<[number, number]>): Promise<number[][]> {
    const img = await this.picture();
    return points.map(([x, y]) => colorAt(img, x, y));
  }

  select(x: number, y: number, width: number, height: number): Promise<Answer> {
    return this.ok('select', { mode: 'rectangle', region: { x, y, width, height } });
  }

  /** What is selected; fails when nothing is. */
  async selection(): Promise<unknown> {
    const s = await this.ok('inspect', { what: 'selection' });
    const bounds = s.selection_bounds ?? s.selectionBounds;
    if (!bounds) throw new Error('nothing is selected');
    return bounds;
  }

  /** The layers' names, top first. */
  async names(): Promise<string[]> {
    return ((await this.ok('inspect', { what: 'layers' })).layers as Answer[]).map((l) => l.name);
  }
}

export const colorAt = (img: RgbaImage, x: number, y: number): number[] => [
  ...img.data.slice((y * img.width + x) * 4, (y * img.width + x) * 4 + 3),
];

/** The largest difference between two colors in one channel. */
export const apart = (a: number[], b: number[]): number =>
  Math.max(...a.map((v, i) => Math.abs(v - b[i]!)));
