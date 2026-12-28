/**
 * The engine's own edit fields (`on`, `not_on`, `replace_last`) in the tool list and tool_guide:
 * each is there only where the connected editor can do what it asks.
 */
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { resolveEditorRegistration } from '@editmamei/backends/detect-editors.ts';
import { EditmameiServer } from '@editmamei/core/server.ts';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { useSessionLogSandbox } from '../fixtures/session-log-sandbox.ts';

vi.mock('@editmamei/edition.ts', () => ({ EDITION: 'community' }));

afterAll(() => {
  setPhotoCraft(undefined);
  vi.unstubAllEnvs();
});
useSessionLogSandbox();

type Editor = 'photoshop' | 'gimp' | 'photocraft';
interface Server {
  advertisedTools(): { name: string; inputSchema: { properties?: object } }[];
  kernel: { invokeTool(name: string, args: object): Promise<ToolResult> };
}

/** A session with this editor alone. */
function sessionFor(editor: Editor): Server {
  vi.stubEnv('EDITMAMEI_PHOTOCRAFT', editor === 'photocraft' ? 'headless' : 'off');
  setPhotoCraft(undefined);
  return new EditmameiServer({
    editors: resolveEditorRegistration({ gimp: null, timedOut: false }, editor),
  }) as unknown as Server;
}

const fields = (s: Server, verb: string) =>
  Object.keys(s.advertisedTools().find((t) => t.name === verb)!.inputSchema.properties ?? {});

const guide = async (s: Server, tool: string) =>
  JSON.stringify(await s.kernel.invokeTool('tool_guide', { tool }));

describe.each([
  // GIMP has no undo, so it cannot replace an edit.
  ['photoshop', true],
  ['photocraft', true],
  ['gimp', false],
] as const)('with %s alone', (editor, has) => {
  it(`replace_last is ${has ? '' : 'not '}listed, nor named by tool_guide otherwise`, async () => {
    const s = sessionFor(editor);
    for (const verb of ['add_adjustment', 'add_effect', 'crop']) {
      expect(fields(s, verb).includes('replace_last'), verb).toBe(has);
    }
    const said = await guide(s, 'add_adjustment');
    expect(said).toContain('exposure');
    expect(said.includes('replace_last')).toBe(has);
  });

  it('on and not_on are listed', () => {
    const s = sessionFor(editor);
    for (const verb of ['add_adjustment', 'add_effect', 'layer_mask']) {
      const listed = fields(s, verb);
      expect(listed.includes('on'), verb).toBe(true);
      expect(listed.includes('not_on'), verb).toBe(true);
    }
  });
});
