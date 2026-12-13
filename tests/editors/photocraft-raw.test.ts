/**
 * PhotoCraft's raw engine commands against a fake PhotoCraft: one unit with rollback, the denylist checked before anything runs, and the
 * lookup that hides what may not run. Also the switch that turns PhotoCraft on.
 */
import { describe, expect, it } from 'vitest';
import { photoCraftConfigFromEnv } from '@editmamei/backends/photocraft/backend.ts';
import { findRawCommands, runRawSteps } from '@editmamei/editors/photocraft/raw.ts';
import { fakePhotoCraft } from '../fixtures/photocraft-fake.ts';

async function failure(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  return 'did not fail';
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

describe('runRawSteps', () => {
  it('runs steps as one unit on the document, and deletes its snapshot', async () => {
    const fake = fakePhotoCraft();
    const r = await runRawSteps(fake.backend, 1, [{ id: 'select.all' }, { id: 'select.inverse' }]);
    expect(r).toMatchObject({ document: 1, name: 'other.jpg' });
    expect(fake.commands()).toEqual([
      'history.newSnapshot',
      'select.all',
      'select.inverse',
      'history.deleteSnapshot',
    ]);
  });

  it('rolls back when a step fails, leaving the History as it was', async () => {
    const fake = fakePhotoCraft({ batchFailsAt: 1 });
    expect(
      await failure(
        runRawSteps(fake.backend, 0, [
          { id: 'layer.newAdjustmentLayer.vibrance' },
          { id: 'history.stepForward' },
        ])
      )
    ).toMatch(/Rolled back/);
    expect((await fake.backend.readHistory()).names).toEqual(['Open']);
  });

  it('refuses unknown, file, plug-in and preset-file commands before running anything', async () => {
    const fake = fakePhotoCraft();
    expect(await failure(runRawSteps(fake.backend, 0, [{ id: 'no.such.command' }]))).toMatch(
      /no command no\.such\.command/
    );
    for (const id of ['file.close', 'plugin.install', 'plugin.run', 'style.presets.importAsl']) {
      expect(
        await failure(runRawSteps(fake.backend, 0, [{ id: 'filter.blur.gaussianBlur' }, { id }])),
        id
      ).toMatch(/does not run/);
    }
    expect(await failure(runRawSteps(fake.backend, 0, []))).toMatch(/empty/);
    expect(await failure(runRawSteps(fake.backend, 0, [{ params: {} }]))).toMatch(/no id/);
    for (const params of [[], 'radius 5', null]) {
      expect(
        await failure(runRawSteps(fake.backend, 0, [{ id: 'filter.blur.gaussianBlur', params }])),
        String(params)
      ).toMatch(/not an object/);
    }
    const tooMany = Array.from({ length: 51 }, () => ({ id: 'select.all' }));
    expect(await failure(runRawSteps(fake.backend, 0, tooMany))).toMatch(/at most 50/);
    expect(fake.log.some((l) => l.tool === 'command_batch' || l.tool === 'command_run')).toBe(
      false
    );
  });
});

describe('findRawCommands', () => {
  it('hides what may not run, and gives one command’s parameters by its id', async () => {
    const fake = fakePhotoCraft();
    const found = await findRawCommands(fake.backend, 'a');
    expect(found.exact).toBe(false);
    expect(found.commands.some((c) => /^(plugin|file)\./.test(c.id))).toBe(false);
    const one = await findRawCommands(fake.backend, 'select.all');
    expect(one).toMatchObject({ exact: true, commands: [{ id: 'select.all' }] });
    expect(await failure(findRawCommands(fake.backend, 'plugin.run'))).toMatch(/does not run/);
  });
});
