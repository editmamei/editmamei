import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { namedInside, reallyInside } from '@editmamei/utils/inside-folder.ts';

describe('namedInside', () => {
  it('takes the folder and what is below it, not beside, above or on another drive', () => {
    expect(namedInside('/out/a', '/out/a', 'linux')).toBe(true);
    expect(namedInside('/out/a', '/out/a/b/c.png', 'linux')).toBe(true);
    expect(namedInside('/out/a', '/out/a/..b.png', 'linux')).toBe(true);
    expect(namedInside('/out/a', '/out/ab/c.png', 'linux')).toBe(false);
    expect(namedInside('/out/a', '/out/a/../c.png', 'linux')).toBe(false);
    expect(namedInside('/out/a', '/out', 'linux')).toBe(false);
    expect(namedInside('C:/out', 'C:/out/c.png', 'win32')).toBe(true);
    expect(namedInside('C:/out', 'D:/out/c.png', 'win32')).toBe(false);
  });

  it('tells folders apart by letter case where the disk does', () => {
    expect(namedInside('/out/aB3', '/out/Ab3/x.png', 'linux')).toBe(false);
    expect(namedInside('/out/aB3', '/out/Ab3/x.png', 'darwin')).toBe(true);
    expect(namedInside('C:/Out', 'c:/out/x.png', 'win32')).toBe(true);
  });
});

describe('reallyInside', () => {
  let base: string;
  let root: string;
  let other: string;
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'em-inside-'));
    root = join(base, 'root');
    other = join(base, 'other');
    mkdirSync(join(root, 'sub'), { recursive: true });
    mkdirSync(other);
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  it('takes files and folders that do not exist yet, the root itself included', () => {
    writeFileSync(join(root, 'sub', 'there.png'), '');
    for (const p of ['sub/there.png', 'sub/new.png', 'new/deep/er.png', '..name.png', '.']) {
      expect(reallyInside(root, join(root, p)), p).toBe(true);
    }
    expect(reallyInside(join(base, 'later'), join(base, 'later', 'x.png'))).toBe(true);
    expect(reallyInside(join(base, 'later'), join(base, 'x.png'))).toBe(false);
  });

  it('follows a link: out is out, in is in, and one to nowhere is refused', () => {
    symlinkSync(other, join(root, 'out'), 'junction');
    symlinkSync(join(root, 'sub'), join(root, 'in'), 'junction');
    expect(reallyInside(root, join(root, 'out', 'x.png'))).toBe(false);
    expect(reallyInside(root, join(root, 'out', 'new', 'x.png'))).toBe(false);
    expect(reallyInside(root, join(root, 'in', 'x.png'))).toBe(true);
    rmSync(other, { recursive: true });
    expect(reallyInside(root, join(root, 'out', 'x.png'))).toBe(false);
  });

  it('works when the root is itself reached through a link', () => {
    symlinkSync(root, join(base, 'alias'), 'junction');
    expect(reallyInside(join(base, 'alias'), join(base, 'alias', 'x.png'))).toBe(true);
    expect(reallyInside(join(base, 'alias'), join(root, 'x.png'))).toBe(true);
    expect(reallyInside(join(base, 'alias'), join(other, 'x.png'))).toBe(false);
  });
});
