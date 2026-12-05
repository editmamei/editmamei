/**
 * Undoing what Editmamei Desktop changed in the AI apps.
 *
 * When Desktop points an app at its launcher (`install --entry-command <launcher>`), the entry the app had before is saved
 * first. `restore --entry-command <launcher>` puts it back, or removes the entry when the app had none, for every app that
 * still points at that launcher; apps the person has changed since are left alone. It also turns the Claude Desktop
 * extension back on when Desktop turned it off (Desktop leaves a marker file when it does). Desktop's uninstaller runs it,
 * and so does Desktop's "stop using Editmamei Desktop" button.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, win32 } from 'node:path';
import { getClaudeDesktopConfigPath } from './paths.js';
import {
  installClaudeDesktop,
  readClaudeDesktopEntry,
  uninstallClaudeDesktop,
} from './clients/claude-desktop.js';
import {
  installClaudeCode,
  readClaudeCodeEntry,
  uninstallClaudeCode,
} from './clients/claude-code.js';
import { installCodex, readCodexEntry, uninstallCodex } from './clients/codex.js';
import { installCursor, readCursorEntry, uninstallCursor } from './clients/cursor.js';
import { runCapture } from './clients/shell.js';
import type { McpServerEntry } from './clients/types.js';
import { appendRepointLog } from './repoint-log.js';
import { MCPB_EXTENSION_ID } from './status-json.js';

export const RESTORE_CLIENTS = ['claude-desktop', 'cursor', 'claude-code', 'codex'] as const;
export type RestoreClient = (typeof RESTORE_CLIENTS)[number];

/** The entries the apps had before Desktop changed them. */
export interface PreviousEntries {
  v: 1;
  clients: Partial<Record<RestoreClient, { entry: McpServerEntry | null }>>;
}

export const PREVIOUS_ENTRIES_FILE = 'desktop-previous-entries.json';
/** Written by Desktop when it turns the Claude Desktop extension off. */
export const EXTENSION_OFF_MARKER = 'desktop-extension-off';
/** Exit code of `restore` when Claude Desktop was open and its part is left for a later run. */
export const RESTORE_CLAUDE_OPEN_EXIT = 3;

/** How restore reaches the apps; tests pass fakes. */
export interface RestoreDeps {
  /** The current entry; null when there is none, undefined when the app is missing or unreadable. */
  read(client: RestoreClient): Promise<McpServerEntry | null | undefined>;
  /** Writes `entry`; true when the app took it. */
  write(client: RestoreClient, entry: McpServerEntry): Promise<boolean>;
  /** Removes the entry; true when it is gone. */
  remove(client: RestoreClient): Promise<boolean>;
}

/** Config-path overrides (tests). */
export interface ClientPaths {
  claudeDesktopConfigPath?: string;
  cursorConfigPath?: string;
  codexConfigPath?: string;
  /** Claude Code's `~/.claude.json`. */
  claudeCodeConfigPath?: string;
}

/** The real apps, through the same adapters `install` and `uninstall` use. */
export function clientDeps(paths: ClientPaths = {}): RestoreDeps {
  const quiet = { out: () => undefined };
  const cd = {
    ...quiet,
    ...(paths.claudeDesktopConfigPath ? { configPath: paths.claudeDesktopConfigPath } : {}),
  };
  const cursor = {
    ...quiet,
    ...(paths.cursorConfigPath ? { configPath: paths.cursorConfigPath } : {}),
  };
  const codex = {
    ...quiet,
    ...(paths.codexConfigPath ? { configPath: paths.codexConfigPath } : {}),
  };
  const claudeCode = {
    ...quiet,
    ...(paths.claudeCodeConfigPath ? { configPath: paths.claudeCodeConfigPath } : {}),
  };
  return {
    read: (c) =>
      c === 'claude-desktop'
        ? readClaudeDesktopEntry(cd)
        : c === 'cursor'
          ? readCursorEntry(cursor)
          : c === 'claude-code'
            ? readClaudeCodeEntry(paths.claudeCodeConfigPath)
            : readCodexEntry(codex),
    write: async (c, entry) => {
      const r =
        c === 'claude-desktop'
          ? await installClaudeDesktop(entry, cd)
          : c === 'cursor'
            ? await installCursor(entry, cursor)
            : c === 'claude-code'
              ? await installClaudeCode(entry, claudeCode)
              : await installCodex(entry, codex);
      return r.status !== 'failed';
    },
    remove: async (c) => {
      const r =
        c === 'claude-desktop'
          ? await uninstallClaudeDesktop(cd)
          : c === 'cursor'
            ? await uninstallCursor(cursor)
            : c === 'claude-code'
              ? await uninstallClaudeCode(quiet)
              : await uninstallCodex(codex);
      return r.status !== 'failed';
    },
  };
}

function editmameiDir(dir?: string): string {
  return dir ?? join(homedir(), '.editmamei');
}

/** File names of the programs Desktop points the apps at: its launcher, and the shim that runs it on macOS and Linux. */
const DESKTOP_PROGRAMS = ['editmamei-engine', 'editmamei-engine.exe', 'editmamei-desktop-engine'];

/** Whether `command` is one of Desktop's own programs, wherever it is. */
export function isDesktopProgram(command: string): boolean {
  const name = command.trim().split(/[\\/]/).pop() ?? '';
  return DESKTOP_PROGRAMS.includes(name.toLowerCase());
}

/** Whether an entry runs `launcher`. Windows paths compare without case. */
export function runsLauncher(entry: McpServerEntry | null | undefined, launcher: string): boolean {
  if (!entry) return false;
  const a = entry.command.trim();
  const b = launcher.trim();
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** A well-formed entry: a saved one is written back into an app's config, so nothing else is kept. */
function isEntry(e: unknown): e is McpServerEntry {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return false;
  const { command, args, env } = e as Record<string, unknown>;
  const stringRecord = (v: unknown) =>
    !!v &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    Object.values(v).every((x) => typeof x === 'string');
  return (
    typeof command === 'string' &&
    command.length > 0 &&
    (args === undefined || (Array.isArray(args) && args.every((a) => typeof a === 'string'))) &&
    (env === undefined || stringRecord(env))
  );
}

export function loadPreviousEntries(dir?: string): PreviousEntries {
  const out: PreviousEntries = { v: 1, clients: {} };
  try {
    const raw = JSON.parse(
      readFileSync(join(editmameiDir(dir), PREVIOUS_ENTRIES_FILE), 'utf8')
    ) as { v?: unknown; clients?: Record<string, { entry?: unknown } | undefined> };
    if (raw?.v !== 1 || !raw.clients || typeof raw.clients !== 'object') return out;
    for (const c of RESTORE_CLIENTS) {
      const saved = raw.clients[c];
      if (saved && (saved.entry === null || isEntry(saved.entry))) {
        out.clients[c] = { entry: saved.entry };
      }
    }
  } catch {
    // Missing or unreadable: nothing was saved.
  }
  return out;
}

/** Writes `text` through a temporary file, readable only by this user (an entry's env can carry a license key). */
function writePrivate(file: string, text: string): void {
  const tmp = `${file}.editmamei.${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, file);
}

function savePreviousEntries(record: PreviousEntries, dir?: string): void {
  const file = join(editmameiDir(dir), PREVIOUS_ENTRIES_FILE);
  if (Object.keys(record.clients).length === 0) {
    rmSync(file, { force: true });
    return;
  }
  mkdirSync(dirname(file), { recursive: true });
  writePrivate(file, JSON.stringify(record, null, 2) + '\n');
}

/** An app's entry, or undefined when reading it failed in any way. */
async function readSafely(
  deps: RestoreDeps,
  client: RestoreClient
): Promise<McpServerEntry | null | undefined> {
  try {
    return await deps.read(client);
  } catch {
    return undefined;
  }
}

/**
 * Saves each app's current entry before Desktop points it at `launcher`. An app that already runs the launcher, or any
 * of Desktop's programs, keeps what was saved for it earlier, so switching twice (or from the launcher to the shim)
 * never saves Desktop's own entry as the one to go back to. An app that can't be read is not saved; restore then
 * removes Desktop's entry from it.
 */
export async function recordPreviousEntries(
  clients: RestoreClient[],
  launcher: string,
  deps: RestoreDeps = clientDeps(),
  dir?: string
): Promise<void> {
  const record = loadPreviousEntries(dir);
  for (const client of clients) {
    const current = await readSafely(deps, client);
    if (current === undefined || runsLauncher(current, launcher)) continue;
    if (current !== null && isDesktopProgram(current.command)) continue;
    record.clients[client] = { entry: current };
  }
  savePreviousEntries(record, dir);
}

/** The args a Desktop entry carries so the shim knows which app ran it. */
export function clientArgs(client: RestoreClient): string[] {
  return ['--client', client];
}

export interface RepointLine {
  client: RestoreClient;
  /** `waiting`: Claude Desktop is open, so it was left as it is for a later run. */
  outcome: 'repointed' | 'failed' | 'waiting';
}

/**
 * Moves every app whose entry runs exactly `from` (Desktop's launcher) onto `to` (its shim), with the app's own client
 * args and the entry's env kept. Entries that run anything else are never touched. Claude Desktop is left alone while it
 * is open, because it rewrites its config when it closes. Each move is added to the re-point log. Never throws for one
 * app's failure.
 */
export async function repointEntries(
  from: string,
  to: string,
  deps: RestoreDeps = clientDeps(),
  dir?: string,
  claudeDesktopOpen = false
): Promise<RepointLine[]> {
  const lines: RepointLine[] = [];
  const moved: { at: string; client: RestoreClient }[] = [];
  for (const client of RESTORE_CLIENTS) {
    const current = await readSafely(deps, client);
    if (!current || !runsLauncher(current, from)) continue;
    if (client === 'claude-desktop' && claudeDesktopOpen) {
      lines.push({ client, outcome: 'waiting' });
      continue;
    }
    const next: McpServerEntry = { command: to, args: clientArgs(client) };
    if (current.env && Object.keys(current.env).length > 0) next.env = current.env;
    let ok: boolean;
    try {
      ok = await deps.write(client, next);
    } catch {
      ok = false;
    }
    lines.push({ client, outcome: ok ? 'repointed' : 'failed' });
    if (ok) moved.push({ at: new Date().toISOString(), client });
  }
  appendRepointLog(moved, dir);
  return lines;
}

/**
 * `editmamei repoint --from <launcher> --to <shim>`. Prints one JSON line (`{"lines":[{client,outcome}]}`) and returns
 * the exit code: 0 when nothing failed or waits, 1 when an app could not be changed, RESTORE_CLAUDE_OPEN_EXIT when
 * Claude Desktop was open and its part is still to do.
 */
export async function runRepoint(opts: {
  from: string;
  to: string;
  out?: (s: string) => void;
  deps?: RestoreDeps;
  dir?: string;
  claudeDesktopOpen?: () => Promise<boolean>;
}): Promise<number> {
  const out = opts.out ?? ((s) => process.stdout.write(s));
  const open = await (opts.claudeDesktopOpen ?? claudeDesktopRunning)();
  const lines = await repointEntries(opts.from, opts.to, opts.deps, opts.dir, open);
  out(JSON.stringify({ lines }) + '\n');
  if (lines.some((l) => l.outcome === 'failed')) return 1;
  return lines.some((l) => l.outcome === 'waiting') ? RESTORE_CLAUDE_OPEN_EXIT : 0;
}

export interface RestoreLine {
  client: RestoreClient;
  /** `waiting`: Claude Desktop is open, so it was left as it is and its saved entry kept. */
  outcome: 'restored' | 'removed' | 'failed' | 'waiting';
}

/**
 * Puts back what each app had, for the apps that still run `launcher`. Saved entries for apps that run something else
 * than Desktop's programs are dropped (the person changed them). While Claude Desktop is open it is not touched, because it rewrites its config when
 * it closes; its saved entry stays for the next run. Never throws for one app's failure.
 */
export async function restoreEntries(
  launcher: string,
  deps: RestoreDeps = clientDeps(),
  dir?: string,
  claudeDesktopOpen = false
): Promise<RestoreLine[]> {
  const record = loadPreviousEntries(dir);
  const lines: RestoreLine[] = [];
  for (const client of RESTORE_CLIENTS) {
    const current = await readSafely(deps, client);
    if (current === undefined) continue;
    if (!runsLauncher(current, launcher)) {
      // Running another of Desktop's programs (the launcher or the shim) is still Desktop's: its saved entry stays for
      // the restore that names that program.
      if (!current || !isDesktopProgram(current.command)) delete record.clients[client];
      continue;
    }
    if (client === 'claude-desktop' && claudeDesktopOpen) {
      lines.push({ client, outcome: 'waiting' });
      continue;
    }
    const previous = record.clients[client]?.entry ?? null;
    let ok: boolean;
    try {
      ok = previous ? await deps.write(client, previous) : await deps.remove(client);
    } catch {
      ok = false;
    }
    lines.push({ client, outcome: ok ? (previous ? 'restored' : 'removed') : 'failed' });
    if (ok) delete record.clients[client];
  }
  savePreviousEntries(record, dir);
  return lines;
}

/**
 * Turns the Claude Desktop extension back on when Desktop's marker says Desktop turned it off, then drops the marker.
 * True when it was turned on. A settings file that is gone or unreadable is left as it is.
 */
export function restoreExtension(dir?: string, claudeDataDir?: string): boolean {
  const marker = join(editmameiDir(dir), EXTENSION_OFF_MARKER);
  if (!existsSync(marker)) return false;
  const data = claudeDataDir ?? dirname(getClaudeDesktopConfigPath());
  const settings = join(data, 'Claude Extensions Settings', `${MCPB_EXTENSION_ID}.json`);
  let turnedOn = false;
  try {
    const value = JSON.parse(readFileSync(settings, 'utf8')) as Record<string, unknown>;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      value.isEnabled = true;
      writePrivate(settings, JSON.stringify(value, null, 2) + '\n');
      turnedOn = true;
    }
  } catch {
    // The extension was removed, or its settings can't be read: nothing to turn on.
  }
  rmSync(marker, { force: true });
  return turnedOn;
}

/** Whether a path is the Claude Desktop app's own claude.exe (Claude Code's binary has the same name). */
export function isClaudeDesktopPath(path: string): boolean {
  const p = path.toLowerCase().replaceAll('/', '\\');
  return (
    p.includes('\\windowsapps\\claude_') ||
    p.includes('\\anthropicclaude\\') ||
    p.includes('\\programs\\claude\\')
  );
}

/** Process listing output to an answer; a failed listing counts as open (unknown must not pass as closed). */
export function claudeOpenFromListing(exitCode: number, stdout: string): boolean {
  if (exitCode !== 0) return true;
  return stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .some((l) => l !== '' && isClaudeDesktopPath(l));
}

/** Windows PowerShell by its full path: a bare name is searched for in the current folder first. */
export function windowsPowerShell(systemRoot = process.env.SystemRoot): string {
  const root = systemRoot && /^[A-Za-z]:\\/.test(systemRoot) ? systemRoot : 'C:\\Windows';
  return win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

/** Whether Claude Desktop is open. Restore edits files it rewrites when it closes, so unknown counts as open. */
export async function claudeDesktopRunning(): Promise<boolean> {
  if (process.platform === 'win32') {
    const r = await runCapture(
      windowsPowerShell(),
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Get-CimInstance Win32_Process -Filter "Name='claude.exe'" -ErrorAction Stop | ForEach-Object { $_.ExecutablePath }`,
      ],
      20_000
    );
    return claudeOpenFromListing(r.exitCode, r.stdout);
  }
  if (process.platform === 'darwin') {
    // `-x` matches the whole name: the app ("Claude"), not its helpers or Claude Code's lowercase `claude`.
    // pgrep answers 1 when nothing matched; anything else is open or unknown.
    const r = await runCapture('pgrep', ['-x', 'Claude'], 10_000);
    return r.exitCode !== 1;
  }
  return false;
}

const NAMES: Record<RestoreClient, string> = {
  'claude-desktop': 'Claude Desktop',
  cursor: 'Cursor',
  'claude-code': 'Claude Code',
  codex: 'Codex',
};

const WORDS: Record<RestoreLine['outcome'], string> = {
  restored: 'set back to its earlier setup',
  removed: 'no longer set up',
  waiting: 'left as it is while Claude Desktop is open',
  failed: 'could not be changed',
};

/**
 * `editmamei restore --entry-command <launcher> [--entry-command <shim>]`. Returns the exit code: 0 when everything was
 * put back, 1 when an app could not be changed, RESTORE_CLAUDE_OPEN_EXIT when Claude Desktop was open and its part is
 * still to do.
 */
export async function runRestore(opts: {
  /** Desktop's programs to undo (the launcher, and the shim on macOS and Linux). */
  launchers: string[];
  out?: (s: string) => void;
  deps?: RestoreDeps;
  dir?: string;
  claudeDataDir?: string;
  claudeDesktopOpen?: () => Promise<boolean>;
}): Promise<number> {
  const out = opts.out ?? ((s) => process.stdout.write(s));
  const open = await (opts.claudeDesktopOpen ?? claudeDesktopRunning)();
  const lines: RestoreLine[] = [];
  for (const launcher of opts.launchers) {
    lines.push(...(await restoreEntries(launcher, opts.deps, opts.dir, open)));
  }
  for (const l of lines) {
    const ok = l.outcome === 'restored' || l.outcome === 'removed';
    out(`  ${ok ? '✓' : '✗'} ${NAMES[l.client]}: ${WORDS[l.outcome]}\n`);
  }
  // Claude Desktop also rewrites the extension's settings when it closes, so they wait too; the marker stays.
  const extensionWaits = open && existsSync(join(editmameiDir(opts.dir), EXTENSION_OFF_MARKER));
  if (extensionWaits) {
    out(`  ✗ Claude Desktop: the Editmamei extension stays off while Claude Desktop is open\n`);
  } else if (!open && restoreExtension(opts.dir, opts.claudeDataDir)) {
    out(`  ✓ Claude Desktop: the Editmamei extension is on again\n`);
  }
  const waiting = extensionWaits || lines.some((l) => l.outcome === 'waiting');
  if (waiting) out(`  Close Claude Desktop, then run this again.\n`);
  else if (lines.length === 0) out(`  No AI app uses this launcher.\n`);
  if (waiting) return RESTORE_CLAUDE_OPEN_EXIT;
  return lines.some((l) => l.outcome === 'failed') ? 1 : 0;
}
