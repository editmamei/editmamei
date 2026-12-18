/**
 * The folder PhotoCraft actually grants (its agent_folders report) decides where the engine writes,
 * and a quality the PhotoCraft window refuses is sent again without it in auto mode.
 */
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

function backendWith(
  answer: (name: string, args: Record<string, unknown>) => unknown,
  mode: PhotoCraftConfig['mode'] = 'auto'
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
  };
  const backend = new PhotoCraftBackend({ ...config, mode }, { openLink: async () => link });
  return { backend, calls };
}

describe('the write folder PhotoCraft grants', () => {
  it('replaces the configured one once connected (the window applies its own setting)', async () => {
    const { backend } = backendWith((name) =>
      name === 'agent_folders' ? { read_folders: ['/art'], write_folder: '/art/out' } : {}
    );
    expect(backend.writeRoot).toBe('/home/you/Pictures/Editmamei');
    await backend.connect();
    expect(backend.writeRoot).toBe('/art/out');
    expect(backend.insideWriteRoot('/art/out/a.jpg')).toBe(true);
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
