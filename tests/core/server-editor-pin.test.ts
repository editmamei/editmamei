/** Which editors a server loads for each `editor` pin, and what it says when the pinned one is missing. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSessionLogSandbox } from '../fixtures/session-log-sandbox.ts';

const photoCraft = vi.hoisted(() => ({ installed: false }));
vi.mock('@editmamei/backends/photocraft/detect.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@editmamei/backends/photocraft/detect.ts')>();
  return {
    ...actual,
    findPhotoCraftCli: () =>
      photoCraft.installed
        ? { command: '/opt/sample/photocraft-cli', prefixArgs: [], source: 'conventional' }
        : null,
  };
});

import { EditmameiServer } from '@editmamei/core/server.ts';
import { resolveBootEditors } from '@editmamei/backends/detect-editors.ts';
import { Logger } from '@editmamei/utils/logger.ts';
import type { Settings } from '@editmamei/core/settings.ts';

useSessionLogSandbox();

interface Inside {
  gimpBackend?: unknown;
  photoCraftBackend?: unknown;
  toolRegistry: {
    get(name: string): { handler(args: unknown): Promise<unknown> } | undefined;
  };
  isEditorMissing(editor: string): boolean;
}

async function boot(editor: Settings['editor'], platform: typeof process.platform) {
  const editors = await resolveBootEditors({
    settings: { editor, gimp_path: null } as Settings,
    env: process.env,
    platform,
    detectEditorsFn: async () => ({
      gimp: {
        source: 'conventional',
        path: '/opt/sample/gimp-console',
        launch: { command: '/opt/sample/gimp-console', args: [] },
      },
      timedOut: false,
    }),
  });
  return new EditmameiServer({ editors }) as unknown as Inside;
}

const loadedBy = (s: Inside) =>
  [
    s.toolRegistry.get('ps_ping') ? 'photoshop' : '',
    s.gimpBackend ? 'gimp' : '',
    s.photoCraftBackend ? 'photocraft' : '',
  ].filter(Boolean);

beforeEach(() => {
  vi.stubEnv('EDITMAMEI_PHOTOCRAFT', '');
  vi.stubEnv('EDITMAMEI_EDITOR', '');
  vi.stubEnv('EDITMAMEI_PHOTOCRAFT_CLI', '');
  photoCraft.installed = true;
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe.each(['win32', 'darwin', 'linux'] as const)('the editor pin on %s', (platform) => {
  const all = platform === 'linux' ? ['gimp', 'photocraft'] : ['photoshop', 'gimp', 'photocraft'];

  it.each([
    ['auto', all],
    ['photoshop', ['photoshop']],
    ['gimp', ['gimp']],
    ['photocraft', ['photocraft']],
  ] as const)('%s loads the editors it names', async (pin, expected) => {
    expect(loadedBy(await boot(pin, platform))).toEqual(expected);
  });

  it.each([
    ['auto', all.filter((e) => e !== 'photocraft')],
    ['photoshop', ['photoshop']],
    ['gimp', ['gimp']],
    ['photocraft', ['photocraft']],
  ] as const)('%s without PhotoCraft installed', async (pin, expected) => {
    photoCraft.installed = false;
    const server = await boot(pin, platform);
    expect(loadedBy(server)).toEqual(expected);
    expect(server.isEditorMissing('photocraft')).toBe(pin === 'photocraft');
  });
});

describe('EDITMAMEI_PHOTOCRAFT beside a pin', () => {
  it('switched on by hand, loads PhotoCraft whatever the pin says', async () => {
    vi.stubEnv('EDITMAMEI_PHOTOCRAFT', 'headless');
    expect(loadedBy(await boot('photoshop', 'win32'))).toEqual(['photoshop', 'photocraft']);
    expect(loadedBy(await boot('gimp', 'win32'))).toEqual(['gimp', 'photocraft']);
  });

  it('off, leaves it out, also when it is the pinned one', async () => {
    vi.stubEnv('EDITMAMEI_PHOTOCRAFT', 'off');
    expect(loadedBy(await boot('auto', 'win32'))).toEqual(['photoshop', 'gimp']);
    expect(loadedBy(await boot('photocraft', 'win32'))).toEqual([]);
  });

  it('says in the log that no editor is loaded, and only then', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn');
    const said = () => warn.mock.calls.filter(([m]) => String(m).startsWith('No editor is loaded'));
    try {
      await boot('photocraft', 'win32');
      vi.stubEnv('EDITMAMEI_PHOTOCRAFT', 'off');
      await boot('auto', 'win32');
      expect(said()).toEqual([]);
      await boot('photocraft', 'win32');
      expect(said()).toHaveLength(1);
      expect(said()[0]![0]).toContain('EDITMAMEI_PHOTOCRAFT=off leaves it out');
    } finally {
      warn.mockRestore();
    }
  });
});

describe('a pin on PhotoCraft where it is not installed', () => {
  it('starts, and status says PhotoCraft was not found', async () => {
    photoCraft.installed = false;
    vi.stubEnv('PATH', '');
    const server = await boot('photocraft', 'win32');
    const status = (await server.toolRegistry.get('status')!.handler({})) as {
      content: { text?: string }[];
      structuredContent: { editors: { editor: string; loaded: boolean; not_running?: string }[] };
    };
    expect(status.content[0]!.text).toContain('PhotoCraft not found');
    expect(status.structuredContent.editors.filter((e) => e.loaded)).toEqual([
      expect.objectContaining({ editor: 'photocraft', not_running: 'absent' }),
    ]);
  });

  it('answers an ordinary call with what is missing', async () => {
    photoCraft.installed = false;
    const server = await boot('photocraft', 'win32');
    const out = (await server.toolRegistry
      .get('new_canvas')!
      .handler({ width: 10, height: 10 })) as {
      isError?: boolean;
      content: { text?: string }[];
    };
    expect(out.isError).toBe(true);
    expect(out.content[0]!.text).toContain('PhotoCraft was not found on this computer');
  });
});
