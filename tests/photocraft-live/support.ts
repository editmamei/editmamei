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
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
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
  close(): Promise<void>;
}

export function textOf(r: ToolResult): string {
  return (r.content ?? [])
    .filter((c) => c.type === 'text')
    .map((c) => c.text ?? '')
    .join(' ')
    .slice(0, 800);
}

export function liveHome(label: string): string {
  const named = process.env.EDITMAMEI_PC_LIVE_HOME?.trim();
  if (named) {
    mkdirSync(named, { recursive: true });
    return named;
  }
  return mkdtempSync(join(tmpdir(), `em-pc-live-${label}-`));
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
  const home = liveHome(label);
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !/^EDITMAMEI_/i.test(k)) env[k] = v;
  }
  Object.assign(env, {
    HOME: home,
    USERPROFILE: home,
    EDITMAMEI_TELEMETRY_URL: 'off',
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
    async close() {
      await client.close();
    },
  };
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

export function readImage(path: string): RgbaImage {
  return decodeImage(readFileSync(path));
}
