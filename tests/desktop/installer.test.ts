import { describe, it, expect, vi } from 'vitest';
import {
  checkSignedName,
  compareVersions,
  installDesktop,
  pickFeedEntry,
  signedFileName,
  resolveDesktopFeedUrl,
  desktopPlatformKey,
  DESKTOP_FEED_URL,
} from '@editmamei/desktop/installer.ts';
import { makeMinisignKey } from '../helpers/minisign-fixture.js';

const INSTALLER = Buffer.from('MZ fake installer');
const FEED = 'http://127.0.0.1:9/latest.json';
const NAME = 'Editmamei-Desktop_0.1.1_x64-setup.exe';
const URL_ = `http://127.0.0.1:9/0.1.1/${NAME}`;

/** A signature whose trusted comment names `name`, as Tauri's signer writes it. */
function signed(k: ReturnType<typeof makeMinisignKey>, data: Buffer, name = NAME): string {
  return k.signFile(data, 'ED', `timestamp:1\tfile:${name}`);
}

/** No Desktop installed: the tests never read this machine's registry. */
const noneInstalled = async () => null;

function fakeFetch(feed: unknown, body: Buffer): typeof fetch {
  return (async (url: string | URL | Request) => {
    const u = String(url);
    if (u === FEED) return new Response(JSON.stringify(feed));
    if (u === URL_) return new Response(new Uint8Array(body));
    return new Response('nope', { status: 404 });
  }) as typeof fetch;
}

function feedFor(signature: string) {
  return {
    version: '0.1.1',
    notes: 'n',
    pub_date: '2026-01-01T00:00:00Z',
    platforms: { 'windows-x86_64': { signature, url: URL_ } },
  };
}

describe('installDesktop', () => {
  it('verifies, runs the installer silently and opens setup', async () => {
    const k = makeMinisignKey();
    const runInstaller = vi.fn(async () => undefined);
    const launchApp = vi.fn();
    const lines: string[] = [];
    const res = await installDesktop({
      env: { EDITMAMEI_DESKTOP_FEED: FEED, LOCALAPPDATA: 'C:\\nowhere' },
      out: (s) => lines.push(s),
      fetchImpl: fakeFetch(feedFor(signed(k, INSTALLER)), INSTALLER),
      publicKey: k.publicKey,
      platformKey: 'windows-x86_64',
      runInstaller,
      launchApp,
      installedVersion: noneInstalled,
    });
    expect(res.version).toBe('0.1.1');
    expect(runInstaller).toHaveBeenCalledOnce();
    expect(launchApp.mock.calls[0][1]).toEqual(['--setup']);
    expect(lines.join('')).toContain('Signature verified');
  });

  it('refuses a tampered installer and never runs it', async () => {
    const k = makeMinisignKey();
    const runInstaller = vi.fn(async () => undefined);
    await expect(
      installDesktop({
        env: { EDITMAMEI_DESKTOP_FEED: FEED },
        out: () => undefined,
        fetchImpl: fakeFetch(feedFor(signed(k, INSTALLER)), Buffer.from('MZ tampered')),
        publicKey: k.publicKey,
        platformKey: 'windows-x86_64',
        runInstaller,
        launchApp: vi.fn(),
        installedVersion: noneInstalled,
      })
    ).rejects.toThrow(/signature does not match/);
    expect(runInstaller).not.toHaveBeenCalled();
  });

  it('refuses a signature from a different key', async () => {
    const real = makeMinisignKey();
    const attacker = makeMinisignKey();
    const runInstaller = vi.fn(async () => undefined);
    await expect(
      installDesktop({
        env: { EDITMAMEI_DESKTOP_FEED: FEED },
        out: () => undefined,
        fetchImpl: fakeFetch(feedFor(signed(attacker, INSTALLER)), INSTALLER),
        publicKey: real.publicKey,
        platformKey: 'windows-x86_64',
        runInstaller,
        launchApp: vi.fn(),
        installedVersion: noneInstalled,
      })
    ).rejects.toThrow(/signature/);
    expect(runInstaller).not.toHaveBeenCalled();
  });

  it('rejects a non-https feed and an unsupported platform', async () => {
    await expect(
      installDesktop({
        env: { EDITMAMEI_DESKTOP_FEED: 'http://example.com/x.json' },
        platformKey: 'windows-x86_64',
      })
    ).rejects.toThrow(/https/);
    await expect(installDesktop({ platformKey: null })).rejects.toThrow(/not available/);
  });

  const attempt = (signature: string, installed: string | null, feed = feedFor(signature)) => {
    const runInstaller = vi.fn(async () => undefined);
    return {
      runInstaller,
      p: installDesktop({
        env: { EDITMAMEI_DESKTOP_FEED: FEED },
        out: () => undefined,
        fetchImpl: fakeFetch(feed, INSTALLER),
        publicKey: k.publicKey,
        platformKey: 'windows-x86_64',
        runInstaller,
        launchApp: vi.fn(),
        installedVersion: async () => installed,
      }),
    };
  };
  const k = makeMinisignKey();

  it('refuses a validly signed older build passed off as the version the feed announces', async () => {
    const older = signed(k, INSTALLER, 'Editmamei-Desktop_0.1.0_x64-setup.exe');
    const { p, runInstaller } = attempt(older, null);
    await expect(p).rejects.toThrow(
      /signature is for Editmamei-Desktop_0\.1\.0_x64-setup\.exe, not v0\.1\.1/
    );
    expect(runInstaller).not.toHaveBeenCalled();
  });

  it('refuses a signature that names no file', async () => {
    const { p, runInstaller } = attempt(k.signFile(INSTALLER), null);
    await expect(p).rejects.toThrow(/an unnamed file/);
    expect(runInstaller).not.toHaveBeenCalled();
  });

  // An older build's valid signature, with a name for the announced version added where no signature covers it.
  const olderLines = () =>
    Buffer.from(signed(k, INSTALLER, 'Editmamei-Desktop_0.1.0_x64-setup.exe'), 'base64')
      .toString('utf8')
      .split('\n');
  const wrap = (lines: string[]) => Buffer.from(lines.join('\n')).toString('base64');
  const forgedComment = `trusted comment: timestamp:1\tfile:${NAME}`;

  it('refuses an unsigned name in place of the untrusted comment', async () => {
    const ls = olderLines();
    const { p, runInstaller } = attempt(wrap([forgedComment, ...ls.slice(1)]), null);
    await expect(p).rejects.toThrow(/signature does not match/);
    expect(runInstaller).not.toHaveBeenCalled();
  });

  it('refuses an unsigned name added as an extra trusted-comment line', async () => {
    const ls = olderLines();
    for (const lines of [
      [forgedComment, ...ls],
      [ls[0], ls[1], forgedComment, ...ls.slice(2)],
      [...ls.slice(0, 4), forgedComment, ''],
    ]) {
      const { p, runInstaller } = attempt(wrap(lines), null);
      await expect(p).rejects.toThrow(/signature does not match/);
      expect(runInstaller).not.toHaveBeenCalled();
    }
  });

  it('refuses a version older than the one installed, and allows the same or newer', async () => {
    const older = attempt(signed(k, INSTALLER), '0.2.0');
    await expect(older.p).rejects.toThrow(/v0\.1\.1, older than the installed v0\.2\.0/);
    expect(older.runInstaller).not.toHaveBeenCalled();
    const same = attempt(signed(k, INSTALLER), '0.1.1');
    await same.p;
    expect(same.runInstaller).toHaveBeenCalledOnce();
    const newer = attempt(signed(k, INSTALLER), '0.0.9');
    await newer.p;
    expect(newer.runInstaller).toHaveBeenCalledOnce();
  });
});

describe('signed file names', () => {
  const entry = (url: string, version = '0.11.16') => ({ version, url, signature: '' });
  const comment = (name: string) => `timestamp:1\tfile:${name}`;

  it('reads the file name from a trusted comment', () => {
    expect(signedFileName(comment(NAME))).toBe(NAME);
    expect(signedFileName('timestamp:1')).toBeNull();
    expect(signedFileName('timestamp:1\tfile:')).toBeNull();
    // Two names in one comment are refused rather than picking one.
    expect(signedFileName(`${comment(NAME)}\tfile:Other.exe`)).toBeNull();
  });

  it("matches the URL's own file and the feed's version as a whole part of the name", () => {
    const base = 'https://downloads.example/desktop/0.11.16/';
    const exe = 'Editmamei-Desktop_0.11.16_x64-setup.exe';
    const rpm = 'Editmamei-Desktop-0.11.16-1.x86_64.rpm';
    expect(() => checkSignedName(entry(base + exe), comment(exe))).not.toThrow();
    expect(() => checkSignedName(entry(base + rpm), comment(rpm))).not.toThrow();
    expect(() =>
      checkSignedName(entry(base + 'Other_0.11.16_x64-setup.exe'), comment(exe))
    ).toThrow();
    const short = 'Editmamei-Desktop_0.11.1_x64-setup.exe';
    expect(() => checkSignedName(entry(base + short), comment(short))).toThrow(/not v0\.11\.16/);
    expect(() => checkSignedName(entry(base + exe, '0.11.1'), comment(exe))).toThrow();
  });

  it('compares versions by number', () => {
    expect(compareVersions('0.11.9', '0.11.16')).toBe(-1);
    expect(compareVersions('1.0.0', '0.99.99')).toBe(1);
    expect(compareVersions('0.11.16', '0.11.16')).toBe(0);
  });
});

describe('download guards', () => {
  const run = (fetchImpl: typeof fetch) => {
    const k = makeMinisignKey();
    const runInstaller = vi.fn(async () => undefined);
    return {
      runInstaller,
      p: installDesktop({
        env: { EDITMAMEI_DESKTOP_FEED: FEED },
        out: () => undefined,
        fetchImpl,
        publicKey: k.publicKey,
        platformKey: 'windows-x86_64',
        runInstaller,
        launchApp: vi.fn(),
        installedVersion: noneInstalled,
      }),
    };
  };

  it('refuses a redirect that lands on a non-https address', async () => {
    const downgraded = (async () => {
      const res = new Response('{}');
      Object.defineProperty(res, 'url', { value: 'http://evil.example/latest.json' });
      return res;
    }) as unknown as typeof fetch;
    const { p, runInstaller } = run(downgraded);
    await expect(p).rejects.toThrow(/redirected/);
    expect(runInstaller).not.toHaveBeenCalled();
  });

  it('stops reading a body that outruns the cap even when it declares no length', async () => {
    const big = new Uint8Array(512 * 1024);
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(big);
        sent += big.byteLength;
      },
    });
    const fetchImpl = (async () => new Response(endless)) as unknown as typeof fetch;
    const { p } = run(fetchImpl);
    await expect(p).rejects.toThrow(/larger than allowed/);
    // The feed cap is 1 MiB: the reader stopped soon after it, not at the end of the stream.
    expect(sent).toBeLessThan(8 * 1024 * 1024);
  });
});

describe('feed helpers', () => {
  it('defaults to the published feed and honors the override', () => {
    expect(resolveDesktopFeedUrl({})).toBe(DESKTOP_FEED_URL);
    expect(DESKTOP_FEED_URL).toBe('https://downloads.editmamei.com/desktop/latest.json');
    expect(resolveDesktopFeedUrl({ EDITMAMEI_DESKTOP_FEED: ' http://127.0.0.1:1/x ' })).toBe(
      'http://127.0.0.1:1/x'
    );
  });

  it('picks the platform entry and rejects malformed feeds', () => {
    expect(pickFeedEntry(feedFor('s'), 'windows-x86_64').url).toBe(URL_);
    expect(() => pickFeedEntry(feedFor('s'), 'darwin-aarch64')).toThrow(/no build/);
    expect(() => pickFeedEntry({ version: 'x', platforms: {} }, 'windows-x86_64')).toThrow(
      /version/
    );
    expect(() =>
      pickFeedEntry(
        {
          version: '1.0.0',
          platforms: { 'windows-x86_64': { signature: 's', url: 'http://evil.test/a' } },
        },
        'windows-x86_64'
      )
    ).toThrow(/https/);
    expect(desktopPlatformKey('win32', 'x64')).toBe('windows-x86_64');
    expect(desktopPlatformKey('linux', 'x64', '')).toBeNull();
  });
});
