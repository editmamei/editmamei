/**
 * Claude Code MCP adapter. Unlike Claude Desktop and Cursor, Claude Code
 * doesn't expose a single user-level JSON file we can edit reliably —
 * the schema for `~/.claude.json` is undocumented and has shifted
 * historically. We use the official `claude mcp` CLI instead.
 *
 *   - install:   `claude mcp add --scope user editmamei -- npx -y editmamei`
 *   - uninstall: `claude mcp remove editmamei --scope user`
 *   - status:    `claude mcp get editmamei` (one server; `list` health-checks all)
 *
 * Detection: a `claude` binary on PATH. If absent, skip with a clear
 * "install Claude Code or use Manual configuration" hint.
 *
 * Idempotency: `claude mcp add` will fail if `editmamei` is already
 * registered at the same scope. We check via `list` first and skip the
 * add when the entry already matches; otherwise we `remove` then `add`
 * so the new shape lands cleanly.
 */

import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Logger } from '../../utils/logger.js';
import { resolveExecutable, runCapture } from './shell.js';
import type { McpServerEntry } from './types.js';
import type { ClientOptions, InstallResult, StatusResult, UninstallResult } from './types.js';
import { SERVER_NAME } from './json-config.js';

export const CLIENT_NAME = 'Claude Code';
export const SCOPE = 'user';
export const CLAUDE_BIN = 'claude';

const logger = new Logger('ClaudeCodeAdapter');

/** Compose the `claude mcp add` args for a given MCP entry. */
function addArgs(entry: McpServerEntry): string[] {
  // Env vars get one `-e KEY=VALUE` flag per pair, placed before the
  // server name in `claude mcp add`. Values are passed as-is; the CLI
  // does its own escaping.
  const envFlags: string[] = [];
  for (const [k, v] of Object.entries(entry.env ?? {})) {
    envFlags.push('-e', `${k}=${v}`);
  }
  return [
    'mcp',
    'add',
    '--scope',
    SCOPE,
    ...envFlags,
    SERVER_NAME,
    '--',
    entry.command,
    ...(entry.args ?? []),
  ];
}

function removeArgs(): string[] {
  return ['mcp', 'remove', SERVER_NAME, '--scope', SCOPE];
}

// Current Claude Code rejects `--scope` on `list`, so this lists every scope. It health-checks
// each configured server, which can take longer than runCapture's default timeout.
function listArgs(): string[] {
  return ['mcp', 'list'];
}

const LIST_TIMEOUT_MS = 45_000;

/**
 * Parse `claude mcp list` output looking for an editmamei row. Format
 * has varied across Claude Code versions; we do a forgiving substring
 * search rather than a column-precise parse. The row, when present,
 * looks something like:
 *
 *   editmamei: npx -y editmamei
 *
 * We return the rest-of-line after the name (if found) as the rendered
 * command. `null` means not registered.
 */
export function parseListForEntry(stdout: string): string | null {
  // Each row starts with the server name followed by ':' on most
  // Claude Code versions. Match conservatively.
  const re = new RegExp(`^\\s*${SERVER_NAME}\\s*:\\s*(.+?)\\s*$`, 'm');
  const m = stdout.match(re);
  if (!m) return null;
  // Current versions append a health marker (` - ✔ Connected`, ` - ✘ Failed ...`).
  return m[1].replace(/\s+-\s+[✔✘!⏸].*$/u, '');
}

/**
 * Parse `claude mcp get editmamei`:
 *
 *   editmamei:
 *     Scope: User config (available in all your projects)
 *     Status: ✔ Connected
 *     Type: stdio
 *     Command: npx
 *     Args: -y editmamei
 *
 * Returns the command with its arguments, or `null` when the output is not an editmamei entry.
 */
export function parseGetForEntry(stdout: string): string | null {
  if (!new RegExp(`^\\s*${SERVER_NAME}\\s*:\\s*$`, 'm').test(stdout)) return null;
  const command = stdout.match(/^\s*Command:[ \t]*(.+?)\s*$/m)?.[1];
  if (!command) return null;
  const args = stdout.match(/^\s*Args:[ \t]*(.*?)\s*$/m)?.[1] ?? '';
  return `${command} ${args}`.trim();
}

export async function installClaudeCode(
  entry: McpServerEntry,
  _opts: ClientOptions = {}
): Promise<InstallResult> {
  const claude = await resolveExecutable(CLAUDE_BIN);
  if (claude === null) {
    return {
      client: CLIENT_NAME,
      status: 'skipped',
      detail:
        'claude binary not on PATH. Install Claude Code from https://claude.ai/code, or wire ' +
        'Editmamei in by hand — see the Manual configuration section in the install docs.',
    };
  }

  const desired = `${entry.command} ${(entry.args ?? []).join(' ')}`.trim();

  // Check current state. If `list` returns the same command, no-op.
  const listing = await runCapture(claude, listArgs(), LIST_TIMEOUT_MS);
  if (listing.exitCode === 0) {
    const current = parseListForEntry(listing.stdout);
    if (current === desired) {
      return { client: CLIENT_NAME, status: 'unchanged', detail: `claude mcp list: ${current}` };
    }
    if (current !== null) {
      // Existing entry differs — remove it first so `add` lands cleanly.
      // The remove CLI returns 0 even if absent, so this is safe to run.
      await runCapture(claude, removeArgs());
    }
  }

  const add = await runCapture(claude, addArgs(entry));
  if (add.exitCode !== 0) {
    return {
      client: CLIENT_NAME,
      status: 'failed',
      error: (add.stderr || add.stdout || `exit code ${add.exitCode}`).trim(),
      detail: 'claude mcp add failed. Run the command manually to see the full diagnostic.',
    };
  }

  logger.info(`Editmamei registered in Claude Code (--scope ${SCOPE})`);
  return {
    client: CLIENT_NAME,
    status:
      listing.exitCode === 0 && parseListForEntry(listing.stdout) !== null ? 'updated' : 'created',
  };
}

export async function uninstallClaudeCode(_opts: ClientOptions = {}): Promise<UninstallResult> {
  const claude = await resolveExecutable(CLAUDE_BIN);
  if (claude === null) {
    return { client: CLIENT_NAME, status: 'skipped' };
  }

  // Check first so we can report a meaningful 'absent' rather than a
  // possibly-noisy CLI error.
  const listing = await runCapture(claude, listArgs(), LIST_TIMEOUT_MS);
  if (listing.exitCode === 0 && parseListForEntry(listing.stdout) === null) {
    return { client: CLIENT_NAME, status: 'absent' };
  }

  const remove = await runCapture(claude, removeArgs());
  if (remove.exitCode !== 0) {
    return {
      client: CLIENT_NAME,
      status: 'failed',
      error: (remove.stderr || remove.stdout || `exit code ${remove.exitCode}`).trim(),
      detail: 'claude mcp remove failed.',
    };
  }

  logger.info(`Editmamei unregistered from Claude Code (--scope ${SCOPE})`);
  return { client: CLIENT_NAME, status: 'removed' };
}

/**
 * The user-scope entry exactly as Claude Code stores it in `~/.claude.json` (command, args, env), which `claude mcp add
 * --scope user` writes and `uninstallClaudeCode` removes. null when there is none; undefined when Claude Code is missing or
 * the file can't be read, so nothing is guessed.
 */
export async function readClaudeCodeEntry(
  configPath: string = join(homedir(), '.claude.json')
): Promise<McpServerEntry | null | undefined> {
  if ((await resolveExecutable(CLAUDE_BIN)) === null) return undefined;
  let raw: string;
  try {
    raw = await readFile(configPath, 'utf8');
  } catch {
    return null;
  }
  try {
    return claudeJsonEntry(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

/** The `editmamei` entry in a parsed `~/.claude.json`: null when absent, undefined when it isn't a usable stdio entry. */
export function claudeJsonEntry(config: unknown): McpServerEntry | null | undefined {
  const servers = (config as { mcpServers?: Record<string, unknown> } | null)?.mcpServers;
  const e = servers?.[SERVER_NAME] as Record<string, unknown> | undefined;
  if (!e) return null;
  if (typeof e.command !== 'string' || e.command === '') return undefined;
  const args = Array.isArray(e.args) ? e.args : [];
  if (!args.every((x) => typeof x === 'string')) return undefined;
  const env = e.env;
  const entry: McpServerEntry = { command: e.command, args: args as string[] };
  if (env && typeof env === 'object' && !Array.isArray(env)) {
    const values = Object.entries(env as Record<string, unknown>);
    if (!values.every(([, v]) => typeof v === 'string')) return undefined;
    if (values.length) entry.env = Object.fromEntries(values) as Record<string, string>;
  }
  return entry;
}

export async function statusClaudeCode(_opts: ClientOptions = {}): Promise<StatusResult> {
  const claude = await resolveExecutable(CLAUDE_BIN);
  if (claude === null) {
    return { client: CLIENT_NAME, status: 'not-detected' };
  }

  // `get` checks only this server; `list` health-checks every configured one and takes far longer.
  const got = await runCapture(claude, ['mcp', 'get', SERVER_NAME], LIST_TIMEOUT_MS);
  const text = `${got.stdout}\n${got.stderr}`;
  if (got.exitCode !== 0) {
    if (/No MCP server (named|found)/i.test(text)) {
      return { client: CLIENT_NAME, status: 'not-registered' };
    }
    return {
      client: CLIENT_NAME,
      status: 'error',
      error: (got.stderr || got.stdout || `exit code ${got.exitCode}`).trim(),
      detail: 'claude mcp get failed.',
    };
  }

  const current = parseGetForEntry(got.stdout);
  if (current === null) {
    return { client: CLIENT_NAME, status: 'not-registered' };
  }
  return { client: CLIENT_NAME, status: 'registered', command: current };
}
