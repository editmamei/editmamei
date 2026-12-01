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
import { dirname, join } from 'node:path';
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
import type { McpServerEntry } from './clients/types.js';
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
  return {
    read: (c) =>
      c === 'claude-desktop'
        ? readClaudeDesktopEntry(cd)
        : c === 'cursor'
          ? readCursorEntry(cursor)
          : c === 'claude-code'
            ? readClaudeCodeEntry()
            : readCodexEntry(codex),
    write: async (c, entry) => {
      const r =
        c === 'claude-desktop'
          ? await installClaudeDesktop(entry, cd)
          : c === 'cursor'
            ? await installCursor(entry, cursor)
            : c === 'claude-code'
              ? await installClaudeCode(entry, quiet)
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

/** Whether an entry runs `launcher`. Windows paths compare without case. */
export function runsLauncher(entry: McpServerEntry | null | undefined, launcher: string): boolean {
  if (!entry) return false;
  const a = entry.command.trim();
  const b = launcher.trim();
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

export function loadPreviousEntries(dir?: string): PreviousEntries {
  try {
    const raw = JSON.parse(
      readFileSync(join(editmameiDir(dir), PREVIOUS_ENTRIES_FILE), 'utf8')
    ) as PreviousEntries;
    if (raw && raw.v === 1 && raw.clients && typeof raw.clients === 'object') return raw;
  } catch {
    // Missing or unreadable: nothing was saved.
  }
  return { v: 1, clients: {} };
}

function savePreviousEntries(record: PreviousEntries, dir?: string): void {
  const file = join(editmameiDir(dir), PREVIOUS_ENTRIES_FILE);
  if (Object.keys(record.clients).length === 0) {
    rmSync(file, { force: true });
    return;
  }
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(record, null, 2) + '\n');
  renameSync(tmp, file);
}

/**
 * Saves each app's current entry before Desktop points it at `launcher`. An app that already runs the launcher keeps what
 * was saved for it earlier, so switching twice never saves Desktop's own entry as the one to go back to. An app that
 * can't be read is not saved; restore then removes Desktop's entry from it.
 */
export async function recordPreviousEntries(
  clients: RestoreClient[],
  launcher: string,
  deps: RestoreDeps = clientDeps(),
  dir?: string
): Promise<void> {
  const record = loadPreviousEntries(dir);
  for (const client of clients) {
    const current = await deps.read(client);
    if (current === undefined || runsLauncher(current, launcher)) continue;
    record.clients[client] = { entry: current };
  }
  savePreviousEntries(record, dir);
}

export interface RestoreLine {
  client: RestoreClient;
  outcome: 'restored' | 'removed' | 'failed';
}

/**
 * Puts back what each app had, for the apps that still run `launcher`. Saved entries for apps that no longer run it are
 * dropped (the person changed them). Never throws for one app's failure; the lines say what happened.
 */
export async function restoreEntries(
  launcher: string,
  deps: RestoreDeps = clientDeps(),
  dir?: string
): Promise<RestoreLine[]> {
  const record = loadPreviousEntries(dir);
  const lines: RestoreLine[] = [];
  for (const client of RESTORE_CLIENTS) {
    const current = await deps.read(client);
    if (current === undefined) continue;
    if (!runsLauncher(current, launcher)) {
      delete record.clients[client];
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
      const tmp = `${settings}.editmamei.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
      renameSync(tmp, settings);
      turnedOn = true;
    }
  } catch {
    // The extension was removed, or its settings can't be read: nothing to turn on.
  }
  rmSync(marker, { force: true });
  return turnedOn;
}

const NAMES: Record<RestoreClient, string> = {
  'claude-desktop': 'Claude Desktop',
  cursor: 'Cursor',
  'claude-code': 'Claude Code',
  codex: 'Codex',
};

/** `editmamei restore --entry-command <launcher>`. */
export async function runRestore(opts: {
  launcher: string;
  out?: (s: string) => void;
  deps?: RestoreDeps;
  dir?: string;
  claudeDataDir?: string;
}): Promise<void> {
  const out = opts.out ?? ((s) => process.stdout.write(s));
  const lines = await restoreEntries(opts.launcher, opts.deps, opts.dir);
  for (const l of lines) {
    const word =
      l.outcome === 'restored'
        ? 'set back to its earlier setup'
        : l.outcome === 'removed'
          ? 'no longer set up'
          : 'could not be changed';
    out(`  ${l.outcome === 'failed' ? '✗' : '✓'} ${NAMES[l.client]}: ${word}\n`);
  }
  if (restoreExtension(opts.dir, opts.claudeDataDir)) {
    out(`  ✓ Claude Desktop: the Editmamei extension is on again\n`);
  }
  if (lines.length === 0) out(`  No AI app uses this launcher.\n`);
}
