import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runInstall } from '@editmamei/cli/install.ts';
import { repointPaths, restoreLauncher, restoreLaunchers } from '@editmamei/cli/router.ts';
import { loadRepointLog, REPOINT_LOG_FILE } from '@editmamei/cli/repoint-log.ts';
import {
  claudeOpenFromListing,
  clientDeps,
  EXTENSION_OFF_MARKER,
  isDesktopProgram,
  loadPreviousEntries,
  PREVIOUS_ENTRIES_FILE,
  recordPreviousEntries,
  repointEntries,
  RESTORE_CLAUDE_OPEN_EXIT,
  restoreEntries,
  restoreExtension,
  runRepoint,
  runRestore,
  runsLauncher,
  type RestoreClient,
  type RestoreDeps,
  windowsPowerShell,
} from '@editmamei/cli/desktop-restore.ts';
import { claudeJsonEntry } from '@editmamei/cli/clients/claude-code.ts';
import { parseDoc, readEntry } from '@editmamei/cli/clients/toml-config.ts';
import { MCPB_EXTENSION_ID } from '@editmamei/cli/status-json.ts';
import type { McpServerEntry } from '@editmamei/cli/clients/types.ts';

let dir: string;
let home: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'editmamei-restore-'));
  home = join(dir, 'home');
  mkdirSync(home);
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const LAUNCHER = join(tmpdir(), 'Editmamei Desktop', 'editmamei-engine.exe');
const NPX: McpServerEntry = { command: 'npx', args: ['-y', 'editmamei'] };
const ours = (): McpServerEntry => ({ command: LAUNCHER, args: [] });

/** Apps held in memory; undefined means the app is not on this computer. */
function fakeApps(initial: Partial<Record<RestoreClient, McpServerEntry | null>>) {
  const apps = new Map<RestoreClient, McpServerEntry | null>(
    Object.entries(initial) as Array<[RestoreClient, McpServerEntry | null]>
  );
  const failing = new Set<RestoreClient>();
  const deps: RestoreDeps = {
    read: async (c) => (apps.has(c) ? apps.get(c)! : undefined),
    write: async (c, e) => {
      if (failing.has(c)) return false;
      apps.set(c, e);
      return true;
    },
    remove: async (c) => {
      if (failing.has(c)) return false;
      apps.set(c, null);
      return true;
    },
  };
  return { apps, deps, failing };
}

/** Desktop's setup run: save what each app had, then point it at the launcher. */
async function switchOver(f: ReturnType<typeof fakeApps>, clients: RestoreClient[]) {
  await recordPreviousEntries(clients, LAUNCHER, f.deps, home);
  for (const c of clients) if (f.apps.has(c)) f.apps.set(c, ours());
}

describe('restore', () => {
  it('gives each app back exactly what it had, or removes the entry when it had none', async () => {
    const hand = { command: 'node', args: ['C:/src/dist/index.js'], env: { LOG_LEVEL: '0' } };
    const f = fakeApps({ 'claude-desktop': hand, cursor: null, codex: NPX });
    await switchOver(f, ['claude-desktop', 'cursor', 'codex']);
    const lines = await restoreEntries(LAUNCHER, f.deps, home);
    expect(lines).toEqual([
      { client: 'claude-desktop', outcome: 'restored' },
      { client: 'cursor', outcome: 'removed' },
      { client: 'codex', outcome: 'restored' },
    ]);
    expect(f.apps.get('claude-desktop')).toEqual(hand);
    expect(f.apps.get('cursor')).toBeNull();
    expect(f.apps.get('codex')).toEqual(NPX);
    expect(existsSync(join(home, PREVIOUS_ENTRIES_FILE))).toBe(false);
  });

  it('switching twice keeps the first saved entry, never Desktop’s own', async () => {
    const f = fakeApps({ cursor: NPX });
    await switchOver(f, ['cursor']);
    await switchOver(f, ['cursor']);
    expect(loadPreviousEntries(home).clients.cursor).toEqual({ entry: NPX });
    await restoreEntries(LAUNCHER, f.deps, home);
    expect(f.apps.get('cursor')).toEqual(NPX);
  });

  it('leaves an app alone when the person changed it since, and forgets what was saved for it', async () => {
    const f = fakeApps({ cursor: NPX });
    await switchOver(f, ['cursor']);
    const theirs = { command: 'uvx', args: ['something'] };
    f.apps.set('cursor', theirs);
    expect(await restoreEntries(LAUNCHER, f.deps, home)).toEqual([]);
    expect(f.apps.get('cursor')).toEqual(theirs);
    expect(loadPreviousEntries(home).clients).toEqual({});
  });

  it('removes a launcher entry when nothing was saved for that app', async () => {
    const f = fakeApps({ 'claude-code': ours() });
    expect(await restoreEntries(LAUNCHER, f.deps, home)).toEqual([
      { client: 'claude-code', outcome: 'removed' },
    ]);
    expect(f.apps.get('claude-code')).toBeNull();
  });

  it('keeps what was saved for an app it could not change, so a later run can retry', async () => {
    const f = fakeApps({ cursor: NPX });
    await switchOver(f, ['cursor']);
    f.failing.add('cursor');
    expect(await restoreEntries(LAUNCHER, f.deps, home)).toEqual([
      { client: 'cursor', outcome: 'failed' },
    ]);
    expect(loadPreviousEntries(home).clients.cursor).toEqual({ entry: NPX });
    f.failing.clear();
    await restoreEntries(LAUNCHER, f.deps, home);
    expect(f.apps.get('cursor')).toEqual(NPX);
  });

  it('saves nothing for an app it cannot read, and skips apps not on this computer', async () => {
    const f = fakeApps({});
    await recordPreviousEntries(['cursor', 'codex'], LAUNCHER, f.deps, home);
    expect(loadPreviousEntries(home).clients).toEqual({});
    expect(await restoreEntries(LAUNCHER, f.deps, home)).toEqual([]);
  });

  it('reads an unreadable record as empty', () => {
    writeFileSync(join(home, PREVIOUS_ENTRIES_FILE), '{not json');
    expect(loadPreviousEntries(home)).toEqual({ v: 1, clients: {} });
  });

  it('matches the launcher path without case on Windows only', () => {
    expect(runsLauncher({ command: LAUNCHER }, LAUNCHER)).toBe(true);
    expect(runsLauncher({ command: LAUNCHER.toUpperCase() }, LAUNCHER)).toBe(
      process.platform === 'win32'
    );
    expect(runsLauncher(null, LAUNCHER)).toBe(false);
  });

  it('prints one line per app and exits 0, or 1 when an app could not be changed', async () => {
    const f = fakeApps({ 'claude-desktop': ours(), cursor: ours() });
    f.failing.add('cursor');
    let out = '';
    const code = await runRestore({
      launchers: [LAUNCHER],
      deps: f.deps,
      dir: home,
      out: (s) => (out += s),
      claudeDesktopOpen: async () => false,
    });
    expect(out).toContain('Claude Desktop: no longer set up');
    expect(out).toContain('Cursor: could not be changed');
    expect(code).toBe(1);
  });

  it('leaves Claude Desktop and its extension for later while it is open, keeping what was saved', async () => {
    const f = fakeApps({ 'claude-desktop': NPX, cursor: NPX });
    await switchOver(f, ['claude-desktop', 'cursor']);
    writeFileSync(join(home, EXTENSION_OFF_MARKER), '');
    let out = '';
    const run = (open: boolean) =>
      runRestore({
        launchers: [LAUNCHER],
        deps: f.deps,
        dir: home,
        claudeDataDir: join(dir, 'no-claude'),
        out: (s) => (out += s),
        claudeDesktopOpen: async () => open,
      });
    expect(await run(true)).toBe(RESTORE_CLAUDE_OPEN_EXIT);
    expect(f.apps.get('claude-desktop')).toEqual(ours());
    expect(f.apps.get('cursor')).toEqual(NPX);
    expect(loadPreviousEntries(home).clients['claude-desktop']).toEqual({ entry: NPX });
    expect(existsSync(join(home, EXTENSION_OFF_MARKER))).toBe(true);
    expect(out).toContain('Close Claude Desktop');
    // Once it is closed, the next run finishes the job.
    expect(await run(false)).toBe(0);
    expect(f.apps.get('claude-desktop')).toEqual(NPX);
    expect(existsSync(join(home, EXTENSION_OFF_MARKER))).toBe(false);
  });

  it('carries on past an app whose read throws', async () => {
    const f = fakeApps({ cursor: ours() });
    const deps: RestoreDeps = {
      ...f.deps,
      read: (c) => (c === 'claude-desktop' ? Promise.reject(new Error('boom')) : f.deps.read(c)),
    };
    expect(await restoreEntries(LAUNCHER, deps, home)).toEqual([
      { client: 'cursor', outcome: 'removed' },
    ]);
  });

  it('ignores a saved entry that is not a well-formed entry', () => {
    writeFileSync(
      join(home, PREVIOUS_ENTRIES_FILE),
      JSON.stringify({
        v: 1,
        clients: {
          cursor: { entry: { command: 42 } },
          codex: { entry: { command: 'npx', args: 'oops' } },
          'claude-code': { entry: NPX },
        },
      })
    );
    expect(loadPreviousEntries(home).clients).toEqual({ 'claude-code': { entry: NPX } });
  });

  it.skipIf(process.platform === 'win32')(
    'keeps the saved record private to this user',
    async () => {
      const f = fakeApps({ cursor: NPX });
      await recordPreviousEntries(['cursor'], LAUNCHER, f.deps, home);
      expect(statSync(join(home, PREVIOUS_ENTRIES_FILE)).mode & 0o077).toBe(0);
    }
  );

  it('tells Claude Desktop from Claude Code in a process listing; a failed listing counts as open', () => {
    const desktop = 'C:\\Users\\a\\AppData\\Local\\AnthropicClaude\\app-1.2\\claude.exe';
    const code = 'C:\\Users\\a\\.local\\bin\\claude.exe';
    expect(claudeOpenFromListing(0, `${code}\r\n${desktop}\r\n`)).toBe(true);
    expect(claudeOpenFromListing(0, `${code}\r\n`)).toBe(false);
    expect(claudeOpenFromListing(0, '')).toBe(false);
    expect(claudeOpenFromListing(1, '')).toBe(true);
  });
});

describe('the Claude Desktop extension', () => {
  function settingsFile(data: string, value: unknown): string {
    const folder = join(data, 'Claude Extensions Settings');
    mkdirSync(folder, { recursive: true });
    const file = join(folder, `${MCPB_EXTENSION_ID}.json`);
    writeFileSync(file, JSON.stringify(value));
    return file;
  }

  it('is turned back on only when Desktop left its marker, keeping the other settings', () => {
    const data = join(dir, 'Claude');
    const file = settingsFile(data, { isEnabled: false, userConfig: { a: 1 } });
    expect(restoreExtension(home, data)).toBe(false);
    expect(JSON.parse(readFileSync(file, 'utf8')).isEnabled).toBe(false);
    writeFileSync(join(home, EXTENSION_OFF_MARKER), '');
    expect(restoreExtension(home, data)).toBe(true);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      isEnabled: true,
      userConfig: { a: 1 },
    });
    expect(existsSync(join(home, EXTENSION_OFF_MARKER))).toBe(false);
  });

  it('drops the marker when the extension is gone', () => {
    writeFileSync(join(home, EXTENSION_OFF_MARKER), '');
    expect(restoreExtension(home, join(dir, 'no-claude'))).toBe(false);
    expect(existsSync(join(home, EXTENSION_OFF_MARKER))).toBe(false);
  });
});

describe('through install, on a real config file', () => {
  it('install --entry-command saves the npx entry and restore writes it back', async () => {
    const cfg = join(dir, 'claude_desktop_config.json');
    writeFileSync(
      cfg,
      JSON.stringify({ mcpServers: { editmamei: NPX, other: { command: 'x' } }, theme: 'dark' })
    );
    const launcher = join(dir, 'editmamei-engine.exe');
    await runInstall({
      claudeDesktopConfigPath: cfg,
      entryCommand: launcher,
      skipSkill: true,
      stdout: () => undefined,
      settingsDir: home,
      skipCursor: true,
      skipClaudeCode: true,
      skipCodex: true,
    });
    expect(JSON.parse(readFileSync(cfg, 'utf8')).mcpServers.editmamei.command).toBe(launcher);
    expect(loadPreviousEntries(home).clients['claude-desktop']).toEqual({ entry: NPX });

    const real = clientDeps({ claudeDesktopConfigPath: cfg });
    // Only Claude Desktop: the other apps on this computer are not the test's to touch.
    const deps: RestoreDeps = {
      ...real,
      read: (c) => (c === 'claude-desktop' ? real.read(c) : Promise.resolve(undefined)),
    };
    await restoreEntries(launcher, deps, home);
    const after = JSON.parse(readFileSync(cfg, 'utf8'));
    expect(after.mcpServers.editmamei).toEqual(NPX);
    expect(after.mcpServers.other).toEqual({ command: 'x' });
    expect(after.theme).toBe('dark');
  });
});

describe('readers', () => {
  it("reads Claude Code's user entry exactly, arguments with spaces and env included", () => {
    const spaced = 'C:\\Users\\John Smith\\editmamei\\dist\\index.js';
    expect(
      claudeJsonEntry({
        mcpServers: {
          editmamei: {
            type: 'stdio',
            command: 'node',
            args: [spaced],
            env: { PHOTOSHOP_PATH: 'P' },
          },
        },
      })
    ).toEqual({ command: 'node', args: [spaced], env: { PHOTOSHOP_PATH: 'P' } });
    expect(claudeJsonEntry({ mcpServers: { other: { command: 'x' } } })).toBeNull();
    expect(claudeJsonEntry({})).toBeNull();
    expect(
      claudeJsonEntry({ mcpServers: { editmamei: { type: 'http', url: 'u' } } })
    ).toBeUndefined();
    expect(
      claudeJsonEntry({ mcpServers: { editmamei: { command: 'n', args: [1] } } })
    ).toBeUndefined();
  });

  it('reads command and arguments from the Codex TOML', () => {
    const doc = parseDoc(
      ['[mcp_servers.editmamei]', 'command = "npx"', 'args = ["-y", "editmamei"]', ''].join('\n')
    );
    expect(readEntry(doc)).toEqual(NPX);
    expect(readEntry(parseDoc('[other]\nx = 1\n'))).toBeNull();
  });

  it('takes the restore launcher only as one absolute path', () => {
    expect(restoreLauncher(['--entry-command', LAUNCHER])).toBe(LAUNCHER);
    expect(restoreLauncher([`--entry-command=${LAUNCHER}`])).toBe(LAUNCHER);
    expect(restoreLauncher(['--entry-command', 'relative.exe'])).toBeNull();
    expect(restoreLauncher([])).toBeNull();
    expect(restoreLauncher(['--entry-command', LAUNCHER, '--extra'])).toBeNull();
  });
});

describe('windowsPowerShell', () => {
  it('names PowerShell by its full path under SystemRoot, never a bare name', () => {
    expect(windowsPowerShell('D:\\Win')).toBe(
      'D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
    );
    expect(windowsPowerShell('')).toBe(
      'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
    );
    expect(windowsPowerShell('relative')).toMatch(/^C:\\Windows\\/);
  });
});

describe("Desktop's shim (macOS and Linux)", () => {
  const SHIM = join(tmpdir(), 'home', '.editmamei', 'bin', 'editmamei-desktop-engine');
  const viaShim = (c: RestoreClient, env?: Record<string, string>): McpServerEntry => ({
    command: SHIM,
    args: ['--client', c],
    ...(env ? { env } : {}),
  });

  it("knows Desktop's programs by file name, wherever they are", () => {
    expect(isDesktopProgram(LAUNCHER)).toBe(true);
    expect(
      isDesktopProgram('/Applications/Editmamei Desktop.app/Contents/MacOS/editmamei-engine')
    ).toBe(true);
    expect(isDesktopProgram(SHIM)).toBe(true);
    expect(isDesktopProgram('C:\\X\\EDITMAMEI-ENGINE.EXE')).toBe(true);
    expect(isDesktopProgram('npx')).toBe(false);
    expect(isDesktopProgram('/usr/bin/editmamei-engine-old')).toBe(false);
  });

  it('never saves an entry that runs the launcher as the one to go back to when moving to the shim', async () => {
    const f = fakeApps({ cursor: NPX, codex: null });
    await switchOver(f, ['cursor', 'codex']);
    await recordPreviousEntries(['cursor', 'codex'], SHIM, f.deps, home);
    expect(loadPreviousEntries(home).clients).toEqual({
      cursor: { entry: NPX },
      codex: { entry: null },
    });
  });

  it('moves only entries that run exactly the launcher, keeping their env, and logs each move without paths', async () => {
    const env = { EDITMAMEI_LICENSE_KEY: 'k' };
    const f = fakeApps({
      cursor: ours(),
      'claude-code': { command: LAUNCHER, args: [], env },
      codex: { command: LAUNCHER + '.old', args: [] },
      'claude-desktop': NPX,
    });
    const lines = await repointEntries(LAUNCHER, SHIM, f.deps, home);
    expect(lines).toEqual([
      { client: 'cursor', outcome: 'repointed' },
      { client: 'claude-code', outcome: 'repointed' },
    ]);
    expect(f.apps.get('cursor')).toEqual(viaShim('cursor'));
    expect(f.apps.get('claude-code')).toEqual(viaShim('claude-code', env));
    expect(f.apps.get('codex')).toEqual({ command: LAUNCHER + '.old', args: [] });
    expect(f.apps.get('claude-desktop')).toEqual(NPX);
    const log = loadRepointLog(home);
    expect(log.map((r) => r.client)).toEqual(['cursor', 'claude-code']);
    const text = readFileSync(join(home, REPOINT_LOG_FILE), 'utf8');
    expect(text).not.toContain(LAUNCHER);
    expect(text).not.toContain(SHIM);
    if (process.platform !== 'win32') {
      expect(statSync(join(home, REPOINT_LOG_FILE)).mode & 0o777).toBe(0o600);
    }
    // A second run finds nothing left to move.
    expect(await repointEntries(LAUNCHER, SHIM, f.deps, home)).toEqual([]);
  });

  it('leaves Claude Desktop for a later run while it is open, and prints one JSON line', async () => {
    const f = fakeApps({ 'claude-desktop': ours(), cursor: ours() });
    f.failing.add('cursor');
    let printed = '';
    const code = await runRepoint({
      from: LAUNCHER,
      to: SHIM,
      deps: f.deps,
      dir: home,
      out: (s) => (printed += s),
      claudeDesktopOpen: async () => true,
    });
    expect(code).toBe(1);
    expect(JSON.parse(printed)).toEqual({
      lines: [
        { client: 'claude-desktop', outcome: 'waiting' },
        { client: 'cursor', outcome: 'failed' },
      ],
    });
    expect(f.apps.get('claude-desktop')).toEqual(ours());
    f.failing.clear();
    const again = await runRepoint({
      from: LAUNCHER,
      to: SHIM,
      deps: f.deps,
      dir: home,
      out: () => undefined,
      claudeDesktopOpen: async () => true,
    });
    expect(again).toBe(RESTORE_CLAUDE_OPEN_EXIT);
  });

  it('one restore of the shim and the launcher prints one summary and gives every app back what it had', async () => {
    const f = fakeApps({ cursor: NPX, codex: null });
    await switchOver(f, ['cursor', 'codex']);
    await repointEntries(LAUNCHER, SHIM, f.deps, home);
    f.apps.set('codex', ours());
    let out = '';
    const code = await runRestore({
      launchers: [SHIM, LAUNCHER],
      deps: f.deps,
      dir: home,
      claudeDataDir: join(dir, 'no-claude'),
      out: (s) => (out += s),
      claudeDesktopOpen: async () => false,
    });
    expect(code).toBe(0);
    expect(out).toBe('  ✓ Cursor: set back to its earlier setup\n  ✓ Codex: no longer set up\n');
    expect(f.apps.get('cursor')).toEqual(NPX);
    expect(f.apps.get('codex')).toBeNull();
  });

  it('takes one or more restore programs, each absolute', () => {
    expect(restoreLaunchers(['--entry-command', SHIM, `--entry-command=${LAUNCHER}`])).toEqual([
      SHIM,
      LAUNCHER,
    ]);
    expect(restoreLaunchers([])).toBeNull();
    expect(restoreLaunchers(['--entry-command', SHIM, '--entry-command'])).toBeNull();
    expect(restoreLaunchers(['--entry-command', SHIM, 'x'])).toBeNull();
    expect(restoreLaunchers(['--entry-command', 'rel'])).toBeNull();
  });

  it('restoring the shim, then the launcher, gives every app back what it had', async () => {
    const f = fakeApps({ cursor: NPX, codex: null, 'claude-code': NPX });
    await switchOver(f, ['cursor', 'codex', 'claude-code']);
    await repointEntries(LAUNCHER, SHIM, f.deps, home);
    f.apps.set('claude-code', ours());
    await restoreEntries(SHIM, f.deps, home);
    expect(f.apps.get('cursor')).toEqual(NPX);
    expect(f.apps.get('codex')).toBeNull();
    // Still on the launcher: its saved entry was kept for the next restore.
    expect(f.apps.get('claude-code')).toEqual(ours());
    await restoreEntries(LAUNCHER, f.deps, home);
    expect(f.apps.get('claude-code')).toEqual(NPX);
    expect(loadPreviousEntries(home).clients).toEqual({});
  });

  it('takes repoint paths only as --from and --to, both absolute and different', () => {
    expect(repointPaths(['--from', LAUNCHER, '--to', SHIM])).toEqual({ from: LAUNCHER, to: SHIM });
    expect(repointPaths(['--to', SHIM, '--from', LAUNCHER])).toBeNull();
    expect(repointPaths(['--from', 'rel', '--to', SHIM])).toBeNull();
    expect(repointPaths(['--from', LAUNCHER, '--to', LAUNCHER])).toBeNull();
    expect(repointPaths(['--from', LAUNCHER, '--to', SHIM, '--x'])).toBeNull();
  });

  it('install --entry-client-arg gives each app its own --client args; without it the entry has none', async () => {
    const cfg = join(dir, 'claude_desktop_config.json');
    const cursorCfg = join(dir, 'cursor.json');
    writeFileSync(cfg, JSON.stringify({ mcpServers: { editmamei: NPX } }));
    writeFileSync(cursorCfg, JSON.stringify({ mcpServers: {} }));
    const base = {
      claudeDesktopConfigPath: cfg,
      cursorConfigPath: cursorCfg,
      skipSkill: true,
      stdout: () => undefined,
      settingsDir: home,
      skipClaudeCode: true,
      skipCodex: true,
    };
    await runInstall({ ...base, entryCommand: SHIM, entryClientArg: true });
    const read = (p: string) => JSON.parse(readFileSync(p, 'utf8')).mcpServers.editmamei;
    expect(read(cfg)).toMatchObject({ command: SHIM, args: ['--client', 'claude-desktop'] });
    expect(read(cursorCfg)).toMatchObject({ command: SHIM, args: ['--client', 'cursor'] });
    expect(loadPreviousEntries(home).clients['claude-desktop']).toEqual({ entry: NPX });

    await runInstall({ ...base, entryCommand: LAUNCHER });
    expect(read(cfg)).toMatchObject({ command: LAUNCHER, args: [] });
    expect(read(cursorCfg)).toMatchObject({ command: LAUNCHER, args: [] });
    // Moving from the shim to the launcher saved neither as the entry to go back to.
    expect(loadPreviousEntries(home).clients['claude-desktop']).toEqual({ entry: NPX });
  });
});
