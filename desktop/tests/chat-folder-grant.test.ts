import { describe, expect, it } from 'vitest';
import { ApprovalPolicy, type Places } from '../src/lib/chat/approvals';
import {
  folderReadPaths,
  folderToGrant,
  grantableFolder,
  insideFolder,
  parentFolder,
  readPaths,
  samePath
} from '../src/lib/chat/tools';

const schema = (...names: string[]) => ({ type: 'object', properties: Object.fromEntries(names.map((n) => [n, { type: 'string' }])) });
const tools: Record<string, unknown> = {
  list_folder: { name: 'list_folder', annotations: { readOnlyHint: true }, inputSchema: schema('path') },
  ps_open_document: { name: 'ps_open_document', annotations: {}, inputSchema: schema('file_path') },
  ps_make_video: { name: 'ps_make_video', annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true } },
  ps_compose: { name: 'ps_compose', annotations: { openWorldHint: true } },
  ps_export: { name: 'ps_export', annotations: {}, inputSchema: schema('output_path') },
  ps_delete_layer: { name: 'ps_delete_layer', annotations: { destructiveHint: true } }
};

/** A fake file system: each path resolves to itself unless a link says otherwise; missing paths resolve to null. */
function fs(links: Record<string, string> = {}, missing: string[] = []) {
  return async (p: string) => (missing.includes(p) ? null : (links[p] ?? p));
}
const policy = (realPath = fs()) => new ApprovalPolicy((n) => tools[n] as never, () => 'risky', realPath);
const placed = (places: Partial<Places>, mode: 'all' | 'risky' = 'all', realPath = fs()) =>
  new ApprovalPolicy((n) => tools[n] as never, () => mode, realPath, async () => ({ work: null, temp: null, home: null, ...places }));
/** A read outside every allowed place: asked each time, whatever the mode. */
const outside = { destructive: false, everyTime: true, outside: true };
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
    expect(await p.check(call('ps_open_document', { file_path: '/Users/me/Brand/logo.png' }))).toEqual({ destructive: false, everyTime: false });
    expect(
      await p.check(call('ps_make_video', { op: 'preview', files: { logo: '/Users/me/Brand/logo.svg', font: '/Users/me/Brand/f.otf' } }))
    ).toEqual({ destructive: false, everyTime: false });
    expect(await p.check(call('ps_compose', { op: 'preview', slots: { a: '/Users/me/Brand/a.png' } }))).toEqual({ destructive: false, everyTime: false });
  });

  it('"allow for this chat" on a call the grant narrowed then covers the tool, while paths are still checked', async () => {
    const p = policy();
    await grant(p, '/Users/me/Brand');
    const c = call('ps_make_video', { op: 'preview', files: { logo: '/Users/me/Brand/logo.svg' } });
    expect(await p.check(c)).not.toBeNull();
    const answer = p.ask(c, live());
    p.decide(c.id, c.name, 'allow-chat');
    expect(await answer).toBe(true);
    expect(await p.check(call('ps_make_video', { op: 'preview', files: { logo: '/Users/me/Brand/x.png' } }))).toBeNull();
    // Still asked every time: a file outside the folder, and a render's output path.
    expect(await p.check(call('ps_make_video', { op: 'preview', files: { logo: '/Users/me/Other/x.png' } }))).toEqual(outside);
    expect(
      await p.check(call('ps_make_video', { op: 'render', files: { logo: '/Users/me/Brand/x.png' }, output_path: '/Users/me/Brand/out.mp4' }))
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
      await p.check(call('ps_make_video', { op: 'preview', files: { a: '/Users/me/Brand/a.png', b: '/Users/me/Desktop/b.png' } }))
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
    expect(await p.check(call('ps_make_video', deep))).toEqual(outside);
    const extra = { op: 'preview', files: { a: '/Users/me/Brand/a.png' }, audio: '/Users/me/Other/x.mp3' };
    expect(await p.check(call('ps_make_video', extra))).toEqual(asks);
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
    // Calls that read nothing still run without asking in this mode.
    expect(await p.check(call('ps_export', { output_path: '/Users/me/Desktop/o.png' }))).toBeNull();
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
    expect(await p.check(call('gimp_develop_raw', { file_path: '/Users/me/Documents/a.dng' }))).toEqual(outside);
    expect(await p.check(call('ps_develop_raw', { file_path: '/Users/me/Work/a.dng', preset: '/Users/me/Documents/p.xmp' }))).toEqual(outside);
    // A preset or LUT named without a folder is the editor's own, not a file the chat picked.
    expect(await p.check(call('ps_develop_raw', { file_path: '/Users/me/Work/a.dng', preset: 'Vivid' }))).toBeNull();
    // Arguments that share a name with a path but are not files.
    expect(await p.check(call('gimp_retouch', { op: 'clone', source: { x: 1, y: 2 } }))).toBeNull();
    expect(await p.check(call('ps_vector_mask', { source: 'selection' }))).toBeNull();
    expect(await p.check(call('gimp_export', { file_path: '/Users/me/Desktop/o.png' }))).toBeNull();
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
    expect(folderReadPaths('ps_make_video', { files: { a: '/x/a.png', b: '/x/b.otf' }, photos: { p: 3 } })).toEqual(['/x/a.png', '/x/b.otf']);
    expect(folderReadPaths('ps_make_video', { files: { a: '/x/a.png' }, output_path: '/x/o.mp4' })).toBeNull();
    expect(folderReadPaths('ps_export', { output_path: '/x/o.png' })).toBeNull();
    expect(folderReadPaths('ps_open_document', {})).toEqual([]);
    expect(folderReadPaths('ps_make_video', { files: { a: { b: '/x/a.png' } } })).toBeNull();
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
    expect(readPaths('ps_make_video', { files: { a: '/x/a.png' }, output_path: '/y/o.mp4' })).toEqual(['/x/a.png']);
    expect(readPaths('ps_make_video', { files: { a: { b: '/x/a.png' } } })).toBeNull();
    // A preset's own name is not a file the chat chose; a path is.
    expect(readPaths('ps_add_adjustment_layer', { type: 'color_lookup', cl_lut_name: 'Moonlight.3DL' })).toEqual([]);
    expect(readPaths('ps_apply_adjustment', { cl_lut_name: 'C:\\LUTs\\film.cube' })).toEqual(['C:\\LUTs\\film.cube']);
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
    expect(folderToGrant('ps_make_video', { files: { a: '/Users/me/A/a.png', b: '/Users/me/B/b.png' } }, null)).toBeNull();
    expect(folderToGrant('ps_make_video', { files: { a: '/Users/me/A/a.png', b: '/Users/me/A/b.png' } }, null)).toBe('/Users/me/A');
    expect(folderToGrant('ps_export', { output_path: '/Users/me/A/o.png' }, null)).toBeNull();
  });
});
