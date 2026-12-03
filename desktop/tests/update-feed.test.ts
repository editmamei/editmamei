import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs build script, no types
import { buildFeed, pickUpdateFiles, platformOf } from '../scripts/update-feed-lib.mjs';

describe('update feed', () => {
  it('maps each update file to its Tauri platform and ignores the rest', () => {
    expect(platformOf('Editmamei Desktop_0.11.8_x64-setup.exe')).toBe('windows-x86_64');
    expect(platformOf('Editmamei-Desktop_0.11.8_aarch64.app.tar.gz')).toBe('darwin-aarch64');
    expect(platformOf('Editmamei-Desktop_0.11.8_x64.app.tar.gz')).toBe('darwin-x86_64');
    for (const other of [
      'Editmamei Desktop_0.11.8_aarch64.dmg',
      'latest.json',
      'x.exe.sig',
      'a.app.tar.gz.sig',
    ]) {
      expect(platformOf(other)).toBeNull();
    }
  });

  it('accepts the CI names, spaces included, and refuses names with other characters', () => {
    expect(
      pickUpdateFiles([
        'Editmamei Desktop_0.11.8_x64-setup.exe',
        'Editmamei-Desktop_0.11.8_aarch64.app.tar.gz',
        'Editmamei Desktop_0.11.8_x64-setup.exe.sig',
      ])
    ).toEqual({
      'windows-x86_64': 'Editmamei Desktop_0.11.8_x64-setup.exe',
      'darwin-aarch64': 'Editmamei-Desktop_0.11.8_aarch64.app.tar.gz',
    });
    for (const bad of [
      'x & calc & _0.11.8_x64-setup.exe',
      'a"b_0.11.8_x64.app.tar.gz',
      'a%PATH%_0.11.8_x64-setup.exe',
    ]) {
      expect(() => pickUpdateFiles([bad])).toThrow(/unexpected characters/);
    }
  });

  it('refuses two files for one platform', () => {
    expect(() =>
      pickUpdateFiles([
        'Editmamei Desktop_0.11.7_x64-setup.exe',
        'Editmamei Desktop_0.11.8_x64-setup.exe',
      ])
    ).toThrow(/two update files for windows-x86_64/);
  });

  it('writes https URLs under the version folder, with names encoded', () => {
    const feed = buildFeed({
      version: '0.11.8',
      notes: 'n',
      pubDate: '2026-12-03T00:00:00.000Z',
      baseUrl: 'https://downloads.editmamei.com/desktop',
      files: {
        'windows-x86_64': { name: 'Editmamei Desktop_0.11.8_x64-setup.exe', signature: ' sigW\n' },
        'darwin-aarch64': {
          name: 'Editmamei-Desktop_0.11.8_aarch64.app.tar.gz',
          signature: 'sigA',
        },
      },
    });
    expect(feed).toEqual({
      version: '0.11.8',
      notes: 'n',
      pub_date: '2026-12-03T00:00:00.000Z',
      platforms: {
        'windows-x86_64': {
          signature: 'sigW',
          url: 'https://downloads.editmamei.com/desktop/0.11.8/Editmamei%20Desktop_0.11.8_x64-setup.exe',
        },
        'darwin-aarch64': {
          signature: 'sigA',
          url: 'https://downloads.editmamei.com/desktop/0.11.8/Editmamei-Desktop_0.11.8_aarch64.app.tar.gz',
        },
      },
    });
  });

  it('refuses a bad version, plain http and a missing signature', () => {
    const base = { notes: '', pubDate: 'x', files: {} };
    expect(() => buildFeed({ ...base, version: '0.11', baseUrl: 'https://a/' })).toThrow(
      /bad version/
    );
    expect(() => buildFeed({ ...base, version: '1.0.0', baseUrl: 'http://a/' })).toThrow(/https/);
    expect(() =>
      buildFeed({
        ...base,
        version: '1.0.0',
        baseUrl: 'https://a/',
        files: { 'darwin-x86_64': { name: 'n', signature: ' ' } },
      })
    ).toThrow(/no signature/);
  });
});
