import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writePrivateAtomic } from '@editmamei/cli/private-file.ts';
import { appendRepointLog, loadRepointLog, REPOINT_LOG_FILE } from '@editmamei/cli/repoint-log.ts';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'editmamei-private-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const tmpName = (file: string) => `${file}.editmamei.${process.pid}.tmp`;

describe('writePrivateAtomic', () => {
  it('replaces the file, readable only by this user, and leaves no temporary file', () => {
    const file = join(dir, 'f.json');
    writeFileSync(file, 'old');
    writePrivateAtomic(file, 'new');
    expect(readFileSync(file, 'utf8')).toBe('new');
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual(['f.json']);
  });

  it('never writes through a link left at the temporary name', () => {
    if (process.platform === 'win32') return; // making a link needs extra rights on Windows
    const file = join(dir, 'f.json');
    const victim = join(dir, 'victim');
    writeFileSync(victim, 'keep');
    symlinkSync(victim, tmpName(file));
    writePrivateAtomic(file, 'new');
    expect(readFileSync(victim, 'utf8')).toBe('keep');
    expect(lstatSync(file).isSymbolicLink()).toBe(false);
    expect(readFileSync(file, 'utf8')).toBe('new');
  });

  it('starts over from a leftover temporary file', () => {
    const file = join(dir, 'f.json');
    writeFileSync(tmpName(file), 'stale from a run that died');
    writePrivateAtomic(file, 'new');
    expect(readFileSync(file, 'utf8')).toBe('new');
    expect(existsSync(tmpName(file))).toBe(false);
  });

  it('is how the re-point log is written', () => {
    if (process.platform === 'win32') return;
    const victim = join(dir, 'victim');
    writeFileSync(victim, 'keep');
    symlinkSync(victim, tmpName(join(dir, REPOINT_LOG_FILE)));
    appendRepointLog([{ at: '2026-12-05T00:00:00.000Z', client: 'cursor' }], dir);
    expect(readFileSync(victim, 'utf8')).toBe('keep');
    expect(loadRepointLog(dir)).toEqual([{ at: '2026-12-05T00:00:00.000Z', client: 'cursor' }]);
    expect(statSync(join(dir, REPOINT_LOG_FILE)).mode & 0o777).toBe(0o600);
  });
});
