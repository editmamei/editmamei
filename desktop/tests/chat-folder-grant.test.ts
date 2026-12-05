import { describe, expect, it } from 'vitest';
import { ApprovalPolicy } from '../src/lib/chat/approvals';
import { folderReadPaths, grantableFolder, insideFolder, samePath } from '../src/lib/chat/tools';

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
let n = 0;
const call = (name: string, args: Record<string, unknown>) => ({ id: `${name}-${++n}`, name, args });
const live = () => new AbortController().signal;

async function grant(p: ApprovalPolicy, path: string) {
  const c = call('list_folder', { path });
  expect(await p.check(c)).toEqual({ destructive: false, everyTime: true });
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
    expect(await p.check(call('ps_make_video', { op: 'preview', files: { logo: '/Users/me/Other/x.png' } }))).toEqual({ destructive: false, everyTime: true });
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
    expect(await p.check(call('ps_open_document', { file_path: '/Users/me/Brandnew/a.png' }))).toEqual(asks);
    expect(await p.check(call('ps_open_document', { file_path: '/Users/me/Brand/.secret/a.png' }))).toEqual(asks);
    expect(await p.check(call('ps_open_document', { file_path: '/Users/me/Brand/shortcut/key.png' }))).toEqual(asks);
    expect(await p.check(call('ps_open_document', { file_path: '/Users/me/Brand/gone.png' }))).toEqual(asks);
    // One file outside the folder is enough to ask.
    expect(
      await p.check(call('ps_make_video', { op: 'preview', files: { a: '/Users/me/Brand/a.png', b: '/Users/me/Desktop/b.png' } }))
    ).toEqual(asks);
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
    expect(await linked.check(call('ps_open_document', { file_path: '/Users/me/photo.png' }))).toEqual({ destructive: false, everyTime: true });
    expect(await linked.check(call('list_folder', { path: '/tmp/assets' }))).not.toBeNull();
  });

  it('a read argument nested deeper than a map of paths, or an argument the tool entry does not name, asks', async () => {
    const p = policy();
    await grant(p, '/Users/me/Brand');
    const asks = { destructive: false, everyTime: true };
    const deep = { op: 'preview', files: { a: '/Users/me/Brand/a.png', b: { src: '/Users/me/Documents/tax.pdf' } } };
    expect(await p.check(call('ps_make_video', deep))).toEqual(asks);
    const extra = { op: 'preview', files: { a: '/Users/me/Brand/a.png' }, audio: '/Users/me/Other/x.mp3' };
    expect(await p.check(call('ps_make_video', extra))).toEqual(asks);
  });

  it('on Windows a grant matches by resolved path, without case', async () => {
    const p = policy(fs({ 'c:/work/brand/logo.png': 'C:\\Work\\Brand\\logo.png', 'C:/Work/Brand': 'C:\\Work\\Brand' }));
    await grant(p, 'C:/Work/Brand');
    expect(await p.check(call('ps_open_document', { file_path: 'c:/work/brand/logo.png' }))).toEqual({ destructive: false, everyTime: false });
    expect(await p.check(call('ps_open_document', { file_path: 'C:\\Other\\logo.png' }))).toEqual({ destructive: false, everyTime: true });
  });

  it('an answer is judged on the call that was asked about, not the name passed back', async () => {
    const p = policy();
    // A call carrying a grantable `path`, so only the stored name stands between it and a grant.
    const c = call('ps_open_document', { file_path: '/Users/me/Brand/a.png', path: '/Users/me/Brand' });
    const answer = p.ask(c, live());
    p.decide(c.id, 'list_folder', 'allow-folder');
    expect(await answer).toBe(true);
    expect(await p.check(call('list_folder', { path: '/Users/me/Brand' }))).not.toBeNull();
  });

  it('"allow all" mode asks nothing, as before', async () => {
    const p = new ApprovalPolicy((n) => tools[n] as never, () => 'all', fs());
    expect(await p.check(call('ps_open_document', { file_path: '/anywhere/a.png' }))).toBeNull();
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

  it('grantableFolder needs two levels below the root', () => {
    expect(['/', '/Users', 'C:\\', 'C:\\Users', 'D:/'].map(grantableFolder)).toEqual([false, false, false, false, false]);
    expect(['/Users/me', 'C:\\Users\\me', '/Volumes/Work/Brand'].map(grantableFolder)).toEqual([true, true, true]);
  });
});
