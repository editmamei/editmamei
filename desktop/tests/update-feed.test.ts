import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkSignedName } from '../../src/desktop/installer';
// @ts-expect-error plain .mjs build script, no types
import { buildFeed, pickUpdateFiles, platformOf, signedVersion, withDefaultKeys } from '../scripts/update-feed-lib.mjs';

describe('the version an update file is signed for', () => {
  const comment = (sig: string) =>
    Buffer.from(sig, 'base64').toString('utf8').split('\n')[2].replace('trusted comment: ', '').trim();

  it('is in the signature that the pinned signing tool writes, and the engine still reads the file name', () => {
    const cli = createRequire(import.meta.url).resolve('@tauri-apps/cli/tauri.js');
    const dir = mkdtempSync(join(tmpdir(), 'update-feed-'));
    try {
      const run = (...args: string[]) => {
        const r = spawnSync(process.execPath, [cli, 'signer', ...args], {
          encoding: 'utf8',
          env: { ...process.env, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: 'test' }
        });
        expect(r.status, r.stderr).toBe(0);
      };
      const key = join(dir, 'test.key');
      const name = 'Editmamei-Desktop_1.2.3_x64-setup.exe';
      const file = join(dir, name);
      writeFileSync(file, 'not an installer');
      run('generate', '-w', key, '-p', 'test', '--ci');
      const sign = (...more: string[]) => {
        run('sign', '-f', key, ...more, file);
        return readFileSync(`${file}.sig`, 'utf8');
      };
      const signed = sign('--app-version', '1.2.3');
      expect(signedVersion(signed)).toBe('1.2.3');
      const entry = { version: '1.2.3', url: `https://example.com/1.2.3/${name}`, signature: signed };
      expect(() => checkSignedName(entry, comment(signed))).not.toThrow();
      expect(signedVersion(sign())).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it('is one the app requires, and the feed script signs for', () => {
    const read = (f: string) => readFileSync(resolve(__dirname, '..', f), 'utf8');
    expect(JSON.parse(read('src-tauri/tauri.conf.json')).plugins.updater.requireSignedVersion).toBe(true);
    expect(read('scripts/update-feed.mjs')).toContain("'--app-version', version");
  });
});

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

  it('maps the Linux packages to the updater keys, deb as the default', () => {
    expect(platformOf('Editmamei Desktop_0.11.8_amd64.deb')).toBe('linux-x86_64-deb');
    expect(platformOf('Editmamei Desktop_0.11.8_arm64.deb')).toBe('linux-aarch64-deb');
    expect(platformOf('Editmamei Desktop-0.11.8-1.x86_64.rpm')).toBe('linux-x86_64-rpm');
    expect(platformOf('Editmamei Desktop-0.11.8-1.aarch64.rpm')).toBe('linux-aarch64-rpm');
    expect(platformOf('Editmamei Desktop_0.11.8_amd64.deb.sig')).toBeNull();
    const picked = pickUpdateFiles([
      'Editmamei Desktop_0.11.8_amd64.deb',
      'Editmamei Desktop-0.11.8-1.x86_64.rpm',
      'Editmamei Desktop_0.11.8_arm64.deb',
    ]);
    const keys = withDefaultKeys({
      'linux-x86_64-deb': { name: 'a.deb', signature: 's' },
      'linux-x86_64-rpm': { name: 'a.rpm', signature: 's' },
      'linux-aarch64-deb': { name: 'b.deb', signature: 's' },
    });
    expect(Object.keys(picked).sort()).toEqual(['linux-aarch64-deb', 'linux-x86_64-deb', 'linux-x86_64-rpm']);
    expect(Object.keys(keys).sort()).toEqual([
      'linux-aarch64',
      'linux-aarch64-deb',
      'linux-x86_64',
      'linux-x86_64-deb',
      'linux-x86_64-rpm',
    ]);
    expect(keys['linux-x86_64'].name).toBe('a.deb');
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
