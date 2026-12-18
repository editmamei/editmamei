/**
 * Finding photocraft-cli where PhotoCraft's own packages put it, on each platform, with the
 * filesystem simulated (nothing is touched or started).
 */
import { describe, expect, it } from 'vitest';
import { findPhotoCraftCli } from '@editmamei/backends/photocraft/detect.ts';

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
        platform: 'win32',
        env: { EDITMAMEI_PHOTOCRAFT_CLI: '\\\\server\\share\\photocraft-cli.exe' },
        ...fs(['\\\\server\\share\\photocraft-cli.exe']),
      })
    ).toBeNull();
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
