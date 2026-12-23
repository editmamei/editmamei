/**
 * The folder PhotoCraft actually grants (its agent_folders report) decides where the engine writes,
 * a quality the PhotoCraft window refuses is sent again without it in auto mode, and a dialog in
 * the window (or a call that stalls behind one) is a refusal, never a hang.
 */
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  PhotoCraftBackend,
  PhotoCraftError,
  type PhotoCraftConfig,
  type PhotoCraftLink,
} from '@editmamei/backends/photocraft/backend.ts';

const config: PhotoCraftConfig = {
  cli: 'pc',
  mode: 'auto',
  readRoots: ['/home/you'],
  writeRoot: '/home/you/Pictures/Editmamei',
};

/** A granted folder as this host writes an absolute local path. */
const ART = resolve('/art/out');

function backendWith(
  answer: (name: string, args: Record<string, unknown>) => unknown,
  mode: PhotoCraftConfig['mode'] = 'auto',
  tools?: string[]
) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const link: PhotoCraftLink = {
    async callTool(name, args) {
      calls.push({ name, args });
      if (name === 'command_list') return { data: [], images: [] };
      return { data: answer(name, args), images: [] };
    },
    async close() {},
    serverVersion: () => 'photocraft 0.24.6',
    ...(tools ? { hasTool: (name: string) => tools.includes(name) } : {}),
  };
  const backend = new PhotoCraftBackend({ ...config, mode }, { openLink: async () => link });
  return { backend, calls };
}

describe('the write folder PhotoCraft grants', () => {
  it('replaces the configured one once connected (the window applies its own setting)', async () => {
    const { backend } = backendWith((name) =>
      name === 'agent_folders' ? { read_folders: ['/art'], write_folder: ART } : {}
    );
    expect(backend.writeRoot).toBe('/home/you/Pictures/Editmamei');
    await backend.connect();
    expect(backend.writeRoot).toBe(ART);
    expect(backend.insideWriteRoot(join(ART, 'a.jpg'))).toBe(true);
    expect(backend.insideWriteRoot('/home/you/Pictures/Editmamei/a.jpg')).toBe(false);
  });

  it('refuses every write when PhotoCraft grants none', async () => {
    const { backend } = backendWith((name) =>
      name === 'agent_folders' ? { read_folders: ['/art'], write_folder: null } : {}
    );
    await backend.connect();
    expect(backend.insideWriteRoot('/home/you/Pictures/Editmamei/a.jpg')).toBe(false);
    expect(() => backend.writePath('a.jpg')).toThrow(/no folder this session may write to/);
  });

  it('keeps the configured folder when PhotoCraft does not report one', async () => {
    const { backend } = backendWith((name) => {
      if (name === 'agent_folders') throw new Error('unknown tool agent_folders');
      return {};
    });
    await backend.connect();
    expect(backend.writeRoot).toBe('/home/you/Pictures/Editmamei');
  });

  it('keeps the configured folder when the report is not an object or has no write_folder', async () => {
    for (const report of ['plain text', 42, ['/art'], { read_folders: ['/art'] }]) {
      const { backend } = backendWith((name) => (name === 'agent_folders' ? report : {}));
      await backend.connect();
      expect(backend.writeRoot).toBe('/home/you/Pictures/Editmamei');
    }
  });

  it('counts a granted folder that is not an absolute local path as none', async () => {
    for (const write_folder of ['out', '\\\\server\\share\\out']) {
      const { backend } = backendWith((name) => (name === 'agent_folders' ? { write_folder } : {}));
      await backend.connect();
      expect(backend.writeRoot).toBe('');
    }
  });

  it('is read in auto mode only: headless and bridge keep the configured folder', async () => {
    for (const mode of ['headless', 'bridge'] as const) {
      const { backend, calls } = backendWith(
        (name) => (name === 'agent_folders' ? { write_folder: ART } : {}),
        mode
      );
      await backend.connect();
      expect(backend.writeRoot).toBe('/home/you/Pictures/Editmamei');
      expect(calls.some((c) => c.name === 'agent_folders')).toBe(false);
    }
  });

  it('forgets an earlier grant when a new connection reports none', async () => {
    let grant = true;
    const { backend } = backendWith((name) => {
      if (name !== 'agent_folders') return {};
      if (grant) return { write_folder: ART };
      throw new Error('unknown tool agent_folders');
    });
    await backend.connect();
    expect(backend.writeRoot).toBe(ART);
    await backend.close();
    grant = false;
    await backend.connect();
    expect(backend.writeRoot).toBe('/home/you/Pictures/Editmamei');
  });
});

describe('the folders PhotoCraft may read', () => {
  const PHOTOS = resolve('/art/photos');
  const mine = { ...config, readRoots: [resolve('/home/you')], writeRoot: resolve('/out') };
  const reads = (report: unknown, mode: PhotoCraftConfig['mode'] = 'auto') => {
    const link: PhotoCraftLink = {
      async callTool(name) {
        return { data: name === 'agent_folders' ? report : [], images: [] };
      },
      async close() {},
      serverVersion: () => 'photocraft 0.24.6',
    };
    return new PhotoCraftBackend({ ...mine, mode }, { openLink: async () => link });
  };

  it('are the ones it reported, in place of the configured ones', async () => {
    const backend = reads({ read_folders: [PHOTOS], write_folder: ART });
    await backend.connect();
    expect(backend.readRoots).toEqual([PHOTOS, ART]);
    expect(backend.insideReadRoots(join(PHOTOS, 'a.png'))).toBe(true);
    expect(backend.insideReadRoots(join(ART, 'a.png'))).toBe(true);
    expect(backend.insideReadRoots(resolve('/home/you/a.png'))).toBe(false);
    // A folder whose name only starts the same, and a way back out.
    expect(backend.insideReadRoots(resolve('/art/photos-private/a.png'))).toBe(false);
    expect(backend.insideReadRoots(join(PHOTOS, '..', 'a.png'))).toBe(false);
  });

  it('name the write folder once when PhotoCraft lists it among them', async () => {
    const backend = reads({ read_folders: [PHOTOS, ART], write_folder: ART });
    await backend.connect();
    expect(backend.readRoots).toEqual([PHOTOS, ART]);
  });

  it('are only the write folder when it reports none, or none that is a local folder', async () => {
    for (const read_folders of [[], ['photos', '\\\\server\\share', 7]]) {
      const backend = reads({ read_folders, write_folder: ART });
      await backend.connect();
      expect(backend.readRoots).toEqual([ART]);
    }
    const none = reads({ read_folders: [], write_folder: null });
    await none.connect();
    expect(none.readRoots).toEqual([]);
    expect(none.insideReadRoots(join(PHOTOS, 'a.png'))).toBe(false);
  });

  it('are the configured ones when it does not report any, headless and in bridge mode', async () => {
    const configured = [resolve('/home/you'), resolve('/out')];
    for (const [report, mode] of [
      ['plain text', 'auto'],
      [{ read_folders: [PHOTOS], write_folder: ART }, 'headless'],
      [{ read_folders: [PHOTOS], write_folder: ART }, 'bridge'],
    ] as const) {
      const backend = reads(report, mode);
      await backend.connect();
      expect(backend.readRoots, mode).toEqual(configured);
    }
  });
});

describe('a dialog in the PhotoCraft window', () => {
  const dialogUp = (name: string, args: Record<string, unknown>) =>
    name === 'control_call' && args.method === 'ui.inspect'
      ? { dialogs: [{ id: '1', key: 'unsaved-changes' }] }
      : {};

  it('auto: refuses while one is open, when PhotoCraft offers the window inspector', async () => {
    const { backend } = backendWith(dialogUp, 'auto', ['control_call', 'session_list']);
    await expect(backend.ensureNoDialog()).rejects.toMatchObject({
      code: 'dialog_open',
      message: expect.stringContaining('unsaved-changes'),
    });
  });

  it('auto without the inspector, and headless, do not look', async () => {
    for (const [mode, tools] of [
      ['auto', ['session_list']],
      ['auto', undefined],
      ['headless', ['control_call']],
    ] as const) {
      const { backend, calls } = backendWith(dialogUp, mode, tools ? [...tools] : undefined);
      await expect(backend.ensureNoDialog()).resolves.toBeUndefined();
      expect(calls.some((c) => c.name === 'control_call')).toBe(false);
    }
  });

  it('turns a call that stalls past the client timeout into a refusal', async () => {
    const stall = (name: string) => {
      if (name === 'doc_inspect') throw timeouts[next++ % timeouts.length];
      return {};
    };
    // The MCP client's own code, and JSON-RPC's as a code or only in the message.
    const timeouts = [
      Object.assign(new Error('Request timed out'), { code: 'REQUEST_TIMEOUT' }),
      Object.assign(new Error('Request timed out'), { code: -32001 }),
      new Error('MCP error -32001: Request timed out'),
    ];
    let next = 0;
    const cases = [
      ['bridge', undefined, 'dialog_open', 'A dialog may be open'],
      ['auto', ['control_call'], 'dialog_open', 'A dialog may be open'],
      ['auto', ['session_list'], 'command_failed', 'or, if the PhotoCraft window is open'],
      ['headless', undefined, 'command_failed', 'It may still be working: check'],
    ] as const;
    for (const [mode, tools, code, text] of cases) {
      const { backend } = backendWith(stall, mode, tools ? [...tools] : undefined);
      for (const _ of timeouts) {
        await expect(backend.call('doc_inspect', {})).rejects.toMatchObject({
          code,
          message: expect.stringContaining(text),
        });
      }
      // The connection is kept: the next call goes through.
      await expect(backend.call('session_list', {})).resolves.toBeDefined();
    }
  });

  it('leaves other errors that mention a timeout as they are', async () => {
    const { backend } = backendWith(
      (name) => {
        if (name === 'doc_inspect') throw new Error('connect timed out to 127.0.0.1');
        return {};
      },
      'auto',
      ['control_call']
    );
    await expect(backend.call('doc_inspect', {})).rejects.toThrow('connect timed out');
    await expect(backend.call('doc_inspect', {})).rejects.not.toBeInstanceOf(PhotoCraftError);
  });
});

describe('exportCall', () => {
  it('auto: sends the quality, and sends again without it when the window refuses it', async () => {
    const { backend, calls } = backendWith((name, args) => {
      if (name === 'doc_export' && 'quality' in args) {
        throw new PhotoCraftError(
          'PhotoCraft refused doc_export: quality is not accepted',
          'command_failed'
        );
      }
      return { path: args.path };
    });
    const r = await backend.exportCall('doc_export', { path: '/x/a.jpg' }, 90);
    expect(r.qualityApplied).toBe(false);
    expect(r.outcome.data).toEqual({ path: '/x/a.jpg' });
    expect(calls.filter((c) => c.name === 'doc_export').map((c) => c.args)).toEqual([
      { path: '/x/a.jpg', quality: 90 },
      { path: '/x/a.jpg' },
    ]);
  });

  it('auto: a failure that is not about quality is not retried', async () => {
    const { backend, calls } = backendWith((name) => {
      if (name === 'doc_export')
        throw new PhotoCraftError('PhotoCraft refused doc_export: no document', 'command_failed');
      return {};
    });
    await expect(backend.exportCall('doc_export', { path: '/x/a.jpg' }, 90)).rejects.toThrow(
      'no document'
    );
    expect(calls.filter((c) => c.name === 'doc_export')).toHaveLength(1);
  });

  it('auto: a quality the session takes is applied, sent once', async () => {
    const { backend, calls } = backendWith((_n, args) => ({ path: args.path }));
    const r = await backend.exportCall('doc_export', { path: '/x/a.jpg' }, 90);
    expect(r.qualityApplied).toBe(true);
    expect(calls.filter((c) => c.name === 'doc_export')).toHaveLength(1);
  });

  it('headless always sends the quality, and bridge never does', async () => {
    const headless = backendWith((_n, args) => ({ path: args.path }), 'headless');
    expect(
      (await headless.backend.exportCall('doc_export', { path: '/x/a.jpg' }, 90)).qualityApplied
    ).toBe(true);
    expect(headless.calls.find((c) => c.name === 'doc_export')?.args).toEqual({
      path: '/x/a.jpg',
      quality: 90,
    });
    const bridge = backendWith((_n, args) => ({ path: args.path }), 'bridge');
    expect(
      (await bridge.backend.exportCall('doc_export', { path: '/x/a.jpg' }, 90)).qualityApplied
    ).toBe(false);
    expect(bridge.calls.find((c) => c.name === 'doc_export')?.args).toEqual({ path: '/x/a.jpg' });
  });
});
