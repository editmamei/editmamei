import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isOnPath, resolveExecutable } from '@editmamei/cli/clients/shell.ts';

// The lookups read PATH entries directly, so they run the same on every runner when the
// platform is passed in. Windows rules are checked with Windows-style file names on disk.
describe('PATH lookup for client binaries', () => {
  let root: string;
  let bin: string;
  let cwdDir: string;
  const savedCwd = process.cwd();

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'editmamei-path-'));
    bin = join(root, 'bin');
    cwdDir = join(root, 'project');
    mkdirSync(bin);
    mkdirSync(cwdDir);
    for (const name of ['tool.exe', 'launcher.cmd', 'posixtool']) {
      writeFileSync(join(bin, name), '');
    }
    chmodSync(join(bin, 'posixtool'), 0o755);
    // A planted binary in the folder the command runs from.
    writeFileSync(join(cwdDir, 'claude.exe'), '');
    writeFileSync(join(cwdDir, 'claude'), '');
    chmodSync(join(cwdDir, 'claude'), 0o755);
    process.chdir(cwdDir);
  });

  afterAll(() => {
    process.chdir(savedCwd);
    rmSync(root, { recursive: true, force: true });
  });

  it('never finds a binary in the current folder, even with an empty or "." PATH entry', async () => {
    for (const platform of ['win32', 'linux'] as const) {
      const sep = platform === 'win32' ? ';' : ':';
      const env = { PATH: ['', '.', 'project', bin].join(sep) };
      expect(await resolveExecutable('claude', { platform, env })).toBeNull();
      expect(await isOnPath('claude', { platform, env })).toBe(false);
    }
  });

  it('resolves to the absolute file in a PATH folder', async () => {
    expect(await resolveExecutable('tool', { platform: 'win32', env: { PATH: bin } })).toBe(
      join(bin, 'tool.exe')
    );
    if (process.platform !== 'win32') {
      expect(await resolveExecutable('posixtool', { platform: 'linux', env: { PATH: bin } })).toBe(
        join(bin, 'posixtool')
      );
    }
  });

  it('on Windows, runs only .com and .exe but detects any PATHEXT launcher', async () => {
    const env = { PATH: bin, PATHEXT: '.COM;.EXE;.BAT;.CMD' };
    expect(await resolveExecutable('launcher', { platform: 'win32', env })).toBeNull();
    expect(await isOnPath('launcher', { platform: 'win32', env })).toBe(true);
  });

  it('accepts a Windows PATH entry written in double quotes', async () => {
    const env = { PATH: `"${bin}"` };
    expect(await resolveExecutable('tool', { platform: 'win32', env })).toBe(join(bin, 'tool.exe'));
  });

  it('treats a name with a separator as not found', async () => {
    const env = { PATH: bin };
    expect(await resolveExecutable('bin/tool', { platform: 'win32', env })).toBeNull();
    expect(await resolveExecutable('..\\bin\\tool', { platform: 'win32', env })).toBeNull();
  });
});
