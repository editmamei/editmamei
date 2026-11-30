import { describe, expect, it } from 'vitest';
import {
  cliClientId,
  isClaudeRunningError,
  parseJsonOutput,
  useDesktopArgs,
  type CliOutput
} from '../src/lib/cli';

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

describe('install arguments', () => {
  it('maps client ids to the CLI spelling', () => {
    expect(cliClientId('claude_desktop')).toBe('claude-desktop');
    expect(cliClientId('cursor')).toBe('cursor');
  });
  it('builds the entry-command install call', () => {
    expect(useDesktopArgs('C:\\L\\editmamei-engine.exe', ['claude_desktop', 'claude_code'])).toEqual([
      'install',
      '--entry-command',
      'C:\\L\\editmamei-engine.exe',
      '--clients',
      'claude-desktop,claude-code',
      '--skip-skill'
    ]);
  });
});

describe('isClaudeRunningError', () => {
  it('matches the refusal Rust sends, as a string or an Error', () => {
    expect(isClaudeRunningError('claude_running')).toBe(true);
    expect(isClaudeRunningError(new Error('claude_running'))).toBe(true);
    expect(isClaudeRunningError('other')).toBe(false);
  });
});
