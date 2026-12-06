import { describe, expect, it } from 'vitest';
import {
  installOutcome,
  isClaudeRunningError,
  isCurrentClient,
  isLicenseKeyShape,
  parseJsonOutput,
  type CliOutput,
  type ClientReport
} from '../src/lib/cli';

const client = (command: string | undefined, entry: ClientReport['entry'] = 'desktop-launcher') =>
  ({ id: 'cursor', entry, command }) as unknown as ClientReport;

describe('isLicenseKeyShape', () => {
  it('accepts a well-formed key', () => {
    expect(isLicenseKeyShape('EDITMAMEI-ABCD-1234_x')).toBe(true);
  });
  it('refuses empty, long, spaced, odd and option-like text', () => {
    for (const bad of ['', 'a'.repeat(201), 'a b', 'a\nb', '<b>html</b>', '\u{1F600}', '--json', '-x']) {
      expect(isLicenseKeyShape(bad)).toBe(false);
    }
    expect(isLicenseKeyShape('a'.repeat(200))).toBe(true);
  });
});

describe('isCurrentClient', () => {
  const unix = '/home/u/.editmamei/bin/editmamei-desktop-engine';
  const win = 'C:\\Users\\u\\.editmamei\\bin\\editmamei-desktop-engine.exe';
  it('matches the bare launcher and the launcher with --client', () => {
    expect(isCurrentClient(client(unix), unix)).toBe(true);
    expect(isCurrentClient(client(`${unix} --client cursor`), unix)).toBe(true);
  });
  it('is exact on Mac and Linux', () => {
    expect(isCurrentClient(client(unix.toUpperCase()), unix)).toBe(false);
  });
  it('ignores case on Windows', () => {
    expect(isCurrentClient(client(win.toLowerCase()), win)).toBe(true);
    expect(isCurrentClient(client(`${win.toUpperCase()} --client cursor`), win)).toBe(true);
  });
  it('rejects another path, other args, other entries and a missing command', () => {
    expect(isCurrentClient(client('/opt/other --client cursor'), unix)).toBe(false);
    expect(isCurrentClient(client(`${unix}2 --client cursor`), unix)).toBe(false);
    expect(isCurrentClient(client(`${unix} --other`), unix)).toBe(false);
    expect(isCurrentClient(client(unix, 'npx'), unix)).toBe(false);
    expect(isCurrentClient(client(undefined), unix)).toBe(false);
  });
});

const out = (code: number, stdout = '', stderr = ''): CliOutput => ({ code, stdout, stderr });

describe('parseJsonOutput', () => {
  it('parses stdout JSON', () => {
    expect(parseJsonOutput<{ a: number }>(out(0, '{"a":1}'))).toEqual({ a: 1 });
  });
  it('throws stderr on a non-zero exit', () => {
    expect(() => parseJsonOutput(out(1, '', 'boom\n'))).toThrow('boom');
  });
  it('throws a readable error on non-JSON output', () => {
    expect(() => parseJsonOutput(out(0, 'hello'))).toThrow(/did not return JSON/);
  });
});

describe('installOutcome', () => {
  it('is ok when every client line is a success', () => {
    expect(installOutcome(out(0, '  \u2713 Claude Code: registered\n'))).toBe('ok');
  });
  it('is partial when the CLI exits 0 but a client failed', () => {
    expect(installOutcome(out(0, '  \u2713 Cursor: registered\n  \u2717 Codex: boom\n'))).toBe('partial');
  });
  it('is failed on a non-zero exit', () => {
    expect(installOutcome(out(1, '', 'all MCP clients failed'))).toBe('failed');
  });
});

describe('isClaudeRunningError', () => {
  it('matches the refusal Rust sends, by its code', () => {
    expect(isClaudeRunningError({ code: 'claude_running', message: 'Claude Desktop is open. Close it, then try again.' })).toBe(true);
    expect(isClaudeRunningError({ code: 'error', message: 'claude_running' })).toBe(false);
    expect(isClaudeRunningError('claude_running')).toBe(false);
    expect(isClaudeRunningError(new Error('other'))).toBe(false);
  });
});
