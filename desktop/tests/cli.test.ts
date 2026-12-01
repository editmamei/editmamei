import { describe, expect, it } from 'vitest';
import { installOutcome, isClaudeRunningError, parseJsonOutput, type CliOutput } from '../src/lib/cli';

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
