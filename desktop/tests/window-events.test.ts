import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const listen = vi.fn(async () => () => {});
vi.mock('@tauri-apps/api/event', () => ({ listen }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({ getCurrentWebviewWindow: () => ({ label: 'markup-abc' }) }));

describe('listenHere', () => {
  it('listens for events sent to this window only', async () => {
    const { listenHere } = await import('../src/lib/window-events');
    const cb = () => {};
    await listenHere('engine://line', cb);
    expect(listen).toHaveBeenCalledWith('engine://line', cb, { target: { kind: 'WebviewWindow', label: 'markup-abc' } });
  });
});

describe('every window event listener', () => {
  it('goes through listenHere, never the any-target listen()', () => {
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(resolve(dir, e.name)) : /\.(ts|svelte)$/.test(e.name) ? [resolve(dir, e.name)] : []));
    for (const f of walk(resolve(__dirname, '../src'))) {
      if (f.endsWith('window-events.ts')) continue;
      expect(readFileSync(f, 'utf8'), f).not.toMatch(/from '@tauri-apps\/api\/event'/);
    }
  });
});
