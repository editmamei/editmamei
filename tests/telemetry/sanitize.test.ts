import { describe, it, expect, vi } from 'vitest';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  sanitizeMessage,
  sanitizeSnippet,
  sanitizeStderrTail,
  MAX_SNIPPET_LEN,
  MAX_STDERR_TAIL_LEN,
} from '@editmamei/telemetry/sanitize.ts';
import { looksLikeAbsolutePath } from '@editmamei/telemetry/events.ts';
import { PATHS_TO_CLEAN } from '../fixtures/paths-to-clean.js';

describe('sanitizeMessage', () => {
  it('collapses an absolute Windows path to its basename', () => {
    const out = sanitizeMessage('failed reading C:\\Work\\Client\\secret.psd while opening');
    expect(out).not.toContain('\\');
    expect(out).not.toContain('C:');
    expect(out).toContain('secret.psd');
  });

  it('collapses an absolute POSIX path to its basename', () => {
    const out = sanitizeMessage('open /Users/amber/Pictures/raw/shoot.psd failed');
    expect(out).toContain('shoot.psd');
    expect(out).not.toContain('/Users/amber');
  });

  it('redacts the running home directory', () => {
    const inside = join(homedir(), 'Desktop', 'a.psd');
    const out = sanitizeMessage(`could not write ${inside}`);
    expect(out).not.toContain(homedir());
  });

  it('redacts the home directory in every spelling', () => {
    const [variable, homes] =
      process.platform === 'win32'
        ? ['USERPROFILE', ['C:\\Users\\Jane Doe', 'C:\\\\Users\\\\Jane Doe', 'C:/Users/Jane Doe']]
        : ['HOME', ['/Users/Jane Doe']];
    vi.stubEnv(variable, homes[0]);
    try {
      expect(homedir()).toBe(homes[0]);
      for (const home of homes)
        for (const text of [
          `cannot open ${home}`,
          `cannot open "${home}"`,
          `cannot open '${home}'.`,
        ])
          expect(sanitizeMessage(text), text).not.toMatch(/Jane|Doe/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('stays quick on long text that is almost a path', () => {
    for (const piece of [
      '\\',
      '\\\\a',
      "a' ",
      'a ',
      "'",
      '/a',
      '~\\',
      'C:\\a ',
      'Users\\',
      '\\?',
    ]) {
      const start = performance.now();
      sanitizeMessage('C:\\' + piece.repeat(4000));
      sanitizeMessage(piece.repeat(4000));
      expect(performance.now() - start, JSON.stringify(piece)).toBeLessThan(2000);
    }
  });

  it('leaves content-free text (and "I/O") untouched in substance', () => {
    const out = sanitizeMessage('I/O error: command not currently available');
    expect(out).toContain('command not currently available');
  });

  it('preserves non-path slash punctuation ("I/O", "read/write") unchanged', () => {
    // Single-segment, non-anchored slashes are word punctuation, not paths — the
    // single-segment-POSIX redaction must NOT fire on them (M7 over-redaction guard).
    expect(sanitizeMessage('I/O error')).toBe('I/O error');
    expect(sanitizeMessage('read/write conflict')).toBe('read/write conflict');
    expect(sanitizeMessage('and/or both fail')).toBe('and/or both fail');
  });

  it('redacts a single-segment absolute POSIX path (M7 — bare client codename)', () => {
    // `/ClientCodename` survived before the fix: basenamePaths only matched 2+ segments,
    // then the leading-`/` strip exposed the bare name. Now it collapses to a marker.
    const out = sanitizeMessage('could not open /ClientCodename for write');
    expect(out).not.toContain('ClientCodename');
    expect(looksLikeAbsolutePath(out)).toBe(false);
  });

  it('redacts a username under a Users/<name> parent not returned by homedir() (M low fallback)', () => {
    // DOS 8.3 / junction representations carry the username under a `Users/` parent the
    // literal homedir-prefix scan never sees. The generic fallback scrubs it.
    const out = sanitizeMessage('mount failed at C:\\Users\\ALICE~1');
    expect(out).not.toContain('ALICE~1');
    expect(looksLikeAbsolutePath(out)).toBe(false);
  });

  it('always yields a value the server path-guard accepts', () => {
    for (const m of [
      'C:\\Users\\me\\a.psd',
      '/etc/passwd contents',
      'mixed C:/x/y and /a/b/c paths',
      '\\\\server\\share\\file',
      'file:///Users/me/Pictures/raw.psd',
    ]) {
      expect(looksLikeAbsolutePath(sanitizeMessage(m))).toBe(false);
    }
  });

  it('basenames UNC paths so directory/client names do not survive', () => {
    const out = sanitizeMessage('write failed \\\\nas\\ClientAcme\\project42\\final.psd');
    expect(out).toContain('final.psd');
    expect(out).not.toContain('ClientAcme');
    expect(out).not.toContain('project42');
  });

  it('basenames file:// URLs', () => {
    const out = sanitizeMessage('load file:///Users/amber/Secret/Project/shot.psd failed');
    expect(out).toContain('shot.psd');
    expect(out).not.toContain('Secret');
    expect(out).not.toContain('Project');
  });

  it('truncates to the cap', () => {
    expect(sanitizeMessage('x'.repeat(5000)).length).toBeLessThanOrEqual(2000);
  });

  // Everything after "not found:" is user content — the requested name is a
  // tool argument (the doc promises arguments never ship) and the Have:/
  // (have:) inventories name OTHER layers/channels off the user's canvas.
  // The message shape survives so classification and debugging still work.
  it('redacts the requested name and the "Have:" inventory from name-miss errors', () => {
    const out = sanitizeMessage(
      'Error selecting layer: Layer not found: ClientShoot-v2. Have: ClientName-final, NDA-brand-mark (+3 more)'
    );
    expect(out).toContain('Layer not found: [redacted]');
    expect(out).not.toContain('ClientShoot-v2');
    expect(out).not.toContain('ClientName-final');
    expect(out).not.toContain('NDA-brand-mark');
  });

  it('a close-paren inside a channel name cannot break out of the redaction', () => {
    // The earlier inventory-scoped rule used /\(have: [^)]*\)/ and stopped at
    // the first ')' inside a name, leaking every name after it.
    const out = sanitizeMessage(
      'Channel not found: cutout (have: Red, Green, Blue, Alpha 1 (backup), ClientName-mask)'
    );
    expect(out).toContain('Channel not found: [redacted]');
    expect(out).not.toContain('ClientName-mask');
    expect(out).not.toContain('backup');
  });

  it('redacts per-line so a multi-line stderr tail keeps its later lines', () => {
    const out = sanitizeMessage(
      'Layer not found: X. Have: ClientA, ClientB\nPS error 1302 at line 55\nstack: doApply'
    );
    expect(out).toContain('Layer not found: [redacted]');
    expect(out).not.toContain('ClientA');
    expect(out).toContain('PS error 1302 at line 55');
    expect(out).toContain('stack: doApply');
  });

  describe('paths whose folder names contain spaces, apostrophes or doubled separators', () => {
    for (const [label, path] of PATHS_TO_CLEAN) {
      it(`keeps only the file name: ${label}`, () => {
        const out = sanitizeMessage(`failed reading ${path} while opening`);
        expect(out).toBe('failed reading x.psd while opening');
        expect(sanitizeMessage(`must end in .jpg, got "${path}".`)).toBe(
          'must end in .jpg, got "x.psd".'
        );
      });
    }

    it('keeps only the file name when the path ends the message', () => {
      expect(sanitizeMessage('open C:\\Projects\\Acme Corp\\x.psd')).toBe('open x.psd');
    });
  });

  it('keeps only the file name when a quoted path holds an apostrophe', () => {
    expect(sanitizeMessage("could not open 'D:\\Clients\\O'Brien\\x.psd' for write")).toBe(
      "could not open 'x.psd' for write"
    );
  });

  it('never leaks a folder name when a quoted path is followed by slash-bearing words', () => {
    // These over-match and lose the file name too; the guard is only that no folder survives.
    for (const m of [
      "open 'C:\\Clients\\Acme Corp\\x.psd' and/or retry",
      "open '/Volumes/Acme Corp/a.psd' and/or '/Clients/Acme/c.psd'",
    ]) {
      const out = sanitizeMessage(m);
      expect(out).not.toContain('Acme');
      expect(out).not.toContain('Clients');
      expect(out).not.toContain('Volumes');
    }
  });

  it('keeps only the file name when a quoted POSIX or tilde path holds an apostrophe', () => {
    expect(sanitizeMessage("could not open '/Volumes/O'Brien/x.psd' for write")).toBe(
      "could not open 'x.psd' for write"
    );
    expect(sanitizeMessage("could not open '~/O'Brien/x.psd' for write")).toBe(
      "could not open 'x.psd' for write"
    );
    expect(sanitizeMessage("could not open 'file:///Volumes/O'Brien/x.psd' for write")).toBe(
      "could not open 'x.psd' for write"
    );
  });

  it('keeps a possessive after the file name as plain text', () => {
    expect(sanitizeMessage("C:\\Work\\Client\\file.psd's size is too large")).toBe(
      "file.psd's size is too large"
    );
  });

  it('basenames each of several paths with apostrophes in one message', () => {
    expect(sanitizeMessage("copy C:\\A's\\x.psd to D:\\Kids' Photos\\y.psd failed")).toBe(
      'copy x.psd to y.psd failed'
    );
  });

  it('redacts a single-segment POSIX path whose name holds an apostrophe', () => {
    expect(sanitizeMessage("could not open /O'Brien for write")).toBe(
      'could not open /… for write'
    );
    expect(sanitizeMessage("could not open /Kids' for write")).toBe('could not open /… for write');
  });

  it('redacts a whole username that holds an apostrophe under a Users parent', () => {
    expect(sanitizeMessage("mount failed at C:\\Users\\O'Brien")).toBe('mount failed at ~');
  });

  it('leaves non-path text with spaces untouched', () => {
    const text = 'Acme Corp layer failed: read/write error and/or timeout, retry in 5 s';
    expect(sanitizeMessage(text)).toBe(text);
  });
});

describe('sanitizeSnippet', () => {
  it('clamps to the snippet cap', () => {
    expect(sanitizeSnippet('a'.repeat(500)).length).toBeLessThanOrEqual(MAX_SNIPPET_LEN);
  });
});

describe('sanitizeStderrTail', () => {
  it('clamps to the stderr cap and stays path-guard-safe', () => {
    const out = sanitizeStderrTail('C:\\logs\\x ' + 'y'.repeat(5000));
    expect(out.length).toBeLessThanOrEqual(MAX_STDERR_TAIL_LEN);
    expect(looksLikeAbsolutePath(out)).toBe(false);
  });
});
