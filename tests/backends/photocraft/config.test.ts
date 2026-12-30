/**
 * When PhotoCraft is used, how, and with which folders: on whenever it is installed (as GIMP is),
 * off by setting, and by default reading the home folder and writing only to Pictures/Editmamei.
 * Also the exact arguments photocraft-cli is started with in each mode.
 */
import { delimiter, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  cliToStart,
  photoCraftCliArgs,
  photoCraftConfigFromEnv,
  type PhotoCraftConfig,
} from '@editmamei/backends/photocraft/backend.ts';
import type { PhotoCraftCli } from '@editmamei/backends/photocraft/detect.ts';

const HOME = join('/', 'home', 'you');
const installed: PhotoCraftCli = {
  command: '/usr/bin/photocraft-cli',
  prefixArgs: [],
  source: 'path',
};
const found = () => installed;
const none = () => null;

describe('photoCraftConfigFromEnv', () => {
  it('uses PhotoCraft when it is installed and nothing is set, in auto mode', () => {
    expect(photoCraftConfigFromEnv({}, { find: found, homedir: HOME })).toEqual({
      cli: '/usr/bin/photocraft-cli',
      cliPrefixArgs: [],
      mode: 'auto',
      port: undefined,
      tokenFile: undefined,
      readRoots: [HOME],
      writeRoot: join(HOME, 'Pictures', 'Editmamei'),
    });
  });

  it('is off when PhotoCraft is not installed and nothing is set', () => {
    expect(photoCraftConfigFromEnv({}, { find: none, homedir: HOME })).toBeNull();
  });

  it('is off when EDITMAMEI_PHOTOCRAFT says so, installed or not', () => {
    for (const off of ['off', 'OFF', '0', 'false', 'no']) {
      expect(photoCraftConfigFromEnv({ EDITMAMEI_PHOTOCRAFT: off }, { find: found })).toBeNull();
    }
  });

  const linux = { homedir: HOME, platform: 'linux' };

  it('keeps the modes set by hand, even when the CLI is not found yet', () => {
    expect(
      photoCraftConfigFromEnv(
        { EDITMAMEI_PHOTOCRAFT: 'headless', EDITMAMEI_PHOTOCRAFT_CLI: '/x/pc' },
        { find: none, ...linux }
      )
    ).toMatchObject({ mode: 'headless', cli: '/x/pc' });
    expect(
      photoCraftConfigFromEnv({ EDITMAMEI_PHOTOCRAFT: 'bridge' }, { find: found, ...linux })
    ).toMatchObject({ mode: 'bridge' });
    expect(
      photoCraftConfigFromEnv({ EDITMAMEI_PHOTOCRAFT: 'auto' }, { find: none, ...linux })
    ).toMatchObject({ mode: 'auto' });
  });

  it('reads an "on" value as auto, and as bridge only with a control port', () => {
    for (const on of ['1', 'on', 'true', 'yes']) {
      expect(
        photoCraftConfigFromEnv({ EDITMAMEI_PHOTOCRAFT: on }, { find: found, ...linux })
      ).toMatchObject({ mode: 'auto' });
      expect(
        photoCraftConfigFromEnv(
          { EDITMAMEI_PHOTOCRAFT: on, EDITMAMEI_PHOTOCRAFT_PORT: '47811' },
          { find: found, ...linux }
        )
      ).toMatchObject({ mode: 'bridge', port: 47811 });
    }
    expect(
      photoCraftConfigFromEnv(
        { EDITMAMEI_PHOTOCRAFT: 'auto', EDITMAMEI_PHOTOCRAFT_PORT: '47811' },
        { find: found, ...linux }
      )
    ).toMatchObject({ mode: 'auto' });
  });

  it('passes over a CLI path set by hand that is not absolute and local', () => {
    for (const bad of ['photocraft-cli', './pc', '\\\\server\\share\\pc.exe']) {
      expect(
        photoCraftConfigFromEnv(
          { EDITMAMEI_PHOTOCRAFT: 'headless', EDITMAMEI_PHOTOCRAFT_CLI: bad },
          { find: found, ...linux }
        )
      ).toMatchObject({ cli: '/usr/bin/photocraft-cli' });
    }
  });

  it('lets the folder settings replace the defaults', () => {
    const c = photoCraftConfigFromEnv(
      {
        EDITMAMEI_PHOTOCRAFT_READ_ROOTS: ['/photos', '/more'].join(delimiter),
        EDITMAMEI_PHOTOCRAFT_WRITE_ROOT: '/photos/edited',
      },
      { find: found, ...linux }
    );
    expect(c).toMatchObject({ readRoots: ['/photos', '/more'], writeRoot: '/photos/edited' });
  });

  it('passes over folder settings that are not absolute local paths', () => {
    const c = photoCraftConfigFromEnv(
      {
        EDITMAMEI_PHOTOCRAFT_READ_ROOTS: ['photos', '/more'].join(delimiter),
        EDITMAMEI_PHOTOCRAFT_WRITE_ROOT: 'edited',
      },
      { find: found, ...linux }
    );
    expect(c).toMatchObject({
      readRoots: ['/more'],
      writeRoot: join(HOME, 'Pictures', 'Editmamei'),
    });
    expect(
      photoCraftConfigFromEnv(
        { EDITMAMEI_PHOTOCRAFT_WRITE_ROOT: '\\\\server\\share\\out' },
        { find: found, homedir: 'C:\\Users\\you', platform: 'win32' }
      )?.writeRoot
    ).toBe(join('C:\\Users\\you', 'Pictures', 'Editmamei'));
  });

  it('starts an AppImage with --cli, found or named by hand', () => {
    expect(
      photoCraftConfigFromEnv(
        { EDITMAMEI_PHOTOCRAFT: 'headless', EDITMAMEI_PHOTOCRAFT_CLI: '/apps/PhotoCraft.AppImage' },
        { find: none, ...linux }
      )
    ).toMatchObject({ cli: '/apps/PhotoCraft.AppImage', cliPrefixArgs: ['--cli'] });
    const appImage: PhotoCraftCli = {
      command: '/home/you/Applications/photocraft-0.24.6-linux-x86_64.AppImage',
      prefixArgs: ['--cli'],
      source: 'appimage',
    };
    expect(photoCraftConfigFromEnv({}, { find: () => appImage, ...linux })).toMatchObject({
      cliPrefixArgs: ['--cli'],
    });
  });
});

describe('photoCraftCliArgs', () => {
  const base: PhotoCraftConfig = {
    cli: 'pc',
    mode: 'auto',
    readRoots: ['/home/you'],
    writeRoot: '/home/you/Pictures/Editmamei',
  };
  const roots = [
    '--automation-read-root',
    '/home/you',
    '--automation-read-root',
    '/home/you/Pictures/Editmamei',
    '--automation-write-root',
    '/home/you/Pictures/Editmamei',
  ];

  it('auto: the window when allowed, headless otherwise, never starting the app', () => {
    expect(photoCraftCliArgs(base)).toEqual([
      'mcp',
      '--when-closed',
      'headless',
      '--no-gpu',
      ...roots,
    ]);
    expect(photoCraftCliArgs({ ...base, cliPrefixArgs: ['--cli'] }).slice(0, 2)).toEqual([
      '--cli',
      'mcp',
    ]);
  });

  it('headless: never the window', () => {
    expect(photoCraftCliArgs({ ...base, mode: 'headless' })).toEqual([
      'mcp',
      '--headless',
      '--no-gpu',
      ...roots,
    ]);
  });

  it('bridge: the port and token, and no folders (the window applies its own)', () => {
    expect(
      photoCraftCliArgs({ ...base, mode: 'bridge', port: 47911, tokenFile: '/home/you/.pc-token' })
    ).toEqual([
      'mcp',
      '--bridge',
      '127.0.0.1:47911',
      '--control-token-file',
      '/home/you/.pc-token',
    ]);
  });
});

describe('cliToStart', () => {
  const config: PhotoCraftConfig = {
    cli: 'photocraft-cli',
    cliPrefixArgs: [],
    mode: 'auto',
    readRoots: [HOME],
    writeRoot: HOME,
  };

  it('never starts a bare name: it says PhotoCraft was not found', () => {
    expect(() => cliToStart(config, () => null)).toThrow(
      expect.objectContaining({
        code: 'not_configured',
        message: expect.stringContaining('PhotoCraft was not found on this computer'),
      })
    );
  });

  it('takes the full path of one that was installed since', () => {
    const found: PhotoCraftCli = {
      command: join(HOME, 'PhotoCraft.AppImage'),
      prefixArgs: ['--cli'],
      source: 'appimage',
    };
    expect(cliToStart(config, () => found)).toEqual({
      ...config,
      cli: found.command,
      cliPrefixArgs: ['--cli'],
    });
  });

  it('keeps a full path that is there, and refuses one that is not, without looking further', () => {
    const find = () => {
      throw new Error('not asked');
    };
    const here = { ...config, cli: process.execPath };
    expect(cliToStart(here, find)).toBe(here);
    expect(() => cliToStart({ ...config, cli: join(HOME, 'gone', 'cli') }, find)).toThrow(
      'was not found at'
    );
  });
});
