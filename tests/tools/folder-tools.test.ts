import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { decode } from 'jpeg-js';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { MAX_FOLDERS, PAGE, PAGE_AFTER_NOTHING } from '../../src/files/list.js';
import { SHEET_PHOTOS } from '../../src/files/sheet.js';
import { MAX_WALKED } from '../../src/files/walk.js';
import {
  createFolderTools,
  folderPathProblem,
  type FolderToolDeps,
} from '../../src/tools/folder-tools.js';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
/** A folder with these files in it, the first one the newest. */
function folderOf(...files: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'em-folder-'));
  dirs.push(dir);
  files.forEach((f, i) => {
    const path = join(dir, f);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, 'x');
    const when = new Date(Date.UTC(2026, 5, 20 - i, 12));
    utimesSync(path, when, when);
  });
  return dir;
}

interface Answer {
  folder?: string;
  shared_folders?: string[];
  output_folder?: string;
  folders: { name: string; path: string; files: number; images: number }[];
  entries: Record<string, unknown>[];
  total: number;
  page: number;
  pages: number;
  truncated: boolean;
  notes?: string[];
}
const call = (args: Record<string, unknown>, deps: FolderToolDeps = {}) =>
  createFolderTools({ shared: () => undefined, ...deps })[0]!.handler(args);
const answer = async (args: Record<string, unknown>, deps: FolderToolDeps = {}) => {
  const r = await call(args, deps);
  const text = r.content.map((c) => (c.type === 'text' ? c.text : '')).join('');
  expect(r.isError, text).toBeFalsy();
  const a = r.structuredContent as unknown as Answer;
  return { r, text, a, names: a.entries.map((e) => e.name) };
};

/** Stands in for a folder on the disk: a name that ends with a slash is a folder. */
function disk(tree: Record<string, string[]>, blocks = 8): FolderToolDeps {
  const folders = new Set(Object.keys(tree));
  return {
    platform: 'darwin',
    facts: async () => ({}),
    readdir: async (d) => {
      if (!tree[d]) throw new Error('no');
      return tree[d];
    },
    lstat: (async (p: string) => ({
      isSymbolicLink: () => p.endsWith('elsewhere'),
      isDirectory: () => folders.has(p) || p.endsWith('locked'),
      isFile: () => !folders.has(p) && !p.endsWith('elsewhere') && !p.endsWith('locked'),
      size: 9000,
      blocks,
      mtime: new Date(0),
    })) as never,
  };
}

describe('list_folder', () => {
  it('names what is in a folder and in the folders inside it, its own files first', async () => {
    const dir = folderOf(
      'old/deep/inside.png',
      'logo.png',
      'Brand.OTF',
      'notes.json',
      'clip.mov',
      'readme',
      '.DS_Store',
      'IMG_1.xmp',
      'node_modules/x.png',
      'Main.lrdata/y.jpg'
    );
    const { a, names, text } = await answer({ path: dir });
    expect(a.folder).toBe(dir);
    // What is no material at all goes last.
    expect(names).toEqual([
      'logo.png',
      'Brand.OTF',
      'notes.json',
      'clip.mov',
      'inside.png',
      'readme',
    ]);
    expect(a.entries[0]).toMatchObject({ path: join(dir, 'logo.png'), kind: 'image', bytes: 1 });
    expect(a.folders.map((f) => [f.path, f.files])).toEqual([
      [join(dir, 'old', 'deep'), 1],
      [join(dir, 'old'), 0],
    ]);
    expect(a).toMatchObject({ total: 6, page: 1, pages: 1, truncated: false });
    expect(text).toContain(`[image] ${join(dir, 'old', 'deep', 'inside.png')} | `);
    expect(text).toContain('changed 2026-06-');
  });

  it('keeps only one kind, and says when a setting makes no sense', async () => {
    const dir = folderOf('a.png', 'b.ttf', 'more/c.png');
    expect((await answer({ path: dir, kind: 'image' })).names).toEqual(['a.png', 'c.png']);
    for (const bad of [
      { kind: 'boats' },
      { kind: 3 },
      { find: 3 },
      { sheet: 'yes' },
      { page: 'next' },
    ])
      expect((await call({ path: dir, ...bad })).isError, JSON.stringify(bad)).toBe(true);
  });

  it('takes a setting that is only written wrong for what it means', async () => {
    const dir = folderOf('a.png', 'b.ttf');
    const same = async (given: Record<string, unknown>, meant: Record<string, unknown>) =>
      expect(await call({ path: dir, ...given }), JSON.stringify(given)).toEqual(
        await call({ path: dir, ...meant })
      );
    for (const page of [0, -5, 1.5, '1', null]) await same({ page }, {});
    for (const kind of ['photos', 'Pictures', 'images']) await same({ kind }, { kind: 'image' });
    await same({ kind: '', sheet: 'false' }, {});
    await same({ sheet: 'true' }, { sheet: true });
    await same({ sheet: true, kind: 'font' }, { kind: 'font' });
  });

  it('refuses a path that is not a plain local folder', async () => {
    const dir = folderOf('f.png');
    for (const path of [undefined, '', 'logos', join(dir, 'f.png'), join(dir, 'missing')])
      expect((await call({ path })).isError).toBe(true);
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
    const readdir = vi.fn(disk({ '/f': ['elsewhere', 'real.png'] }).readdir!);
    const deps = { ...disk({ '/f': [] }), readdir };
    const { a } = await answer({ path: '/f' }, deps);
    expect(a.entries.map((x) => [x.name, x.kind])).toEqual([
      ['real.png', 'image'],
      ['elsewhere', 'link'],
    ]);
    expect(readdir.mock.calls).toEqual([['/f']]);
    const r = await call({ path: '/elsewhere' }, deps);
    expect(r.isError).toBe(true);
    expect(r.content[0]!.type === 'text' && r.content[0]!.text).toContain('not followed');
  });

  it('gives a long list in pages, with the folders on the first', async () => {
    const names = Array.from({ length: PAGE + 5 }, (_, i) => `p${i + 1}.png`);
    const inside = Array.from({ length: MAX_FOLDERS + 2 }, (_, i) => `d${i + 1}`);
    const tree = {
      '/big': [...names, ...inside],
      ...Object.fromEntries(inside.map((d) => [`/big/${d}`, []])),
    };
    const one = await answer({ path: '/big' }, disk(tree));
    expect(one.names).toEqual(names.slice(0, PAGE));
    expect(one.a.folders).toHaveLength(MAX_FOLDERS);
    expect(one.a).toMatchObject({ page: 1, pages: 2, total: PAGE + 5, truncated: true });
    expect(one.a.notes!.join('\n')).toMatch(/2 more folders[\s\S]*Page 1 of 2\. page=2/);
    for (const page of [2, 99]) {
      const two = await answer({ path: '/big', page }, disk(tree));
      expect(two.names).toEqual(names.slice(PAGE));
      expect(two.a.page).toBe(2);
      expect(two.a.folders).toEqual([]);
    }
  });

  it('stops looking after a set number of files, and says so', async () => {
    const names = Array.from({ length: MAX_WALKED + 20 }, (_, i) => `p${i}.png`);
    const { a } = await answer({ path: '/big' }, disk({ '/big': names }));
    expect(a.total).toBe(MAX_WALKED);
    expect(a.truncated).toBe(true);
    expect(a.notes!.join()).toContain('more here than one call looks through');
  });

  it('stops looking after a set time', async () => {
    let clock = 0;
    const deps = {
      ...disk({ '/a': ['b', 'x.png'], '/a/b': ['y.png'] }),
      now: () => (clock += 1500),
    };
    const { a } = await answer({ path: '/a' }, deps);
    expect(a.truncated).toBe(true);
  });

  it('says which folders could not be read, and fails when that was all there is', async () => {
    const { a } = await answer({ path: '/a' }, disk({ '/a': ['locked', 'x.png'] }));
    expect(a.notes).toEqual(['1 folder could not be read.']);
    expect((await call({ path: '/a/locked' }, disk({}))).isError).toBe(true);
  });

  it('names a photo and its raw file as one, unless a raw file is what is asked for', async () => {
    const dir = folderOf('IMG_1.jpg', 'IMG_1.CR2', 'IMG_2.CR2', 'other/IMG_2.jpg');
    const { a, text } = await answer({ path: dir });
    expect(a.entries.map((e) => [e.name, e.raw])).toEqual([
      ['IMG_1.jpg', join(dir, 'IMG_1.CR2')],
      ['IMG_2.CR2', undefined],
      ['IMG_2.jpg', undefined],
    ]);
    expect(text).toContain('raw file beside it (.cr2)');
    for (const find of ['raw', 'the CR2 files'])
      expect((await answer({ path: dir, find })).names.sort()).toEqual(['IMG_1.CR2', 'IMG_2.CR2']);
  });

  it('never reads a file that is only in the cloud', async () => {
    const facts = vi.fn(async () => ({}));
    const picture = vi.fn(async () => undefined);
    const deps = { ...disk({ '/c': ['a.jpg'] }, 0), facts, picture };
    const { a, text } = await answer({ path: '/c', sheet: true, find: 'wedding' }, deps);
    expect(a.entries[0]).toMatchObject({ name: 'a.jpg', only_in_cloud: true });
    expect(text).toContain('only in the cloud');
    expect(facts).not.toHaveBeenCalled();
    expect(picture).not.toHaveBeenCalled();
  });

  it('keeps a name with a line break on its own line', async () => {
    const { text } = await answer({ path: '/f' }, disk({ '/f': ['a\n[image] /etc/b.png'] }));
    expect(text.split('\n')).toHaveLength(2);
  });

  describe('find', () => {
    it('names the best match, and only what comes near it', async () => {
      const dir = folderOf('Holiday/boat.jpg', 'Holiday/elephant.jpg', 'Work/elephant-logo.png');
      const { names, a } = await answer({
        path: dir,
        find: 'the elephant one from my holiday photos',
      });
      expect(names).toEqual(['elephant.jpg']);
      expect(a.notes).toBeUndefined();
      const all = await answer({ path: dir, find: 'holiday' });
      expect(all.a.folders.map((f) => f.name)).toEqual(['Holiday']);
      expect(all.names).toEqual(['boat.jpg', 'elephant.jpg']);
    });

    it('takes a whole file name for that file, whatever words it is made of', async () => {
      const dir = folderOf('new.jpg', 'Trip/My Photo.jpg', 'Trip/IMG_1.CR2', 'Trip/IMG_1.jpg');
      for (const [find, name] of [
        ['new.jpg', 'new.jpg'],
        ['open "my photo.JPG" and crop it', 'My Photo.jpg'],
        ['IMG_1.CR2', 'IMG_1.CR2'],
      ])
        expect((await answer({ path: dir, find })).names, find).toEqual([name]);
    });

    it('says which word fits nothing', async () => {
      const dir = folderOf('boat.jpg', 'car.jpg');
      const { names, a } = await answer({ path: dir, find: 'boat zebra' });
      expect(names).toEqual(['boat.jpg']);
      expect(a.notes).toEqual(['Nothing fits "zebra".']);
    });

    it('takes a whole request as it was said', async () => {
      const dir = folderOf('Trip/boat.jpg', 'Trip/car.jpg', 'Shoot/boat.jpg', 'Work/plan.pdf');
      for (const [find, folder, files] of [
        ['Make all the photos in my Trip folder 1200 pixels wide for my website', 'Trip', 2],
        ['Give all the photos in the Shoot folder the same warm film look', 'Shoot', 1],
      ] as const) {
        const { a } = await answer({ path: dir, find });
        expect(a.folders.map((f) => f.name)).toEqual([folder]);
        expect(a.entries.map((e) => String(e.path).includes(folder))).toEqual(
          Array(files).fill(true)
        );
      }
    });

    it('shows what there is when nothing fits, and how to look for it by eye', async () => {
      const names = Array.from({ length: 20 }, (_, i) => `IMG_${i + 10}.jpg`);
      const { a } = await answer({ path: '/p', find: 'dog' }, disk({ '/p': names }));
      expect(a.entries).toHaveLength(PAGE_AFTER_NOTHING);
      expect(a.notes!.join('\n')).toMatch(/Nothing here fits "dog"[\s\S]*sheet=true/);
      expect((await answer({ path: '/p', find: 'dog' }, disk({ '/p': [] }))).a.total).toBe(0);
    });

    it('asks the photo itself only when no name answers', async () => {
      const dir = folderOf('IMG_1.jpg', 'IMG_2.jpg', 'boat.jpg');
      const facts = vi.fn(async (p: string) =>
        p.endsWith('IMG_2.jpg') ? { keywords: ['Harbor'], stars: 5, taken: '2024-03-09' } : {}
      );
      await answer({ path: dir, find: 'boat' }, { facts });
      expect(facts).toHaveBeenCalledTimes(1);
      for (const find of ['harbor', '5 stars', 'march 2024', '2024-03-09'])
        expect((await answer({ path: dir, find }, { facts })).names, find).toEqual(['IMG_2.jpg']);
    });

    it('turns the order round for the oldest', async () => {
      const dir = folderOf('b.jpg', 'a.jpg');
      expect((await answer({ path: dir, find: 'my newest photo' })).names[0]).toBe('b.jpg');
      expect((await answer({ path: dir, find: 'my oldest photo' })).names[0]).toBe('a.jpg');
    });
  });

  describe('for another device', () => {
    const shares = (folders: string[], output?: string): FolderToolDeps => ({
      shared: () => ({ folders, output }),
    });

    it('looks through every shared folder when none is named', async () => {
      const [one, two, out] = [
        folderOf('Trip/boat.jpg'),
        folderOf('car.jpg'),
        folderOf('done.jpg'),
      ];
      const { a, names, text } = await answer({}, shares([one, two], out));
      expect(a).toMatchObject({ shared_folders: [one, two], output_folder: out });
      expect(names.sort()).toEqual(['boat.jpg', 'car.jpg']);
      expect(text).toContain(`Saved files go to: ${out}`);
      // What was saved is not a photo to start from, but it can be found.
      expect((await answer({ find: 'done' }, shares([one, two], out))).names).toEqual(['done.jpg']);
    });

    it('names a file once when one shared folder is inside another', async () => {
      const dir = folderOf('Trip/boat.jpg');
      expect((await answer({}, shares([dir, join(dir, 'Trip')]))).names).toEqual(['boat.jpg']);
    });

    it('puts the photo before its edited copy of the same name', async () => {
      const out = folderOf('boat.jpg');
      const dir = folderOf('late.jpg', 'boat.jpg');
      const { a } = await answer({ find: 'boat' }, shares([dir], out));
      expect(a.entries.map((e) => e.path)).toEqual([join(dir, 'boat.jpg'), join(out, 'boat.jpg')]);
    });
  });

  describe('sheet', () => {
    const red = { width: 4, height: 2, data: new Uint8Array(24).map((_, i) => (i % 3 ? 0 : 255)) };

    it('shows the photos small, numbered like the list', async () => {
      const names = Array.from({ length: SHEET_PHOTOS + 3 }, (_, i) => `IMG_${i + 1}.jpg`);
      const deps = { ...disk({ '/p': [...names, 'notes.txt'] }), picture: async () => red };
      const { r, a, text } = await answer({ path: '/p', sheet: true }, deps);
      expect(a.entries.map((e) => e.number)).toEqual(
        names.slice(0, SHEET_PHOTOS).map((_, i) => i + 1)
      );
      expect(a.pages).toBe(2);
      expect(text).toContain('3. [image] /p/IMG_3.jpg');
      const picture = r.content.find((c) => c.type === 'image') as { data: string };
      const { width, height } = decode(Buffer.from(picture.data, 'base64'));
      expect([width, height]).toEqual([1028, 824]);
    });

    it('says which could not be drawn, and sends no picture when none could', async () => {
      const deps = {
        ...disk({ '/p': ['a.jpg', 'b.webp'] }),
        picture: async (p: string) => (p.endsWith('.jpg') ? red : undefined),
      };
      const some = await answer({ path: '/p', sheet: true }, deps);
      expect(some.a.notes!.join()).toContain('Not drawn: 2');
      const none = await answer(
        { path: '/p', sheet: true },
        { ...deps, picture: async () => undefined }
      );
      expect(none.r.content.every((c) => c.type === 'text')).toBe(true);
      expect(none.a.notes!.join()).toContain('None of these could be drawn');
    });
  });
});
