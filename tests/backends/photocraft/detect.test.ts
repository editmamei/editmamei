/**
 * Finding photocraft-cli where PhotoCraft's own packages put it, on each platform, with the
 * filesystem simulated (nothing is touched or started).
 */
import { describe, expect, it } from 'vitest';
import { findPhotoCraftCli, pickAppImage } from '@editmamei/backends/photocraft/detect.ts';

function fs(files: string[], dirs: Record<string, string[]> = {}) {
  const set = new Set(files);
  return {
    exists: (p: string) => set.has(p),
    list: (d: string) => dirs[d] ?? [],
  };
}

describe('findPhotoCraftCli', () => {
  it('finds the Windows install, per-user before per-machine', () => {
    const perUser =
      'C:\\Users\\you\\AppData\\Local\\Programs\\ArtCraft\\PhotoCraft\\photocraft-cli.exe';
    const perMachine = 'C:\\Program Files\\ArtCraft\\PhotoCraft\\photocraft-cli.exe';
    const env = {
      LOCALAPPDATA: 'C:\\Users\\you\\AppData\\Local',
      ProgramFiles: 'C:\\Program Files',
    };
    expect(findPhotoCraftCli({ platform: 'win32', env, ...fs([perUser, perMachine]) })).toEqual({
      command: perUser,
      prefixArgs: [],
      source: 'install',
    });
    expect(findPhotoCraftCli({ platform: 'win32', env, ...fs([perMachine]) })).toMatchObject({
      command: perMachine,
    });
  });

  it('finds the CLI inside PhotoCraft.app on macOS, in either Applications folder', () => {
    const user = '/Users/you/Applications/PhotoCraft.app/Contents/MacOS/photocraft-cli';
    expect(
      findPhotoCraftCli({ platform: 'darwin', env: {}, homedir: '/Users/you', ...fs([user]) })
    ).toEqual({ command: user, prefixArgs: [], source: 'install' });
    const system = '/Applications/PhotoCraft.app/Contents/MacOS/photocraft-cli';
    expect(
      findPhotoCraftCli({
        platform: 'darwin',
        env: {},
        homedir: '/Users/you',
        ...fs([system, user]),
      })
    ).toMatchObject({ command: system });
  });

  it('finds the Linux package on PATH', () => {
    expect(
      findPhotoCraftCli({
        platform: 'linux',
        env: { PATH: '/usr/local/bin:/usr/bin' },
        homedir: '/home/you',
        ...fs(['/usr/bin/photocraft-cli']),
      })
    ).toEqual({ command: '/usr/bin/photocraft-cli', prefixArgs: [], source: 'path' });
  });

  it('runs a Linux AppImage with --cli, preferring the newest release', () => {
    const found = findPhotoCraftCli({
      platform: 'linux',
      env: { PATH: '/usr/bin' },
      homedir: '/home/you',
      arch: 'x64',
      ...fs([], {
        '/home/you/Applications': [
          'photocraft-0.9.2-linux-x86_64.AppImage',
          'photocraft-0.24.6-linux-x86_64.AppImage',
          'notes.txt',
          'gimp-3.2.AppImage',
        ],
      }),
    });
    expect(found).toEqual({
      command: '/home/you/Applications/photocraft-0.24.6-linux-x86_64.AppImage',
      prefixArgs: ['--cli'],
      source: 'appimage',
    });
    // Gear Lever renames an AppImage to the bare app name and keeps it in ~/AppImages.
    expect(
      findPhotoCraftCli({
        platform: 'linux',
        env: {},
        homedir: '/home/you',
        ...fs([], { '/home/you/AppImages': ['PhotoCraft.AppImage'] }),
      })
    ).toMatchObject({ command: '/home/you/AppImages/PhotoCraft.AppImage', prefixArgs: ['--cli'] });
  });

  it('uses EDITMAMEI_PHOTOCRAFT_CLI when it exists, and searches on when it does not', () => {
    const named = '/opt/pc/photocraft-cli';
    expect(
      findPhotoCraftCli({
        platform: 'linux',
        env: { EDITMAMEI_PHOTOCRAFT_CLI: named },
        homedir: '/home/you',
        ...fs([named, '/usr/bin/photocraft-cli']),
      })
    ).toEqual({ command: named, prefixArgs: [], source: 'env' });
    expect(
      findPhotoCraftCli({
        platform: 'linux',
        env: { EDITMAMEI_PHOTOCRAFT_CLI: named, PATH: '/usr/bin' },
        homedir: '/home/you',
        ...fs(['/usr/bin/photocraft-cli']),
      })
    ).toMatchObject({ command: '/usr/bin/photocraft-cli', source: 'path' });
    // A relative or network path is never used.
    expect(
      findPhotoCraftCli({
        platform: 'linux',
        env: { EDITMAMEI_PHOTOCRAFT_CLI: 'bin/photocraft-cli' },
        homedir: '/home/you',
        ...fs(['bin/photocraft-cli']),
      })
    ).toBeNull();
    expect(
      findPhotoCraftCli({
        platform: 'win32',
        env: { EDITMAMEI_PHOTOCRAFT_CLI: '\\\\server\\share\\photocraft-cli.exe' },
        ...fs(['\\\\server\\share\\photocraft-cli.exe']),
      })
    ).toBeNull();
  });

  it('searches PATH on Windows after the install folders', () => {
    const install = 'C:\\Program Files\\ArtCraft\\PhotoCraft\\photocraft-cli.exe';
    const onPath = 'D:\\tools\\photocraft-cli.exe';
    const env = { ProgramFiles: 'C:\\Program Files', Path: 'D:\\tools;C:\\Windows' };
    expect(findPhotoCraftCli({ platform: 'win32', env, ...fs([install, onPath]) })).toMatchObject({
      command: install,
      source: 'install',
    });
    expect(findPhotoCraftCli({ platform: 'win32', env, ...fs([onPath]) })).toMatchObject({
      command: onPath,
      source: 'path',
    });
  });

  it('passes over relative and network PATH entries', () => {
    expect(
      findPhotoCraftCli({
        platform: 'linux',
        env: { PATH: '.:bin:/usr/bin' },
        homedir: '/home/you',
        ...fs(['photocraft-cli', 'bin/photocraft-cli']),
      })
    ).toBeNull();
    expect(
      findPhotoCraftCli({
        platform: 'win32',
        env: { Path: '.;\\\\server\\share;tools' },
        ...fs([
          'photocraft-cli.exe',
          '\\\\server\\share\\photocraft-cli.exe',
          'tools\\photocraft-cli.exe',
        ]),
      })
    ).toBeNull();
  });

  it('looks for AppImages in ~/Applications, then ~/AppImages, then ~/.local/bin', () => {
    const dirs = {
      '/home/you/Applications': ['photocraft-0.20.0-linux-x86_64.AppImage'],
      '/home/you/AppImages': ['photocraft-0.24.6-linux-x86_64.AppImage'],
      '/home/you/.local/bin': ['PhotoCraft.AppImage'],
    };
    const find = (only: string[]) =>
      findPhotoCraftCli({
        platform: 'linux',
        env: {},
        homedir: '/home/you',
        arch: 'x64',
        ...fs([], Object.fromEntries(Object.entries(dirs).filter(([d]) => only.includes(d)))),
      })?.command;
    expect(find(Object.keys(dirs))).toBe(
      '/home/you/Applications/photocraft-0.20.0-linux-x86_64.AppImage'
    );
    expect(find(['/home/you/AppImages', '/home/you/.local/bin'])).toBe(
      '/home/you/AppImages/photocraft-0.24.6-linux-x86_64.AppImage'
    );
    expect(find(['/home/you/.local/bin'])).toBe('/home/you/.local/bin/PhotoCraft.AppImage');
  });

  it('is null when PhotoCraft is not installed', () => {
    expect(
      findPhotoCraftCli({
        platform: 'linux',
        env: { PATH: '/usr/bin' },
        homedir: '/home/you',
        ...fs([]),
      })
    ).toBeNull();
    expect(
      findPhotoCraftCli({
        platform: 'win32',
        env: { ProgramFiles: 'C:\\Program Files' },
        ...fs([]),
      })
    ).toBeNull();
  });
});

describe('pickAppImage', () => {
  it('takes the highest version, a release before its prerelease', () => {
    expect(
      pickAppImage(
        [
          'photocraft-0.9.2-linux-x86_64.AppImage',
          'photocraft-0.25.0-rc1-linux-x86_64.AppImage',
          'photocraft-0.24.6-linux-x86_64.AppImage',
          'photocraft-0.25.0-linux-x86_64.AppImage',
        ],
        'x64'
      )
    ).toBe('photocraft-0.25.0-linux-x86_64.AppImage');
    expect(
      pickAppImage(
        ['photocraft-0.24.6-linux-x86_64.AppImage', 'photocraft-0.25.0-rc1-linux-x86_64.AppImage'],
        'x64'
      )
    ).toBe('photocraft-0.25.0-rc1-linux-x86_64.AppImage');
  });

  it('puts a name with no version last', () => {
    expect(
      pickAppImage(['PhotoCraft.AppImage', 'photocraft-0.24.6-linux-x86_64.AppImage'], 'x64')
    ).toBe('photocraft-0.24.6-linux-x86_64.AppImage');
    expect(pickAppImage(['PhotoCraft.AppImage'], 'x64')).toBe('PhotoCraft.AppImage');
  });

  it('passes over a build for another processor', () => {
    const names = [
      'photocraft-0.25.0-linux-x86_64.AppImage',
      'photocraft-0.24.6-linux-aarch64.AppImage',
    ];
    expect(pickAppImage(names, 'arm64')).toBe('photocraft-0.24.6-linux-aarch64.AppImage');
    expect(pickAppImage(names, 'x64')).toBe('photocraft-0.25.0-linux-x86_64.AppImage');
    expect(pickAppImage(['photocraft-0.25.0-linux-x86_64.AppImage'], 'arm64')).toBeUndefined();
  });

  it('ignores files that are not PhotoCraft AppImages', () => {
    expect(pickAppImage(['gimp-3.2.AppImage', 'notes.txt'], 'x64')).toBeUndefined();
  });
});
