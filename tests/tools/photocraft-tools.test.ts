import { describe, it, expect } from 'vitest';
import { createPhotoCraftTools } from '@editmamei/tools/photocraft-tools.ts';
import { photoCraftConfigFromEnv } from '@editmamei/backends/photocraft/backend.ts';
import { callTool, assertToolShape, textOf } from '../fixtures/tool-helpers.ts';
import { fakePhotoCraft } from '../fixtures/photocraft-fake.ts';

function tools(opts: Parameters<typeof fakePhotoCraft>[0] = {}, allowed = true) {
  const pc = fakePhotoCraft(opts);
  return {
    ...pc,
    tools: createPhotoCraftTools(pc.backend, { executeScriptAllowed: () => allowed }),
  };
}

describe('photoCraftConfigFromEnv', () => {
  it('is off unless EDITMAMEI_PHOTOCRAFT is set', () => {
    expect(photoCraftConfigFromEnv({})).toBeNull();
    expect(photoCraftConfigFromEnv({ EDITMAMEI_PHOTOCRAFT: 'off' })).toBeNull();
    expect(
      photoCraftConfigFromEnv({
        EDITMAMEI_PHOTOCRAFT: 'headless',
        EDITMAMEI_PHOTOCRAFT_CLI: '/x/pc',
      })
    ).toMatchObject({ mode: 'headless', cli: '/x/pc' });
    expect(
      photoCraftConfigFromEnv({ EDITMAMEI_PHOTOCRAFT: '1', EDITMAMEI_PHOTOCRAFT_PORT: '47811' })
    ).toMatchObject({ mode: 'bridge', port: 47811 });
  });
});

describe("PhotoCraft's escape hatches", () => {
  it('are only the two raw tools, well-formed', () => {
    const { tools: t } = tools();
    assertToolShape(t);
    expect(t.map((d) => d.tool.name).sort()).toEqual(['pc_list_commands', 'pc_run_steps']);
  });

  it('pc_run_steps snapshots first and rolls back when a step fails', async () => {
    const { tools: t, commands } = tools({ batchFailsAt: 1 });
    const r = await callTool(t, 'pc_run_steps', {
      steps: [{ id: 'layer.newAdjustmentLayer.vibrance' }, { id: 'history.stepForward' }],
    });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/Rolled back/);
    expect(commands()).toEqual([
      'history.newSnapshot',
      'layer.newAdjustmentLayer.vibrance',
      'history.selectSnapshot',
      'history.deleteSnapshot',
      // The rollback's own History row, stepped back over too.
      'history.selectState',
    ]);
  });

  it('pc_run_steps deletes its snapshot once the steps succeed', async () => {
    const { tools: t, commands } = tools();
    const r = await callTool(t, 'pc_run_steps', {
      steps: [{ id: 'select.all' }, { id: 'select.inverse' }],
    });
    expect(r.isError).toBeFalsy();
    expect(commands()).toEqual([
      'history.newSnapshot',
      'select.all',
      'select.inverse',
      'history.deleteSnapshot',
    ]);
  });

  it('pc_run_steps refuses unknown, file, plug-in and preset-file commands before running anything', async () => {
    const { tools: t, log } = tools();
    const unknown = await callTool(t, 'pc_run_steps', { steps: [{ id: 'no.such.command' }] });
    expect(textOf(unknown)).toMatch(/no command no\.such\.command/);
    for (const id of ['file.close', 'plugin.install', 'plugin.run', 'style.presets.importAsl']) {
      const denied = await callTool(t, 'pc_run_steps', {
        steps: [{ id: 'filter.blur.gaussianBlur' }, { id }],
      });
      expect(textOf(denied), id).toMatch(/Not allowed in pc_run_steps/);
    }
    expect(log.some((l) => l.tool === 'command_batch' || l.tool === 'command_run')).toBe(false);
  });

  it('pc_run_steps refuses while the user has turned code off; listing still works', async () => {
    const { tools: t, log } = tools({}, false);
    const r = await callTool(t, 'pc_run_steps', { steps: [{ id: 'select.all' }] });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/turned off by the user/);
    expect(log).toEqual([]);
    expect((await callTool(t, 'pc_list_commands', {})).isError).toBeFalsy();
  });

  it('pc_list_commands hides what pc_run_steps refuses', async () => {
    const { tools: t } = tools();
    const r = await callTool(t, 'pc_list_commands', {});
    const ids = (r.structuredContent as { commands: { id: string }[] }).commands.map((c) => c.id);
    expect(ids.some((id) => id.startsWith('plugin.') || id.startsWith('file.'))).toBe(false);
    expect((await callTool(t, 'pc_list_commands', { id: 'plugin.run' })).isError).toBe(true);
  });
});
