import { describe, it, expect, vi } from 'vitest';
import {
  installDesktop,
  pickFeedEntry,
  resolveDesktopFeedUrl,
  desktopPlatformKey,
  DESKTOP_FEED_URL,
} from '@editmamei/desktop/installer.ts';
import { makeMinisignKey } from '../helpers/minisign-fixture.js';

const INSTALLER = Buffer.from('MZ fake installer');
const FEED = 'http://127.0.0.1:9/latest.json';
const URL_ = 'http://127.0.0.1:9/setup.exe';

function fakeFetch(feed: unknown, body: Buffer): typeof fetch {
  return (async (url: string | URL | Request) => {
    const u = String(url);
    if (u === FEED) return new Response(JSON.stringify(feed));
    if (u === URL_) return new Response(body);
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
      fetchImpl: fakeFetch(feedFor(k.signFile(INSTALLER)), INSTALLER),
      publicKey: k.publicKey,
      platformKey: 'windows-x86_64',
      runInstaller,
      launchApp,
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
        fetchImpl: fakeFetch(feedFor(k.signFile(INSTALLER)), Buffer.from('MZ tampered')),
        publicKey: k.publicKey,
        platformKey: 'windows-x86_64',
        runInstaller,
        launchApp: vi.fn(),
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
        fetchImpl: fakeFetch(feedFor(attacker.signFile(INSTALLER)), INSTALLER),
        publicKey: real.publicKey,
        platformKey: 'windows-x86_64',
        runInstaller,
        launchApp: vi.fn(),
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
});

describe('feed helpers', () => {
  it('defaults to the placeholder feed and honors the override', () => {
    expect(resolveDesktopFeedUrl({})).toBe(DESKTOP_FEED_URL);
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
    expect(desktopPlatformKey('linux', 'x64')).toBeNull();
  });
});
