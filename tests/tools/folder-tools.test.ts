import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  MAX_FOLDER_ENTRIES,
  createFolderTools,
  folderPathProblem,
  type FolderEntry,
} from '../../src/tools/folder-tools.js';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'em-folder-'));
  dirs.push(d);
  return d;
}

const call = (args: Record<string, unknown>, deps = {}) =>
  createFolderTools(deps)[0]!.handler(args);
const entriesOf = (r: Awaited<ReturnType<typeof call>>) =>
  (r.structuredContent as { entries: FolderEntry[] }).entries;

describe('list_folder', () => {
  it('lists one level: subfolders and files with kind, size and full path, hidden files left out', async () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'logo.png'), Buffer.alloc(10));
    writeFileSync(join(dir, 'Brand.OTF'), Buffer.alloc(3));
    writeFileSync(join(dir, 'notes.json'), '{}');
    writeFileSync(join(dir, 'clip.mov'), Buffer.alloc(1));
    writeFileSync(join(dir, 'readme'), 'x');
    writeFileSync(join(dir, '.DS_Store'), 'x');
    mkdirSync(join(dir, 'old'));
    writeFileSync(join(dir, 'old', 'inside.png'), 'x');
    const r = await call({ path: dir });
    expect(r.isError).toBeFalsy();
    const e = entriesOf(r);
    expect(e.map((x) => [x.name, x.kind])).toEqual([
      ['Brand.OTF', 'font'],
      ['clip.mov', 'video'],
      ['logo.png', 'image'],
      ['notes.json', 'data'],
      ['old', 'folder'],
      ['readme', 'other'],
    ]);
    expect(e.find((x) => x.name === 'logo.png')).toMatchObject({
      path: join(dir, 'logo.png'),
      bytes: 10,
    });
    expect(e.find((x) => x.name === 'old')!.bytes).toBeUndefined();
    // Not entered: the file inside the subfolder is not listed.
    expect(e.some((x) => x.name === 'inside.png')).toBe(false);
    expect(r.content[0]!.type === 'text' && r.content[0]!.text).toContain('5 files, 1 folder');
  });

  it('a kind filter keeps the subfolders', async () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'a.png'), 'x');
    writeFileSync(join(dir, 'b.ttf'), 'x');
    mkdirSync(join(dir, 'more'));
    expect(entriesOf(await call({ path: dir, kind: 'image' })).map((x) => x.name)).toEqual([
      'a.png',
      'more',
    ]);
    expect((await call({ path: dir, kind: 'pictures' })).isError).toBe(true);
  });

  it('refuses a path that is not a plain local folder', async () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'f.png'), 'x');
    for (const path of [undefined, '', 'logos', join(dir, 'f.png'), join(dir, 'missing')]) {
      expect((await call({ path })).isError).toBe(true);
    }
    // Written as given (join would fold the ".." away): refused for the ".." itself, though the parent exists.
    const up = await call({ path: `${dir}/old/..` });
    expect(up.isError).toBe(true);
    expect(up.content[0]!.type === 'text' && up.content[0]!.text).toContain('".."');
  });

  it('refuses network shares, device paths and ".." parts on Windows, by the local-path rule', () => {
    expect(folderPathProblem('\\\\server\\share\\logos', 'win32')).toContain('own drives');
    expect(folderPathProblem('\\\\?\\C:\\logos', 'win32')).toContain('own drives');
    expect(folderPathProblem('\\logos', 'win32')).toContain('drive letter');
    expect(folderPathProblem('C:\\Users\\me\\..\\other', 'win32')).toContain('".."');
    expect(folderPathProblem('C:/Users/me/logos', 'win32')).toBeUndefined();
    expect(folderPathProblem('/Users/me/../other', 'darwin')).toContain('".."');
    expect(folderPathProblem('/Users/me/logos..v2', 'darwin')).toBeUndefined();
  });

  it('shows a link without following it, and will not list a folder that is itself a link', async () => {
    const at = (kind: 'dir' | 'file' | 'link') => ({
      isSymbolicLink: () => kind === 'link',
      isDirectory: () => kind === 'dir',
      isFile: () => kind === 'file',
      size: 5,
      mtime: new Date(0),
    });
    const deps = {
      platform: 'darwin',
      readdir: async () => ['elsewhere', 'real.png'],
      lstat: (async (p: string) =>
        at(p === '/f' ? 'dir' : p.endsWith('elsewhere') ? 'link' : 'file')) as never,
    };
    const e = entriesOf(await call({ path: '/f' }, deps));
    expect(e.map((x) => [x.name, x.kind])).toEqual([
      ['elsewhere', 'link'],
      ['real.png', 'image'],
    ]);
    const linked = { ...deps, lstat: (async () => at('link')) as never };
    const r = await call({ path: '/f' }, linked);
    expect(r.isError).toBe(true);
    expect(r.content[0]!.type === 'text' && r.content[0]!.text).toContain('not followed');
  });

  it(`stops at ${MAX_FOLDER_ENTRIES} entries and says so`, async () => {
    const names = Array.from(
      { length: MAX_FOLDER_ENTRIES + 20 },
      (_, i) => `p${String(i).padStart(4, '0')}.png`
    );
    const st = {
      isSymbolicLink: () => false,
      isDirectory: () => false,
      isFile: () => true,
      size: 1,
      mtime: new Date(0),
    };
    const r = await call(
      { path: '/big' },
      {
        platform: 'darwin',
        readdir: async () => names,
        lstat: (async (p: string) =>
          p === '/big' ? { ...st, isDirectory: () => true, isFile: () => false } : st) as never,
      }
    );
    expect(entriesOf(r)).toHaveLength(MAX_FOLDER_ENTRIES);
    expect((r.structuredContent as { truncated: boolean }).truncated).toBe(true);
  });
});
