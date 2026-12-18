/**
 * When PhotoCraft is used, how, and with which folders: on whenever it is installed (as GIMP is),
 * off by setting, and by default reading the home folder and writing only to Pictures/Editmamei.
 * Also the exact arguments photocraft-cli is started with in each mode.
 */
import { delimiter, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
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

  it('keeps the modes set by hand, even when the CLI is not found yet', () => {
    expect(
      photoCraftConfigFromEnv(
        { EDITMAMEI_PHOTOCRAFT: 'headless', EDITMAMEI_PHOTOCRAFT_CLI: '/x/pc' },
        { find: none, homedir: HOME }
      )
    ).toMatchObject({ mode: 'headless', cli: '/x/pc' });
    expect(
      photoCraftConfigFromEnv(
        { EDITMAMEI_PHOTOCRAFT: '1', EDITMAMEI_PHOTOCRAFT_PORT: '47811' },
        { find: found, homedir: HOME }
      )
    ).toMatchObject({ mode: 'bridge', port: 47811 });
    expect(
      photoCraftConfigFromEnv({ EDITMAMEI_PHOTOCRAFT: 'auto' }, { find: none, homedir: HOME })
    ).toMatchObject({ mode: 'auto' });
  });

  it('lets the folder settings replace the defaults', () => {
    const c = photoCraftConfigFromEnv(
      {
        EDITMAMEI_PHOTOCRAFT_READ_ROOTS: ['/photos', '/more'].join(delimiter),
        EDITMAMEI_PHOTOCRAFT_WRITE_ROOT: '/photos/edited',
      },
      { find: found, homedir: HOME }
    );
    expect(c).toMatchObject({ readRoots: ['/photos', '/more'], writeRoot: '/photos/edited' });
  });

  it('starts an AppImage named by hand with --cli', () => {
    expect(
      photoCraftConfigFromEnv(
        { EDITMAMEI_PHOTOCRAFT: 'headless', EDITMAMEI_PHOTOCRAFT_CLI: '/apps/PhotoCraft.AppImage' },
        { find: none, homedir: HOME }
      )
    ).toMatchObject({ cli: '/apps/PhotoCraft.AppImage', cliPrefixArgs: ['--cli'] });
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
