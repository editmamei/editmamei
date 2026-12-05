import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseListForEntry } from '@editmamei/cli/clients/claude-code.ts';

/**
 * Claude Code adapter wraps the `claude mcp` CLI. We can't safely shell
 * out from the test runner (the developer's real Claude Code state would
 * be touched), so spawn-level integration is mocked: vi.mock replaces
 * `shell.ts` with deterministic stubs and we assert the adapter chose
 * the right CLI calls in the right order.
 *
 * The pure `parseListForEntry` helper is tested separately — no mocking
 * needed since it's a regex over a string.
 */

describe('parseListForEntry', () => {
  it('returns the right-of-colon command for a present entry', () => {
    const out = `
some-other-server: foo
editmamei: npx -y editmamei
another: bar baz
`;
    expect(parseListForEntry(out)).toBe('npx -y editmamei');
  });

  it('handles --dev style entries', () => {
    const out = 'editmamei: node /path/to/dist/index.js';
    expect(parseListForEntry(out)).toBe('node /path/to/dist/index.js');
  });

  it('drops the health marker current Claude Code appends', () => {
    expect(parseListForEntry('editmamei: node /x/index.js - ✔ Connected')).toBe('node /x/index.js');
    expect(parseListForEntry('editmamei: npx -y editmamei - ✘ Failed to connect')).toBe(
      'npx -y editmamei'
    );
  });

  it('returns null when editmamei is absent', () => {
    expect(parseListForEntry('other: stuff\nanother: thing')).toBeNull();
  });

  it('returns null on empty output', () => {
    expect(parseListForEntry('')).toBeNull();
  });

  it('does not match a partial-name row', () => {
    expect(parseListForEntry('editmamei-tester: should-not-match')).toBeNull();
  });
});

describe('Claude Code adapter (mocked shell)', () => {
  type RunResult = { exitCode: number; stdout: string; stderr: string };
  type RunFn = (cmd: string, args: string[]) => Promise<RunResult>;

  // Mutable handles so individual tests can override per-call behavior.
  let onPathHandler: (cmd: string) => Promise<boolean>;
  let runCaptureHandler: RunFn;

  beforeEach(() => {
    // The first describe statically imports from claude-code.ts (line 2),
    // caching it AND shell.ts before this doMock runs. resetModules only ran
    // in afterEach, so the FIRST test here loaded the real (unmocked) shell and
    // failed on any box where `claude` is actually on PATH — it passed in CI
    // only because the real isOnPath returns false there. Reset up front so
    // every test, including the first, picks up the mock.
    vi.resetModules();
    onPathHandler = async () => true;
    runCaptureHandler = async () => ({ exitCode: 0, stdout: '', stderr: '' });

    vi.doMock('@editmamei/cli/clients/shell.ts', () => ({
      resolveExecutable: async (cmd: string) =>
        (await onPathHandler(cmd)) ? `/opt/claude/bin/${cmd}` : null,
      runCapture: (cmd: string, args: string[]) => runCaptureHandler(cmd, args),
    }));
  });

  afterEach(() => {
    vi.resetModules();
    vi.doUnmock('@editmamei/cli/clients/shell.ts');
  });

  it('install: skips cleanly when `claude` is not on PATH', async () => {
    onPathHandler = async () => false;
    const { installClaudeCode } = await import('@editmamei/cli/clients/claude-code.ts');

    const r = await installClaudeCode({ command: 'npx', args: ['-y', 'editmamei'] });
    expect(r.status).toBe('skipped');
    expect(r.detail).toMatch(/claude binary not on PATH/);
  });

  it('install: no-op when an identical entry is already registered', async () => {
    const calls: { cmd: string; args: string[] }[] = [];
    runCaptureHandler = async (cmd, args) => {
      calls.push({ cmd, args });
      if (args[0] === 'mcp' && args[1] === 'list') {
        return { exitCode: 0, stdout: 'editmamei: npx -y editmamei', stderr: '' };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    };

    const { installClaudeCode } = await import('@editmamei/cli/clients/claude-code.ts');
    const r = await installClaudeCode({ command: 'npx', args: ['-y', 'editmamei'] });

    expect(r.status).toBe('unchanged');
    // Only the `list` call should have been made — no `add`.
    expect(calls.length).toBe(1);
    expect(calls[0].args[1]).toBe('list');
    // The resolved absolute path is spawned, never the bare name.
    expect(calls[0].cmd).toBe('/opt/claude/bin/claude');
  });

  it('install: removes-then-adds when an existing different entry is registered', async () => {
    const calls: string[] = [];
    runCaptureHandler = async (cmd, args) => {
      calls.push(args.join(' '));
      if (args[1] === 'list') {
        return { exitCode: 0, stdout: 'editmamei: node /old/path', stderr: '' };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    };

    const { installClaudeCode } = await import('@editmamei/cli/clients/claude-code.ts');
    const r = await installClaudeCode({ command: 'npx', args: ['-y', 'editmamei'] });

    expect(r.status).toBe('updated');
    // Expect: list, remove, add.
    expect(calls.length).toBe(3);
    expect(calls[0]).toContain('list');
    expect(calls[1]).toContain('remove');
    expect(calls[2]).toContain('add');
    expect(calls[2]).toContain('npx');
    expect(calls[2]).toContain('-y');
    expect(calls[2]).toContain('editmamei');
  });

  it('install: creates when no editmamei entry exists', async () => {
    let lastAddArgs: string[] = [];
    runCaptureHandler = async (cmd, args) => {
      if (args[1] === 'list') {
        return { exitCode: 0, stdout: 'other-server: blah', stderr: '' };
      }
      if (args[1] === 'add') lastAddArgs = args;
      return { exitCode: 0, stdout: '', stderr: '' };
    };

    const { installClaudeCode } = await import('@editmamei/cli/clients/claude-code.ts');
    const r = await installClaudeCode({ command: 'npx', args: ['-y', 'editmamei'] });

    expect(r.status).toBe('created');
    // The add call uses --scope user.
    expect(lastAddArgs).toContain('--scope');
    expect(lastAddArgs[lastAddArgs.indexOf('--scope') + 1]).toBe('user');
  });

  it('install: an entry with env values is written into ~/.claude.json, never into a command line', async () => {
    const calls: string[][] = [];
    runCaptureHandler = async (cmd, args) => {
      calls.push(args);
      return { exitCode: 0, stdout: '', stderr: '' };
    };
    const dir = mkdtempSync(join(tmpdir(), 'cc-'));
    const configPath = join(dir, '.claude.json');
    writeFileSync(
      configPath,
      JSON.stringify({ numStartups: 3, mcpServers: { other: { command: 'x' } } })
    );

    const { installClaudeCode } = await import('@editmamei/cli/clients/claude-code.ts');
    const entry = { command: 'node', args: ['/l.js'], env: { EDITMAMEI_LICENSE_KEY: 'k-secret' } };
    const r = await installClaudeCode(entry, { configPath });

    expect(r.status).toBe('created');
    expect(calls).toEqual([]);
    const saved = JSON.parse(readFileSync(configPath, 'utf8'));
    expect(saved.numStartups).toBe(3);
    expect(saved.mcpServers.other).toEqual({ command: 'x' });
    expect(saved.mcpServers.editmamei).toEqual({ type: 'stdio', ...entry });
    if (process.platform !== 'win32') expect(statSync(configPath).mode & 0o777).toBe(0o600);

    expect((await installClaudeCode(entry, { configPath })).status).toBe('unchanged');
    const next = { ...entry, env: { EDITMAMEI_LICENSE_KEY: 'k-other' } };
    expect((await installClaudeCode(next, { configPath })).status).toBe('updated');
    expect(calls).toEqual([]);
  });

  it('install: a ~/.claude.json that is not a JSON object is left alone', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-'));
    const configPath = join(dir, '.claude.json');
    writeFileSync(configPath, '{ not json');

    const { installClaudeCode } = await import('@editmamei/cli/clients/claude-code.ts');
    const r = await installClaudeCode(
      { command: 'node', args: [], env: { K: 'v' } },
      { configPath }
    );

    expect(r.status).toBe('failed');
    expect(readFileSync(configPath, 'utf8')).toBe('{ not json');
  });

  it('install: an entry without env values goes through claude mcp add with no -e flag', async () => {
    let lastAddArgs: string[] = [];
    runCaptureHandler = async (cmd, args) => {
      if (args[1] === 'add') lastAddArgs = args;
      return { exitCode: 0, stdout: '', stderr: '' };
    };

    const { installClaudeCode } = await import('@editmamei/cli/clients/claude-code.ts');
    await installClaudeCode({ command: 'npx', args: ['-y', 'editmamei'], env: {} });

    expect(lastAddArgs).toEqual([
      'mcp',
      'add',
      '--scope',
      'user',
      'editmamei',
      '--',
      'npx',
      '-y',
      'editmamei',
    ]);
  });

  it('install: surfaces a failed claude mcp add as failed status', async () => {
    runCaptureHandler = async (cmd, args) => {
      if (args[1] === 'list') return { exitCode: 0, stdout: '', stderr: '' };
      if (args[1] === 'add') return { exitCode: 2, stdout: '', stderr: 'something broke' };
      return { exitCode: 0, stdout: '', stderr: '' };
    };

    const { installClaudeCode } = await import('@editmamei/cli/clients/claude-code.ts');
    const r = await installClaudeCode({ command: 'npx', args: ['-y', 'editmamei'] });

    expect(r.status).toBe('failed');
    expect(r.error).toContain('something broke');
  });

  it('uninstall: skips when claude not on PATH', async () => {
    onPathHandler = async () => false;
    const { uninstallClaudeCode } = await import('@editmamei/cli/clients/claude-code.ts');
    const r = await uninstallClaudeCode();
    expect(r.status).toBe('skipped');
  });

  it('uninstall: absent when claude mcp list shows no editmamei entry', async () => {
    runCaptureHandler = async (cmd, args) => {
      if (args[1] === 'list') {
        return { exitCode: 0, stdout: 'unrelated: foo', stderr: '' };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    };
    const { uninstallClaudeCode } = await import('@editmamei/cli/clients/claude-code.ts');
    const r = await uninstallClaudeCode();
    expect(r.status).toBe('absent');
  });

  it('uninstall: removes when entry is present', async () => {
    const calls: string[] = [];
    runCaptureHandler = async (cmd, args) => {
      calls.push(args.join(' '));
      if (args[1] === 'list') {
        return { exitCode: 0, stdout: 'editmamei: npx -y editmamei', stderr: '' };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    };
    const { uninstallClaudeCode } = await import('@editmamei/cli/clients/claude-code.ts');
    const r = await uninstallClaudeCode();
    expect(r.status).toBe('removed');
    expect(calls.some((c) => c.includes('remove'))).toBe(true);
  });

  it('status: not-detected when claude missing', async () => {
    onPathHandler = async () => false;
    const { statusClaudeCode } = await import('@editmamei/cli/clients/claude-code.ts');
    const r = await statusClaudeCode();
    expect(r.status).toBe('not-detected');
  });

  it('status: registered with the parsed command on success', async () => {
    const calls: string[][] = [];
    runCaptureHandler = async (_cmd, args) => {
      calls.push(args);
      return {
        exitCode: 0,
        stdout:
          'editmamei:\n  Scope: User config\n  Status: \u2714 Connected\n  Type: stdio\n  Command: npx\n  Args: -y editmamei\n  Environment:\n',
        stderr: '',
      };
    };
    const { statusClaudeCode } = await import('@editmamei/cli/clients/claude-code.ts');
    const r = await statusClaudeCode();
    expect(r.status).toBe('registered');
    expect(r.command).toBe('npx -y editmamei');
    // One server asked about, not the health-checked list of all of them.
    expect(calls).toEqual([['mcp', 'get', 'editmamei']]);
  });

  it('status: a launcher entry with no arguments reads as just the command', async () => {
    runCaptureHandler = async () => ({
      exitCode: 0,
      stdout: 'editmamei:\n  Command: C:\\L\\editmamei-engine.exe\n  Args:\n  Environment:\n',
      stderr: '',
    });
    const { statusClaudeCode } = await import('@editmamei/cli/clients/claude-code.ts');
    const r = await statusClaudeCode();
    expect(r.command).toBe('C:\\L\\editmamei-engine.exe');
  });

  it('status: not-registered when claude has no such server', async () => {
    runCaptureHandler = async () => ({
      exitCode: 1,
      stdout: '',
      stderr: 'No MCP server named "editmamei". Configured servers: a, b',
    });
    const { statusClaudeCode } = await import('@editmamei/cli/clients/claude-code.ts');
    expect((await statusClaudeCode()).status).toBe('not-registered');
  });

  it('status: error when claude mcp get fails', async () => {
    runCaptureHandler = async () => ({
      exitCode: 1,
      stdout: '',
      stderr: 'config corrupted',
    });
    const { statusClaudeCode } = await import('@editmamei/cli/clients/claude-code.ts');
    const r = await statusClaudeCode();
    expect(r.status).toBe('error');
    expect(r.error).toContain('config corrupted');
  });
});
