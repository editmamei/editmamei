/** What a person set for their team, through a whole server: what `status` says of it, and where a call that names no editor goes. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSessionLogSandbox } from '../fixtures/session-log-sandbox.ts';

const fx = vi.hoisted(() => ({ home: '' }));
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, homedir: () => fx.home };
});

import { EditmameiServer } from '@editmamei/core/server.ts';
import type { ToolDefinition, ToolResult } from '@editmamei/core/tool-registry.ts';

useSessionLogSandbox();

fx.home = mkdtempSync(join(tmpdir(), 'editmamei-team-'));
afterAll(() => rmSync(fx.home, { recursive: true, force: true }));

const save = (settings: Record<string, unknown>) => {
  mkdirSync(join(fx.home, '.editmamei'), { recursive: true });
  writeFileSync(join(fx.home, '.editmamei', 'settings.json'), JSON.stringify(settings));
};

interface Inside {
  toolRegistry: { register(name: string, def: ToolDefinition): void };
  kernel: { callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> };
}

/** A server with Photoshop and GIMP loaded, and a layout tool of a module that says what it was called with. */
function server(editors: string[] = ['photoshop', 'gimp']) {
  const s = new EditmameiServer({
    editors: {
      registerPhotoshop: true,
      registerGimp: true,
      gimpInstall: null,
      gimpDetectionTimedOut: true,
    },
  }) as unknown as Inside;
  s.toolRegistry.register('make_graphic', {
    tool: {
      name: 'make_graphic',
      description: 'test tool',
      inputSchema: {
        type: 'object',
        properties: {
          op: { type: 'string' },
          ...(editors.length > 1 ? { editor: { type: 'string', enum: editors } } : {}),
        },
      },
    },
    handler: async (args) => ({
      content: [{ type: 'text', text: 'built' }],
      structuredContent: { got: args },
    }),
  });
  const built = async (args: Record<string, unknown> = {}) => {
    const r = await s.kernel.callTool('make_graphic', { op: 'build', ...args });
    return (r.structuredContent as { got: { editor?: string } }).got.editor;
  };
  return { s, built };
}

describe('the settings of the team, through a server', () => {
  beforeEach(() => save({}));

  it('start a design in the editor saved for designs, else in the one for photos, read at each call', async () => {
    const { built } = server();
    expect(await built()).toBeUndefined();
    save({ default_editor: 'gimp' });
    expect(await built()).toBe('gimp');
    save({ default_editor: 'gimp', team: { design_editor: 'photoshop' } });
    expect(await built()).toBe('photoshop');
    expect(await built({ editor: 'gimp' })).toBe('gimp');
  });

  it('never send a call to an editor the tool does not build in, or that is not loaded', async () => {
    save({ team: { design_editor: 'gimp' } });
    expect(await server(['photoshop', 'photocraft']).built()).toBeUndefined();
    expect(await server(['photoshop']).built()).toBeUndefined();
    save({ team: { design_editor: 'photocraft' } });
    vi.stubEnv('EDITMAMEI_PHOTOCRAFT', 'off');
    expect(await server(['photoshop', 'gimp', 'photocraft']).built()).toBeUndefined();
  });

  it('leave the editor alone on an engine that was started for one', async () => {
    save({ team: { design_editor: 'gimp' } });
    vi.stubEnv('EDITMAMEI_DEFAULT_EDITOR', 'photoshop');
    expect(await server().built()).toBeUndefined();
  });
});
