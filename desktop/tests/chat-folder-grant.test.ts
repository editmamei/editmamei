import { describe, expect, it } from 'vitest';
import { ApprovalPolicy, type Places } from '../src/lib/chat/approvals';
import {
  folderReadPaths,
  folderToGrant,
  grantableFolder,
  homeAliases,
  insideFolder,
  parentFolder,
  pathArgLines,
  readPaths,
  samePath,
  writePaths
} from '../src/lib/chat/tools';

const schema = (...names: string[]) => ({ type: 'object', properties: Object.fromEntries(names.map((n) => [n, { type: 'string' }])) });
const tools: Record<string, unknown> = {
  list_folder: { name: 'list_folder', annotations: { readOnlyHint: true }, inputSchema: schema('path') },
  ps_open_document: { name: 'ps_open_document', annotations: {}, inputSchema: schema('file_path') },
  make_video: { name: 'make_video', annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true } },
  make_graphic: { name: 'make_graphic', annotations: { openWorldHint: true } },
  ps_export: { name: 'ps_export', annotations: {}, inputSchema: schema('output_path') },
  ps_delete_layer: { name: 'ps_delete_layer', annotations: { destructiveHint: true } }
};

/** A fake file system: each path resolves to itself unless a link says otherwise; missing paths resolve to null. */
function fs(links: Record<string, string> = {}, missing: string[] = []) {
  return async (p: string) => (missing.includes(p) ? null : (links[p] ?? p));
}
const policy = (realPath = fs()) => new ApprovalPolicy((n) => tools[n] as never, () => 'risky', realPath);
const placed = (places: Partial<Places>, mode: 'all' | 'risky' = 'all', realPath = fs(), entries: string[] = []) =>
  new ApprovalPolicy(
    (n) => tools[n] as never,
    () => mode,
    realPath,
    async () => ({ work: null, temp: null, home: null, ...places }),
    async (p) => entries.includes(p)
  );
/** A read outside every allowed place: asked each time, whatever the mode. */
const outside = { destructive: false, everyTime: true, outside: true };
/** A save outside every allowed place: asked each time, whatever the mode. */
const savesOutside = { destructive: false, everyTime: true, writeOutside: true };
let n = 0;
const call = (name: string, args: Record<string, unknown>) => ({ id: `${name}-${++n}`, name, args });
const live = () => new AbortController().signal;

async function grant(p: ApprovalPolicy, path: string) {
  const c = call('list_folder', { path });
  expect(await p.check(c)).toEqual(outside);
  const answer = p.ask(c, live());
  p.decide(c.id, c.name, 'allow-folder');
  expect(await answer).toBe(true);
}

describe('folder grant', () => {
  it('after "allow this folder", listing it and reading its files asks no path question', async () => {
    const p = policy();
    await grant(p, '/Users/me/Brand');
    expect(await p.check(call('list_folder', { path: '/Users/me/Brand' }))).toBeNull();
    expect(await p.check(call('list_folder', { path: '/Users/me/Brand/old' }))).toBeNull();
    expect(await p.check(call('list_folder', { path: '/Users/me/Brand', find: 'red logo', kind: 'image', sheet: true, page: 2 }))).toBeNull();
    expect(await p.check(call('ps_open_document', { file_path: '/Users/me/Brand/logo.png' }))).toEqual({ destructive: false, everyTime: false });
    expect(
      await p.check(call('make_video', { op: 'preview', files: { logo: '/Users/me/Brand/logo.svg', font: '/Users/me/Brand/f.otf' } }))
    ).toEqual({ destructive: false, everyTime: false });
    expect(await p.check(call('make_graphic', { op: 'preview', slots: { a: '/Users/me/Brand/a.png' } }))).toEqual({ destructive: false, everyTime: false });
    expect(await p.check(call('make_graphic', { op: 'preview', words: ['Yard Sale'], slots: { a: '/Users/me/Brand/a.png' } }))).toEqual({ destructive: false, everyTime: false });
  });

  it('"allow for this chat" on a call the grant narrowed then covers the tool, while paths are still checked', async () => {
    const p = policy();
    await grant(p, '/Users/me/Brand');
    const c = call('make_video', { op: 'preview', files: { logo: '/Users/me/Brand/logo.svg' } });
    expect(await p.check(c)).not.toBeNull();
    const answer = p.ask(c, live());
    p.decide(c.id, c.name, 'allow-chat');
    expect(await answer).toBe(true);
    expect(await p.check(call('make_video', { op: 'preview', files: { logo: '/Users/me/Brand/x.png' } }))).toBeNull();
    // Still asked every time: a file outside the folder, and a render's output path.
    expect(await p.check(call('make_video', { op: 'preview', files: { logo: '/Users/me/Other/x.png' } }))).toEqual(outside);
    expect(
      await p.check(call('make_video', { op: 'render', files: { logo: '/Users/me/Brand/x.png' }, output_path: '/Users/me/Brand/out.mp4' }))
    ).toEqual({ destructive: false, everyTime: true });
  });

  it('writes, outside files, hidden parts, links out and missing files still ask', async () => {
    const realPath = fs({ '/Users/me/Brand/shortcut/key.png': '/Users/me/.ssh/key.png' }, ['/Users/me/Brand/gone.png']);
    const p = policy(realPath);
    await grant(p, '/Users/me/Brand');
    const asks = { destructive: false, everyTime: true };
    expect(await p.check(call('ps_export', { output_path: '/Users/me/Brand/out.png' }))).toEqual(asks);
    expect(await p.check(call('ps_open_document', { file_path: '/Users/me/Brandnew/a.png' }))).toEqual(outside);
    expect(await p.check(call('ps_open_document', { file_path: '/Users/me/Brand/.secret/a.png' }))).toEqual(outside);
    expect(await p.check(call('ps_open_document', { file_path: '/Users/me/Brand/shortcut/key.png' }))).toEqual(outside);
    expect(await p.check(call('ps_open_document', { file_path: '/Users/me/Brand/gone.png' }))).toEqual(outside);
    // One file outside the folder is enough to ask.
    expect(
      await p.check(call('make_video', { op: 'preview', files: { a: '/Users/me/Brand/a.png', b: '/Users/me/Desktop/b.png' } }))
    ).toEqual(outside);
    expect(await p.check(call('ps_delete_layer', {}))).toEqual({ destructive: true, everyTime: true });
  });

  it('plain "allow" on a listing grants nothing, and a new chat forgets the folders', async () => {
    const p = policy();
    const c = call('list_folder', { path: '/Users/me/Brand' });
    await p.check(c);
    const answer = p.ask(c, live());
    p.decide(c.id, c.name, 'allow');
    expect(await answer).toBe(true);
    expect(await p.check(call('list_folder', { path: '/Users/me/Brand' }))).not.toBeNull();
    await grant(p, '/Users/me/Brand');
    expect(await p.check(call('list_folder', { path: '/Users/me/Brand' }))).toBeNull();
    p.clear();
    expect(await p.check(call('list_folder', { path: '/Users/me/Brand' }))).not.toBeNull();
  });

  it('a folder grant resolving after the chat was cleared is dropped', async () => {
    let release: (v: string) => void = () => {};
    const slow = (path: string) => (path === '/Users/me/Brand' ? new Promise<string>((r) => (release = r)) : Promise.resolve(path));
    const p = policy(slow);
    const c = call('list_folder', { path: '/Users/me/Brand' });
    const answer = p.ask(c, live());
    p.decide(c.id, c.name, 'allow-folder');
    await answer;
    p.clear();
    release('/Users/me/Brand');
    await new Promise((r) => setTimeout(r, 0));
    expect(await p.check(call('list_folder', { path: '/Users/me/Brand/x' }))).not.toBeNull();
  });

  it('a drive, a root or a top folder like C:/Users is never granted', async () => {
    for (const root of ['/', '/Users', 'C:\\', 'C:\\Users']) {
      const p = policy();
      await grant(p, root);
      expect(await p.check(call('list_folder', { path: root }))).not.toBeNull();
    }
  });

  it('a folder that is itself a link, or resolves to another place, is not granted', async () => {
    const linked = policy(fs({ '/Users/me/Brand': '/Users/me', '/tmp/assets': '/private/tmp/assets' }));
    await grant(linked, '/Users/me/Brand');
    await grant(linked, '/tmp/assets');
    expect(await linked.check(call('list_folder', { path: '/Users/me/Brand' }))).not.toBeNull();
    expect(await linked.check(call('ps_open_document', { file_path: '/Users/me/photo.png' }))).toEqual(outside);
    expect(await linked.check(call('list_folder', { path: '/tmp/assets' }))).not.toBeNull();
  });

  it('a read argument nested deeper than a map of paths, or an argument the tool entry does not name, asks', async () => {
    const p = policy();
    await grant(p, '/Users/me/Brand');
    const asks = { destructive: false, everyTime: true };
    const deep = { op: 'preview', files: { a: '/Users/me/Brand/a.png', b: { src: '/Users/me/Documents/tax.pdf' } } };
    expect(await p.check(call('make_video', deep))).toEqual(outside);
    const extra = { op: 'preview', files: { a: '/Users/me/Brand/a.png' }, script: 'x', bpm: 120, loudness: -14 };
    expect(await p.check(call('make_video', extra))).toEqual(asks);
  });

  it('on Windows a grant matches by resolved path, without case', async () => {
    const p = policy(fs({ 'c:/work/brand/logo.png': 'C:\\Work\\Brand\\logo.png', 'C:/Work/Brand': 'C:\\Work\\Brand' }));
    await grant(p, 'C:/Work/Brand');
    expect(await p.check(call('ps_open_document', { file_path: 'c:/work/brand/logo.png' }))).toEqual({ destructive: false, everyTime: false });
    expect(await p.check(call('ps_open_document', { file_path: 'C:\\Other\\logo.png' }))).toEqual(outside);
  });

  it('an answer is judged on the call that was asked about, not the name passed back', async () => {
    const p = policy();
    // The card passes back list_folder, which would grant nothing for these arguments; the stored name grants the file's folder.
    const c = call('ps_open_document', { file_path: '/Users/me/Brand/a.png' });
    const answer = p.ask(c, live());
    p.decide(c.id, 'list_folder', 'allow-folder');
    expect(await answer).toBe(true);
    expect(await p.check(call('list_folder', { path: '/Users/me/Brand' }))).toBeNull();
  });

  it('a call that also carries a stray path reads both, so no single folder is offered', async () => {
    const p = policy();
    const c = call('ps_open_document', { file_path: '/Users/me/Brand/a.png', path: '/Users/me/Other' });
    expect(await p.check(c)).toEqual(outside);
    const answer = p.ask(c, live());
    p.decide(c.id, c.name, 'allow-folder');
    expect(await answer).toBe(true);
    expect(await p.check(call('list_folder', { path: '/Users/me/Brand' }))).toEqual(outside);
    expect(await p.check(call('list_folder', { path: '/Users/me/Other' }))).toEqual(outside);
  });

  it('"allow for this folder" on a file grants the folder it is in', async () => {
    const p = policy();
    const c = call('ps_open_document', { file_path: '/Users/me/Shoot/a.png' });
    expect(await p.check(c)).toEqual(outside);
    const answer = p.ask(c, live());
    p.decide(c.id, c.name, 'allow-folder');
    expect(await answer).toBe(true);
    expect(await p.check(call('list_folder', { path: '/Users/me/Shoot' }))).toBeNull();
    expect(await p.check(call('list_folder', { path: '/Users/me' }))).toEqual(outside);
  });
});

describe('working folder', () => {
  const places = { work: '/Users/me/Work', temp: '/tmp/me', home: '/Users/me' };

  it('"allow all" mode runs reads inside the working folder and the temp folder, and asks about any other', async () => {
    const p = placed(places);
    expect(await p.check(call('ps_open_document', { file_path: '/Users/me/Work/a.png' }))).toBeNull();
    expect(await p.check(call('ps_open_document', { file_path: '/Users/me/Work/sub/deep/a.png' }))).toBeNull();
    expect(await p.check(call('list_folder', { path: '/Users/me/Work' }))).toBeNull();
    expect(await p.check(call('ps_place_image', { file_path: '/tmp/me/editmamei-a.png' }))).toBeNull();
    expect(await p.check(call('ps_open_document', { file_path: '/Users/me/Documents/tax.png' }))).toEqual(outside);
    expect(await p.check(call('list_folder', { path: '/Users/me' }))).toEqual(outside);
    expect(await p.check(call('ps_open_document', { file_path: '/Users/me/Work/.ssh/id' }))).toEqual(outside);
    // Calls that read nothing still run without asking in this mode, and so do saves inside the allowed places.
    expect(await p.check(call('ps_export', { output_path: '/Users/me/Work/o.png' }))).toBeNull();
    expect(await p.check(call('ps_delete_layer', {}))).toBeNull();
  });

  it('a read argument that is not a path or a map of paths asks', async () => {
    const p = placed(places);
    expect(await p.check(call('ps_open_document', { file_path: ['/Users/me/Work/a.png'] }))).toBeNull();
    expect(await p.check(call('ps_open_document', { file_path: 42 }))).toEqual(outside);
  });

  it('a working folder that is the home folder, above it, a root, or a link elsewhere counts for nothing', async () => {
    for (const work of ['/Users/me', '/Users', '/', 'relative/dir']) {
      const p = placed({ ...places, work });
      expect(await p.check(call('ps_open_document', { file_path: '/Users/me/Work/a.png' }))).toEqual(outside);
    }
    const linked = placed(places, 'all', fs({ '/Users/me/Work': '/Users/me' }));
    expect(await linked.check(call('ps_open_document', { file_path: '/Users/me/a.png' }))).toEqual(outside);
  });

  it('no working folder: every read asks, and a granted folder still counts', async () => {
    const p = placed({ home: '/Users/me' });
    const c = call('list_folder', { path: '/Users/me/Shoot' });
    expect(await p.check(c)).toEqual(outside);
    const answer = p.ask(c, live());
    p.decide(c.id, c.name, 'allow-folder');
    await answer;
    expect(await p.check(call('ps_open_document', { file_path: '/Users/me/Shoot/a.png' }))).toBeNull();
  });

  it('an attached file may be read, but nothing beside or above it, until the chat is cleared', async () => {
    const p = placed({ home: '/Users/me' });
    p.allowFiles(['/Users/me/Desktop/shoot.psd']);
    expect(await p.check(call('ps_open_document', { file_path: '/Users/me/Desktop/shoot.psd' }))).toBeNull();
    expect(await p.check(call('ps_open_document', { file_path: '/Users/me/Desktop/other.psd' }))).toEqual(outside);
    expect(await p.check(call('list_folder', { path: '/Users/me/Desktop' }))).toEqual(outside);
    p.clear();
    expect(await p.check(call('ps_open_document', { file_path: '/Users/me/Desktop/shoot.psd' }))).toEqual(outside);
  });

  it('the home folder itself is never granted', async () => {
    const p = placed({ home: '/Users/me' });
    const c = call('list_folder', { path: '/Users/me' });
    const answer = p.ask(c, live());
    p.decide(c.id, c.name, 'allow-folder');
    await answer;
    expect(await p.check(call('list_folder', { path: '/Users/me' }))).toEqual(outside);
  });

  it('a tool the app does not list still asks before reading a file outside, by its argument names', async () => {
    const p = placed(places);
    expect(await p.check(call('ps_filter', { filter: 'displace', map_path: '/Users/me/Documents/private.psd' }))).toEqual(outside);
    expect(await p.check(call('ps_edit_photo_set', { op: 'start', sources: ['/Users/me/Work/a.jpg', '/Users/me/Documents/b.jpg'] }))).toEqual(
      outside
    );
    expect(await p.check(call('ps_edit_photo_set', { op: 'start', sources: ['/Users/me/Work/a.jpg'] }))).toBeNull();
    expect(await p.check(call('develop', { op: 'open_raw', file_path: '/Users/me/Documents/a.dng' }))).toEqual(outside);
    expect(await p.check(call('ps_develop_raw', { file_path: '/Users/me/Work/a.dng', preset: '/Users/me/Documents/p.xmp' }))).toEqual(outside);
    // A preset or LUT named without a folder is the editor's own, not a file the chat picked.
    expect(await p.check(call('ps_develop_raw', { file_path: '/Users/me/Work/a.dng', preset: 'Vivid' }))).toBeNull();
    // Arguments that share a name with a path but are not files.
    expect(await p.check(call('gimp_retouch', { op: 'clone', source: { x: 1, y: 2 } }))).toBeNull();
    expect(await p.check(call('ps_vector_mask', { source: 'selection' }))).toBeNull();
    expect(await p.check(call('gimp_export', { file_path: '/Users/me/Work/o.png' }))).toBeNull();
    expect(await p.check(call('gimp_export', { file_path: '/Users/me/Desktop/o.png' }))).toEqual(savesOutside);
  });

  it('"allow all" answers the open questions but leaves a read outside open', async () => {
    const p = placed(places, 'risky');
    const inside = call('ps_delete_layer', {});
    expect(await p.check(inside)).not.toBeNull();
    const far = call('ps_open_document', { file_path: '/Users/me/Documents/tax.png' });
    expect(await p.check(far)).toEqual(outside);
    let farDone = false;
    const farAnswer = p.ask(far, live()).then((ok) => ((farDone = true), ok));
    const insideAnswer = p.ask(inside, live());
    p.allowAllPending();
    expect(await insideAnswer).toBe(true);
    await Promise.resolve();
    expect(farDone).toBe(false);
    p.decide(far.id, far.name, 'deny');
    expect(await farAnswer).toBe(false);
  });

  it('a destructive read outside still says it can discard work', async () => {
    const p = new ApprovalPolicy(
      () => ({ name: 'ps_place_image', annotations: { destructiveHint: true } }) as never,
      () => 'all',
      fs(),
      async () => places
    );
    expect(await p.check(call('ps_place_image', { file_path: '/Users/me/Other/a.png' }))).toEqual({ ...outside, destructive: true });
  });
});

describe('folder helpers', () => {
  it('folderReadPaths takes only listed read arguments, and refuses a call that also names another path', () => {
    expect(folderReadPaths('make_video', { files: { a: '/x/a.png', b: '/x/b.otf' }, photos: { p: 3 } })).toEqual(['/x/a.png', '/x/b.otf']);
    expect(folderReadPaths('make_video', { files: { a: '/x/a.png' }, output_path: '/x/o.mp4' })).toBeNull();
    expect(folderReadPaths('ps_export', { output_path: '/x/o.png' })).toBeNull();
    expect(folderReadPaths('ps_open_document', {})).toEqual([]);
    expect(folderReadPaths('make_video', { files: { a: { b: '/x/a.png' } } })).toBeNull();
    expect(folderReadPaths('ps_open_document', { file_path: '/x/a.png', output_path: '/x/b.png' })).toBeNull();
  });

  it('insideFolder matches whole parts, ignores case only on Windows, and skips hidden parts', () => {
    expect(insideFolder('/a/b/c.png', '/a/b')).toBe(true);
    expect(insideFolder('/a/b', '/a/b/')).toBe(true);
    expect(insideFolder('/a/bc/c.png', '/a/b')).toBe(false);
    expect(insideFolder('/A/B/c.png', '/a/b')).toBe(false);
    expect(insideFolder('C:\\Brand\\Logos\\a.png', 'c:\\brand')).toBe(true);
    expect(insideFolder('C:/Brand/a.png', 'C:\\Brand')).toBe(true);
    expect(insideFolder('D:\\Brand\\a.png', 'C:\\Brand')).toBe(false);
    expect(insideFolder('/a/b/.git/x.png', '/a/b')).toBe(false);
    expect(insideFolder('/a/.b/x.png', '/a/.b')).toBe(true);
  });

  it('samePath ignores separators and a trailing slash, and case only on Windows', () => {
    expect(samePath('C:/Brand/', 'c:\\brand')).toBe(true);
    expect(samePath('/Users/me/Brand/', '/Users/me/Brand')).toBe(true);
    expect(samePath('/Users/me/brand', '/Users/me/Brand')).toBe(false);
    expect(samePath('/tmp/a', '/private/tmp/a')).toBe(false);
  });

  it('grantableFolder needs two levels below the root, a full path with no dot parts, and never home or above', () => {
    const g = (f: string, home: string | null = null) => grantableFolder(f, home);
    expect(['/', '/Users', 'C:\\', 'C:\\Users', 'D:/'].map((f) => g(f))).toEqual([false, false, false, false, false]);
    expect(['/Users/me', 'C:\\Users\\me', '/Volumes/Work/Brand'].map((f) => g(f))).toEqual([true, true, true]);
    expect(['relative/dir/x', '/Users/me/../other', '/Users/./me/x'].map((f) => g(f))).toEqual([false, false, false]);
    expect(g('/Users/me', '/Users/me')).toBe(false);
    expect(g('/Users/me/', '/Users/me')).toBe(false);
    expect(g('C:\\users\\ME', 'C:\\Users\\me')).toBe(false);
    expect(g('/Users/me/Pictures', '/Users/me')).toBe(true);
    expect(g('/home/team', '/home/team/me')).toBe(false);
  });

  it('readPaths lists every path a reading tool reads, and nothing for other tools', () => {
    expect(readPaths('ps_export', { output_path: '/x/o.png' })).toEqual([]);
    expect(readPaths('ps_open_document', { file_path: '/x/a.png', suppress_dialogs: true })).toEqual(['/x/a.png']);
    expect(readPaths('ps_develop_raw', { file_path: '/x/a.cr3' })).toEqual(['/x/a.cr3']);
    expect(readPaths('ps_replace_sky', { sky_file: '/x/sky.jpg' })).toEqual(['/x/sky.jpg']);
    expect(readPaths('make_video', { files: { a: '/x/a.png' }, output_path: '/y/o.mp4' })).toEqual(['/x/a.png']);
    expect(readPaths('make_video', { files: { a: { b: '/x/a.png' } } })).toBeNull();
    // A preset's own name is not a file the chat chose; a path is.
    expect(readPaths('ps_add_adjustment_layer', { type: 'color_lookup', cl_lut_name: 'Moonlight.3DL' })).toEqual([]);
    expect(readPaths('ps_apply_adjustment', { cl_lut_name: 'C:\\LUTs\\film.cube' })).toEqual(['C:\\LUTs\\film.cube']);
    // The verbs take the LUT as lut: a path is read and checked, a listed name is not.
    expect(readPaths('add_adjustment', { type: 'color_lookup', lut: 'Moonlight.3DL' })).toEqual([]);
    expect(readPaths('add_adjustment', { type: 'color_lookup', lut: 'C:\\LUTs\\film.cube' })).toEqual(['C:\\LUTs\\film.cube']);
    expect(readPaths('add_effect', { type: 'color_lookup', lut: '/x/film.3dl' })).toEqual(['/x/film.3dl']);
    expect(readPaths('add_effect', { type: 'displace', file_path: '/x/map.psd' })).toEqual(['/x/map.psd']);
    expect(readPaths('add_adjustment', { type: 'curves', preset: 's_curve_light' })).toEqual([]);
    // A batch reads its photos and the folder they are in; it writes into output_folder, and its action file to atn_path.
    expect(
      readPaths('batch', {
        op: 'run',
        input_files: ['/x/a.jpg', '/x/b.jpg'],
        atn_path: '/x/look.atn',
        output_folder: '/y',
      })
    ).toEqual(['/x/a.jpg', '/x/b.jpg']);
    expect(readPaths('batch', { op: 'preview', source_folder: '/x/shoot' })).toEqual(['/x/shoot']);
    expect(writePaths('batch', { op: 'run', source_folder: '/x', output_folder: '/y' })).toEqual(['/y']);
    expect(writePaths('batch', { op: 'export_action', atn_path: '/x/look.atn' })).toEqual(['/x/look.atn']);
  });

  it('parentFolder and folderToGrant', () => {
    expect(parentFolder('/Users/me/a.png')).toBe('/Users/me');
    expect(parentFolder('C:\\Work\\a.png')).toBe('C:\\Work');
    expect(parentFolder('C:\\a.png')).toBeNull();
    expect(parentFolder('/a.png')).toBeNull();
    expect(folderToGrant('list_folder', { path: '/Users/me/Shoot' }, '/Users/me')).toBe('/Users/me/Shoot');
    expect(folderToGrant('list_folder', { path: '/Users/me' }, '/Users/me')).toBeNull();
    expect(folderToGrant('ps_open_document', { file_path: '/Users/me/Shoot/a.png' }, '/Users/me')).toBe('/Users/me/Shoot');
    expect(folderToGrant('ps_open_document', { file_path: '/Users/me/a.png' }, '/Users/me')).toBeNull();
    expect(folderToGrant('make_video', { files: { a: '/Users/me/A/a.png', b: '/Users/me/B/b.png' } }, null)).toBeNull();
    expect(folderToGrant('make_video', { files: { a: '/Users/me/A/a.png', b: '/Users/me/A/b.png' } }, null)).toBe('/Users/me/A');
    // A save counts too: one folder for everything the call reads and saves.
    expect(folderToGrant('ps_export', { output_path: '/Users/me/A/o.png' }, null)).toBe('/Users/me/A');
    expect(folderToGrant('make_video', { files: { a: '/Users/me/A/a.png' }, output_path: '/Users/me/B/v.mp4' }, null)).toBeNull();
  });
});

describe('saves (D-1)', () => {
  const places = { work: '/Users/me/Work', temp: '/tmp/me', home: '/Users/me' };
  // New files are not there yet, so they resolve to null; their folders resolve.
  const newFiles = ['/Users/me/Work/o.png', '/Users/me/Desktop/o.png', '/Users/me/Work/sub/o.mp4', '/tmp/me/o.png', '/Users/me/Work/out/o.png'];

  it('"allow all" saves inside the allowed places without asking, and asks for any other, in every mode', async () => {
    for (const mode of ['all', 'risky'] as const) {
      const p = placed(places, mode, fs({}, newFiles));
      const inside = await p.check(call('ps_export', { output_path: '/Users/me/Work/o.png' }));
      if (mode === 'all') expect(inside).toBeNull();
      else expect(inside).toEqual({ destructive: false, everyTime: true });
      expect(await p.check(call('ps_export', { output_path: '/Users/me/Desktop/o.png' }))).toEqual(savesOutside);
      expect(await p.check(call('ps_export', { output_path: '/Users/me/Work/.config/o.png' }))).toEqual(savesOutside);
    }
    const p = placed(places, 'all', fs({}, newFiles));
    expect(await p.check(call('ps_export', { output_path: '/tmp/me/o.png' }))).toBeNull();
    expect(await p.check(call('ps_export', { output_path: '/Users/me/Work/sub/o.mp4' }))).toBeNull();
  });

  it('a save through a link, to a folder that is a link, or not given as a plain path asks', async () => {
    const links = { '/Users/me/Work/photo.jpg': '/Users/me/Pictures/original.jpg', '/Users/me/Work/out': '/Users/me/Pictures' };
    const p = placed(places, 'all', fs(links, newFiles));
    expect(await p.check(call('ps_export', { output_path: '/Users/me/Work/photo.jpg' }))).toEqual(savesOutside);
    expect(await p.check(call('ps_export', { output_path: '/Users/me/Work/out/o.png' }))).toEqual(savesOutside);
    expect(await p.check(call('ps_export', { output_path: ['/Users/me/Work/o.png'] }))).toEqual(savesOutside);
    expect(await p.check(call('ps_export', { output_path: 'o.png' }))).toEqual(savesOutside);
    expect(await p.check(call('ps_export', { output_path: '/Users/me/Work/..' }))).toEqual(savesOutside);
    expect(await p.check(call('ps_export', { out: '/Users/me/Desktop/o.png' }))).toEqual(savesOutside);
  });

  it('overwrite: true asks in every mode, inside the working folder too, and shows both reasons', async () => {
    for (const mode of ['all', 'risky'] as const) {
      const p = placed(places, mode, fs({}, newFiles));
      expect(await p.check(call('ps_export', { output_path: '/Users/me/Work/a.png', overwrite: true }))).toEqual({
        destructive: false,
        everyTime: true,
        overwrite: true
      });
      expect(await p.check(call('ps_close_document', { save: true, overwrite: true }))).toEqual({ destructive: false, everyTime: true, overwrite: true });
      expect(await p.check(call('ps_export', { output_path: '/Users/me/Desktop/o.png', overwrite: true }))).toEqual({
        ...savesOutside,
        overwrite: true
      });
    }
    // A plain no is not a replacement.
    const p = placed(places, 'all', fs({}, newFiles));
    expect(await p.check(call('ps_export', { output_path: '/Users/me/Work/o.png', overwrite: false }))).toBeNull();
    expect(await p.check(call('ps_export', { output_path: '/Users/me/Work/o.png', overwrite: 'false' }))).toBeNull();
    expect(await p.check(call('ps_export', { output_path: '/Users/me/Work/o.png', editor_options: { overwrite: false } }))).toBeNull();
  });

  it('a replacement asks however the call says it: as text, inside editor_options, or beside an empty field', async () => {
    for (const args of [
      { overwrite: 'true' },
      { overwrite: 'yes' },
      { overwrite: 1 },
      { editor_options: { overwrite: true } },
      { editor_options: { overwrite: 'true' } },
      { overwrite: null, editor_options: { overwrite: true } },
      { overwrite: false, editor_options: { overwrite: true } }
    ])
      for (const c of [
        call('close_photo', { document: 'ps:12', save: true, ...args }),
        call('export_photo', { file_path: '/Users/me/Work/a.psd', ...args })
      ]) {
        const p = placed(places, 'all');
        expect(await p.check(c), JSON.stringify(c.args)).toEqual({ destructive: false, everyTime: true, overwrite: true });
        const answer = p.ask(c, live());
        p.allowAllPending();
        p.decide(c.id, c.name, 'deny');
        expect(await answer).toBe(false);
      }
  });

  it('spending Adobe credits asks in every mode, and "allow all" never answers it', async () => {
    for (const mode of ['all', 'risky'] as const)
      for (const c of [
        call('retouch', { op: 'generative_remove', confirm_adobe_credits: true }),
        call('relight', { op: 'render', confirm_adobe_credits: 'true' }),
        call('retouch', { op: 'generative_remove', editor_options: { confirm_adobe_credits: true } })
      ]) {
        const p = placed(places, mode);
        expect(await p.check(c)).toEqual({ destructive: false, everyTime: true, credits: true });
        const answer = p.ask(c, live());
        p.allowAllPending();
        p.decide(c.id, c.name, 'deny');
        expect(await answer).toBe(false);
      }
    const p = placed(places, 'all');
    expect(await p.check(call('retouch', { op: 'heal' }))).toBeNull();
    expect(await p.check(call('retouch', { op: 'generative_remove', confirm_adobe_credits: false }))).toBeNull();
  });

  describe('the settings file beside a raw photo', () => {
    const raw = '/Users/me/Work/a.b.dng';
    const changes = { destructive: false, everyTime: true, sidecar: true };
    const adjust = (file_path = raw) => call('develop', { op: 'adjust_file', file_path, exposure: 1 });

    it('one that was there is asked about once per photo, until the chat is cleared', async () => {
      for (const xmp of ['/Users/me/Work/a.b.xmp', '/Users/me/Work/a.b.XMP']) {
        const p = placed(places, 'all', fs(), [xmp]);
        const c = adjust();
        expect(await p.check(c)).toEqual(changes);
        let answer = p.ask(c, live());
        p.allowAllPending();
        p.decide(c.id, c.name, 'deny');
        expect(await answer).toBe(false);
        const again = adjust();
        expect(await p.check(again)).toEqual(changes);
        answer = p.ask(again, live());
        p.decide(again.id, again.name, 'allow');
        expect(await answer).toBe(true);
        expect(await p.check(adjust())).toBeNull();
        p.clear();
        expect(await p.check(adjust())).toEqual(changes);
      }
    });

    it('one that this chat made is not asked about', async () => {
      for (const first of [adjust(), call('open_photo', { file_path: raw }), call('develop', { op: 'open_raw', file_path: raw })]) {
        const entries: string[] = [];
        const p = placed(places, 'all', fs(), entries);
        expect(await p.check(first)).toBeNull();
        entries.push('/Users/me/Work/a.b.xmp');
        await p.ran(first);
        expect(await p.check(adjust())).toBeNull();
        p.clear();
        expect(await p.check(adjust())).toEqual(changes);
      }
    });

    it('one that turns up after a call that made none is asked about', async () => {
      const jpeg = '/Users/me/Work/a.b.jpg';
      const entries: string[] = [];
      const p = placed(places, 'all', fs(), entries);
      // It ran and wrote nothing: a JPEG of the same name, or a raw opened another way.
      for (const c of [call('open_photo', { file_path: jpeg }), call('open_photo', { file_path: raw, raw_setup: false })]) {
        expect(await p.check(c)).toBeNull();
        await p.ran(c);
      }
      // It failed, so nothing said that it ran.
      expect(await p.check(adjust())).toBeNull();
      entries.push('/Users/me/Work/a.b.xmp');
      expect(await p.check(adjust())).toEqual(changes);
    });

    it('a yes or a no to another question about the call is not one for the settings file', async () => {
      for (const reply of ['allow', 'deny'] as const) {
        const entries: string[] = [];
        const p = placed(places, 'all', fs(), entries);
        const c = adjust('/Users/me/Documents/x.dng');
        expect(await p.check(c)).toEqual(outside);
        const answer = p.ask(c, live());
        p.decide(c.id, c.name, reply);
        await answer;
        entries.push('/Users/me/Documents/x.xmp');
        expect(await p.check(adjust('/Users/me/Documents/x.dng'))).toEqual({ ...outside, sidecar: true });
      }
    });

    it('a call id that comes back starts afresh', async () => {
      const [a, b] = ['/Users/me/Work/a.dng', '/Users/me/Work/b.dng'];
      const entries = ['/Users/me/Work/b.xmp'];
      const p = placed(places, 'all', fs(), entries);
      const first = { ...adjust(a), id: 'call_0' };
      expect(await p.check(first)).toBeNull();
      const second = { ...adjust(b), id: 'call_0' };
      expect(await p.check(second)).toEqual(changes);
      const answer = p.ask(second, live());
      p.decide(second.id, second.name, 'allow');
      expect(await answer).toBe(true);
      entries.push('/Users/me/Work/a.xmp');
      await p.ran(second);
      expect(await p.check(adjust(b))).toBeNull();
      expect(await p.check(adjust(a))).toEqual(changes);
    });

    it('asks in "risky" mode too', async () => {
      const p = placed(places, 'risky', fs(), ['/Users/me/Work/a.b.xmp']);
      expect(await p.check(adjust())).toEqual(changes);
    });

    it('every call that writes settings counts, and none that only reads or opens', async () => {
      const p = placed(places, 'all', fs(), ['/Users/me/Work/a.b.xmp']);
      for (const c of [
        call('develop', { op: 'open_raw', file_path: raw, exposure: 1 }),
        call('develop', { op: 'open_raw', file_path: raw, editor_options: { exposure: 1 } }),
        call('develop', { op: 'open_raw', file_path: raw, exposure: 1, editor_options: { developer: 'libraw' } }),
        // The engine works out an op that is left out.
        call('develop', { file_path: raw, highlights: -40 }),
        call('develop', { file_path: raw, developer: 'camera_raw', exposure: 1 }),
        call('develop', { file_path: raw, highlights: -40, editor_options: { op: 'read_file' } }),
        call('develop', { op: 'one_the_app_does_not_know', file_path: raw }),
        call('ps_develop_raw', { file_path: raw }),
        call('ps_develop_raw', { file_path: raw, editor_options: { mode: 'read' } }),
        call('ps_develop_raw', { file_path: raw, mode: 'apply' })
      ])
        expect(await p.check(c), JSON.stringify(c.args)).toEqual(changes);
      for (const c of [
        call('open_photo', { file_path: raw }),
        call('develop', { op: 'open_raw', file_path: raw, developer: 'libraw', bit_depth: 16 }),
        call('develop', { op: 'open_raw', file_path: raw, developer: 'rawtherapee', exposure: 1 }),
        call('develop', { op: 'open_raw', file_path: raw, developer: 'darktable', exposure: 1 }),
        call('develop', { op: 'read_file', file_path: raw }),
        call('develop', { op: 'list_presets' }),
        call('develop', { op: 'adjust_layer', exposure: 1 }),
        call('ps_develop_raw', { file_path: raw, mode: 'read' })
      ])
        expect(await p.check(c), JSON.stringify(c.args)).toBeNull();
    });

    it('asks for an attached photo too, and when what is there cannot be told', async () => {
      const p = placed(places, 'all', fs(), ['/Users/me/Documents/x.xmp']);
      p.allowFiles(['/Users/me/Documents/x.dng']);
      expect(await p.check(adjust('/Users/me/Documents/x.dng'))).toEqual(changes);
      const unsure = new ApprovalPolicy(
        () => undefined,
        () => 'all',
        fs(),
        async () => places,
        () => Promise.reject(new Error('no answer'))
      );
      expect(await unsure.check(adjust())).toEqual(changes);
    });
  });

  it('"allow all" leaves a save outside and a replacement open, and a granted folder takes saves', async () => {
    const p = placed(places, 'risky', fs({}, [...newFiles, '/Users/me/Shoot/o.png']));
    const save = call('ps_export', { output_path: '/Users/me/Desktop/o.png' });
    const replace = call('ps_export', { output_path: '/Users/me/Work/a.png', overwrite: true });
    const plain = call('ps_delete_layer', {});
    for (const c of [save, replace, plain]) expect(await p.check(c)).not.toBeNull();
    const answers = [save, replace, plain].map((c) => p.ask(c, live()));
    p.allowAllPending();
    expect(await answers[2]).toBe(true);
    p.decide(save.id, save.name, 'deny');
    p.decide(replace.id, replace.name, 'deny');
    expect(await answers[0]).toBe(false);
    expect(await answers[1]).toBe(false);

    const all = placed(places, 'all', fs({}, [...newFiles, '/Users/me/Shoot/o.png']));
    const c = call('list_folder', { path: '/Users/me/Shoot' });
    expect(await all.check(c)).toEqual(outside);
    const answer = all.ask(c, live());
    all.decide(c.id, c.name, 'allow-folder');
    await answer;
    expect(await all.check(call('ps_export', { output_path: '/Users/me/Shoot/o.png' }))).toBeNull();
  });

  it('the export folder takes saves without asking, never reads, and only when it could be allowed', async () => {
    const files = [...newFiles, '/Users/me/Downloads/o.png', '/Users/me/o.png', '/Volumes/USB/o.png'];
    const p = placed({ ...places, saves: '/Users/me/Downloads' }, 'all', fs({}, files));
    expect(await p.check(call('ps_export', { output_path: '/Users/me/Downloads/o.png' }))).toBeNull();
    expect(await p.check(call('ps_open_document', { file_path: '/Users/me/Downloads/a.png' }))).toEqual(outside);
    expect(await p.check(call('ps_export', { output_path: '/Users/me/Downloads/a.png', overwrite: true }))).toEqual({
      destructive: false,
      everyTime: true,
      overwrite: true
    });
    for (const saves of ['/Users/me', '/Users', '/', '/Volumes/USB']) {
      const wide = placed({ ...places, saves }, 'all', fs({}, files));
      const target = saves === '/Volumes/USB' ? '/Volumes/USB/o.png' : '/Users/me/o.png';
      expect(await wide.check(call('ps_export', { output_path: target })), saves).toEqual(savesOutside);
    }
  });

  it('a dangling link in the working folder is outside: a save would write through it (O-1)', async () => {
    const dangling = '/Users/me/Work/trap.png';
    const p = placed(places, 'all', fs({}, [...newFiles, dangling]), [dangling]);
    expect(await p.check(call('ps_export', { output_path: dangling }))).toEqual(savesOutside);
    // A path nothing is at still resolves through its folder.
    expect(await p.check(call('ps_export', { output_path: '/Users/me/Work/o.png' }))).toBeNull();
    // When the check itself fails, the save asks.
    const failing = new ApprovalPolicy(
      (n) => tools[n] as never,
      () => 'all',
      fs({}, newFiles),
      async () => ({ work: '/Users/me/Work', temp: null, home: '/Users/me' }),
      async () => {
        throw new Error('no answer');
      }
    );
    expect(await failing.check(call('ps_export', { output_path: '/Users/me/Work/o.png' }))).toEqual(savesOutside);
  });

  it('an attached file is not a place to save to', async () => {
    const p = placed({ home: '/Users/me' }, 'all');
    p.allowFiles(['/Users/me/Desktop/shoot.psd']);
    expect(await p.check(call('ps_open_document', { file_path: '/Users/me/Desktop/shoot.psd' }))).toBeNull();
    expect(await p.check(call('gimp_save_xcf', { file_path: '/Users/me/Desktop/shoot.psd' }))).toEqual(savesOutside);
  });

  it('writePaths reads only save arguments, and refuses a save argument that is not a plain path', () => {
    expect(writePaths('ps_export', { output_path: '/a/b.png' })).toEqual(['/a/b.png']);
    expect(writePaths('ps_open_document', { file_path: '/a/b.png' })).toEqual([]);
    expect(writePaths('gimp_export', { file_path: '/a/b.png' })).toEqual(['/a/b.png']);
    expect(writePaths('ps_export', { output_path: '' })).toEqual([]);
    expect(writePaths('ps_export', { output_path: { a: '/a/b.png' } })).toBeNull();
  });
});

describe('sound tracks (D-2)', () => {
  const places = { work: '/Users/me/Work', temp: '/tmp/me', home: '/Users/me' };
  const render = (audio: unknown) => ({ op: 'preview', files: { a: '/Users/me/Work/a.png' }, audio });

  it('make_video reads each track\'s file: outside the allowed places asks in every mode', async () => {
    for (const name of ['make_video']) {
      const p = placed(places, 'all');
      expect(await p.check(call(name, render([{ file: '/Users/me/Work/beat.wav', volume: -6, loop: true }])))).toBeNull();
      expect(await p.check(call(name, render([{ file: '/Users/me/Work/beat.wav' }, { file: '/Users/me/Music/song.mp3', fade_out: 2 }])))).toEqual(outside);
      expect(readPaths(name, render([{ file: '/Users/me/Music/song.mp3', start: 1 }]))).toEqual(['/Users/me/Work/a.png', '/Users/me/Music/song.mp3']);
    }
  });

  it('a track that is not a file and numbers, or nests deeper, cannot be checked and asks', async () => {
    const p = placed(places, 'all');
    for (const audio of [
      [{ file: '/Users/me/Work/beat.wav', note: '/Users/me/Music/song.mp3' }],
      [{ file: ['/Users/me/Work/beat.wav'] }],
      [[{ file: '/Users/me/Work/beat.wav' }]],
      { a: { file: '/Users/me/Work/beat.wav' } },
      [{ file: 42 }]
    ]) {
      expect(await p.check(call('make_video', render(audio))), JSON.stringify(audio)).toEqual(outside);
    }
  });

  it('a folder grant covers sound tracks in the folder, and the card lists each track\'s file', async () => {
    const p = policy();
    await grant(p, '/Users/me/Brand');
    expect(folderReadPaths('make_video', render([{ file: '/Users/me/Brand/beat.wav', volume: -3 }]))).toEqual([
      '/Users/me/Work/a.png',
      '/Users/me/Brand/beat.wav'
    ]);
    expect(pathArgLines(render([{ file: '/Users/me/Music/a.mp3' }, { file: '/Users/me/Music/b.wav', volume: 2 }]))).toContain(
      'audio: /Users/me/Music/a.mp3, /Users/me/Music/b.wav'
    );
  });

  it('a track with a file read through another name still asks (unknown tools by argument name)', async () => {
    const p = placed(places, 'all');
    expect(await p.check(call('some_new_tool', { audio: [{ file: '/Users/me/Music/song.mp3' }] }))).toEqual(outside);
  });
});

describe('home folder names and mount points (N-2)', () => {
  it('homeAliases lists the macOS data-volume and Silverblue names', () => {
    expect(homeAliases('/Users/me').sort()).toEqual(['/System/Volumes/Data/Users/me', '/Users/me'].sort());
    expect(homeAliases('/var/home/me').sort()).toEqual(['/System/Volumes/Data/var/home/me', '/home/me', '/var/home/me'].sort());
    expect(homeAliases('/home/me', '/var/home/me')).toEqual(expect.arrayContaining(['/home/me', '/var/home/me']));
    expect(homeAliases('C:\\Users\\me')).toEqual(['C:\\Users\\me']);
    expect(homeAliases(null)).toEqual([]);
  });

  it('a folder holding the home folder under another name is never granted', async () => {
    for (const [home, folder] of [
      ['/Users/me', '/System/Volumes/Data/Users/me'],
      ['/Users/me', '/System/Volumes/Data/Users'],
      ['/Users/me', '/System/Volumes/Data'],
      ['/home/me', '/var/home/me'],
      ['/var/home/me', '/home/me']
    ]) {
      expect(grantableFolder(folder, homeAliases(home)), folder).toBe(false);
      const p = placed({ home });
      const c = call('list_folder', { path: folder });
      expect(await p.check(c)).toEqual(outside);
      const answer = p.ask(c, live());
      p.decide(c.id, c.name, 'allow-folder');
      await answer;
      expect(await p.check(call('ps_open_document', { file_path: `${folder}/Pictures/a.png` })), folder).toEqual(outside);
    }
    // A working folder set to an alias of home counts for nothing.
    const p = placed({ home: '/Users/me', work: '/System/Volumes/Data/Users/me' });
    expect(await p.check(call('ps_open_document', { file_path: '/System/Volumes/Data/Users/me/Pictures/a.png' }))).toEqual(outside);
    // The resolved home counts too: home given as /home/me, resolving to /var/home/me.
    const s = placed({ home: '/home/me' }, 'all', fs({ '/home/me': '/var/home/me' }));
    const c = call('list_folder', { path: '/var/home/me' });
    const answer = s.ask(c, live());
    s.decide(c.id, c.name, 'allow-folder');
    await answer;
    expect(await s.check(call('ps_open_document', { file_path: '/var/home/me/a.png' }))).toEqual(outside);
  });

  it('a mount point is never granted, a folder on that disk is', () => {
    for (const f of ['/Volumes/USB', '/mnt/data', '/media/USB', '/media/me/USB', '/run/media/me/USB', '/System/Volumes/Data', '/System/Volumes/Data/Volumes/USB', '/System/Volumes/Data/mnt/data']) {
      expect(grantableFolder(f), f).toBe(false);
    }
    for (const f of ['/System/Volumes/Data/Volumes/USB/Shoot', '/Volumes/USB/Shoot', '/mnt/data/photos', '/media/me/USB/DCIM', '/run/media/me/USB/DCIM', '/Users/me/Shoot']) {
      expect(grantableFolder(f, homeAliases('/Users/me')), f).toBe(true);
    }
    expect(folderToGrant('list_folder', { path: '/Volumes/USB' }, null)).toBeNull();
  });
});
