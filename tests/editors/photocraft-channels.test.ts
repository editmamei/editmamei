/**
 * apply_image, match_layer and actions in PhotoCraft against a fake PhotoCraft: the channel
 * blends and sources, the match's arithmetic (checked against GIMP's own numbers) and the clipped
 * Curves layer it makes, and recorded actions behind the allow-code switch and the raw denylist.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import {
  channelStats,
  matchCurvePoints,
  matchTransfer,
  ringAround,
} from '@editmamei/editors/photocraft/match.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { VerbError } from '@editmamei/verbs/types.ts';
import { fakePhotoCraft, type FakeAction } from '../fixtures/photocraft-fake.ts';

const allow = vi.hoisted(() => ({ code: true }));
vi.mock('@editmamei/core/settings.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@editmamei/core/settings.ts')>();
  return {
    ...actual,
    loadSettings: () => {
      const r = actual.loadSettings({ dir: mkdtempSync(join(tmpdir(), 'editmamei-pc-actions-')) });
      r.settings.automation.allow_execute_script = allow.code;
      return { ...r, created: false };
    },
  };
});

afterEach(() => {
  setPhotoCraft(undefined);
  allow.code = true;
});

const ctx = {
  doc: { editor: 'photocraft' as const, id: '0' },
  invoke: async (): Promise<never> => {
    throw new Error('no tools');
  },
  has: () => false,
};

function setup(opts: Parameters<typeof fakePhotoCraft>[0] = {}) {
  const fake = fakePhotoCraft({
    layers: [{ name: 'Pasted' }, { name: 'Group', children: [{ name: 'Inner' }] }],
    ...opts,
  });
  setPhotoCraft(fake.backend);
  const run = (name: string, op: string, args: Record<string, unknown>) =>
    photocraftAdapter.bindings[name]![op]!.run(args, ctx);
  const sent = (id: string) => fake.sent.filter((c) => c.id === id).map((c) => c.params);
  return { fake, run, sent };
}

async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof VerbError) return e.message;
    throw e;
  }
  return 'not refused';
}

describe('the match arithmetic', () => {
  it('moves mean and spread as GIMP does', () => {
    expect(matchTransfer(100, 30, 140, 45, 0.7)).toEqual({
      gain: 1.35,
      shift: 28,
      meanAfter: 128,
      sdAfter: 40.5,
    });
    expect(matchTransfer(100, 0.2, 140, 45, 1).gain).toBe(1);
    expect(matchTransfer(100, 10, 140, 100, 1).gain).toBe(2);
  });

  it('draws the same curve points as GIMP, helpers and all', () => {
    expect(matchCurvePoints(100, 1, 0)).toEqual([
      [0, 0],
      [255, 255],
    ]);
    expect(matchCurvePoints(120, 0.8, -10)).toEqual([
      [0, 14],
      [255, 218],
    ]);
    expect(matchCurvePoints(100, 1.35, 28)).toEqual([
      [0, 0],
      [5.19, 0],
      [16, 14.6],
      [32, 36.2],
      [48, 57.8],
      [64, 79.4],
      [80, 101],
      [96, 122.6],
      [112, 144.2],
      [128, 165.8],
      [144, 187.4],
      [160, 209],
      [176, 230.6],
      [194.07, 255],
      [255, 255],
    ]);
  });

  it('keeps a steep curve within PhotoCraft’s 19 points', () => {
    const p = matchCurvePoints(128, 0.5, 0);
    expect(p.length).toBeLessThanOrEqual(19);
    const steep = matchCurvePoints(128, 2, 0);
    expect(steep.length).toBeLessThanOrEqual(19);
    expect(steep.at(0)).toEqual([0, 0]);
  });

  it('measures a ring around the layer and the stats inside it', () => {
    const inside = new Uint8Array(25);
    inside[12] = 1;
    const ring = ringAround(inside, 5, 5, 1);
    expect(Array.from(ring).filter(Boolean)).toHaveLength(4);
    expect(Array.from(ringAround(inside, 5, 5, 1.5)).filter(Boolean)).toHaveLength(8);
    const img = { width: 2, height: 1, data: new Uint8Array([10, 200, 30, 255, 30, 0, 90, 255]) };
    expect(channelStats(img, () => true, 'red')).toEqual({ mean: 20, sd: 10, n: 2 });
    expect(channelStats(img, () => true, 'value').mean).toBe(145);
  });
});

describe('match_layer in PhotoCraft', () => {
  it('adds one Curves layer clipped to the layer, and replaces it on a second call', async () => {
    const { run, sent, fake } = setup();
    const r = await run('match_layer', 'default', { layer: 'Pasted', strength: 50 });
    const curves = sent('layer.newAdjustmentLayer.curves');
    expect(curves).toHaveLength(1);
    expect(curves[0]).toMatchObject({ name: 'Match (Pasted)', clipToPrevious: true });
    expect(Object.keys(curves[0]!).sort()).toEqual(
      ['blue', 'clipToPrevious', 'green', 'name', 'red'].sort()
    );
    expect(r.structuredContent).toMatchObject({
      layer: 'Pasted',
      curves_layer: 'Match (Pasted)',
      replaced: false,
      reference: 'surround',
      surround_px: 16,
    });
    // The working copy is gone.
    expect(fake.state.documents).toHaveLength(2);
    const again = await run('match_layer', 'default', { layer: 'Pasted', match: 'tone' });
    expect(again.structuredContent).toMatchObject({ replaced: true });
    expect(sent('layer.newAdjustmentLayer.curves').at(-1)).toHaveProperty('points');
    expect(sent('layer.delete')).toHaveLength(1);
  });

  it('refines the edge into a mask from the layer’s pixels', async () => {
    const { run, sent } = setup();
    await run('match_layer', 'default', {
      layer: 'Pasted',
      edge_contract_px: 2,
      edge_feather_px: 3,
    });
    expect(sent('select.modify.contract')[0]).toMatchObject({ radius: 2 });
    expect(sent('select.modify.feather')[0]).toMatchObject({ radius: 3 });
    expect(sent('layer.layerMask.revealSelection')).toHaveLength(1);
  });

  it('refuses a group and a live selection', async () => {
    expect(await refusal(setup().run('match_layer', 'default', { layer: 'Group' }))).toMatch(
      /group/
    );
    expect(
      await refusal(
        setup({ hasSelection: true }).run('match_layer', 'default', { layer: 'Pasted' })
      )
    ).toMatch(/select op=none/);
  });
});

describe('apply_image in PhotoCraft', () => {
  it('applies a channel to a copy of the layer, in PhotoCraft’s blend names', async () => {
    const { run, sent } = setup();
    const r = await run('apply_image', 'apply', {
      layer: 'Pasted',
      source: 'merged',
      channel: 'green',
      blend_mode: 'linear_dodge',
      opacity: 50,
    });
    expect(sent('layer.duplicate')[0]).toMatchObject({ name: 'Apply Image (Pasted)' });
    expect(sent('image.applyImage')[0]).toEqual({
      source: { layer: 'merged', channel: 'green' },
      blending: 'add',
      opacity: 50,
    });
    expect(r.structuredContent).toEqual({ layer: 'Apply Image (Pasted)' });
  });

  it('reads a saved selection by name, and checks that it exists', async () => {
    const { run, sent } = setup({ savedSelections: ['Edges'] });
    await run('apply_image', 'apply', {
      layer: 'Pasted',
      source: 'Inner',
      channel: 'saved',
      selection_name: 'Edges',
      blend_mode: 'soft_light',
      in_place: true,
    });
    expect(sent('layer.duplicate')).toHaveLength(0);
    expect(sent('image.applyImage')[0]).toMatchObject({
      source: { channel: { name: 'Edges' } },
      blending: 'softLight',
    });
    expect(
      await refusal(
        run('apply_image', 'apply', {
          channel: 'saved',
          selection_name: 'Sky',
          blend_mode: 'normal',
        })
      )
    ).toMatch(/No saved selection named "Sky"\. Saved: Edges/);
    expect(
      await refusal(
        run('apply_image', 'apply', {
          channel: 'red',
          selection_name: 'Edges',
          blend_mode: 'normal',
        })
      )
    ).toMatch(/goes with channel saved/);
  });

  it('calculations makes a named saved selection and refuses rgb', async () => {
    const { run, sent } = setup();
    expect(
      await refusal(run('apply_image', 'calculations', { channel: 'rgb', blend_mode: 'multiply' }))
    ).toMatch(/one channel of each source/);
    await run('apply_image', 'calculations', {
      channel: 'red',
      channel2: 'blue',
      blend_mode: 'difference',
      name: 'Edges',
    });
    expect(sent('image.calculations')[0]).toEqual({
      source1: { layer: 'merged', channel: 'red' },
      source2: { layer: 'merged', channel: 'blue' },
      blending: 'difference',
      result: 'newChannel',
      name: 'Edges',
    });
  });
});

describe('actions in PhotoCraft', () => {
  const inner: FakeAction = { name: 'Inner', set: 'Mine', steps: [['file.close', {}]] };
  const outer: FakeAction = {
    name: 'Outer',
    set: 'Mine',
    steps: [
      ['select.all', {}],
      ['actions.play', { action: 'Inner' }],
    ],
  };

  it('lists the sets with their actions', async () => {
    const r = await setup().run('actions', 'list', {});
    expect(r.structuredContent).toEqual({
      count: 1,
      sets: [{ name: 'Default Actions', actions: ['Vignette (selection)'] }],
    });
  });

  it('plays an action by set and name, as one call', async () => {
    const { run, sent } = setup();
    const r = await run('actions', 'play', {
      action_set_name: 'Default Actions',
      action_name: 'Vignette (selection)',
    });
    expect(sent('actions.play')).toEqual([{ action: 0 }]);
    expect(r.structuredContent).toMatchObject({ steps_run: 1 });
    expect(
      await refusal(
        run('actions', 'play', { action_set_name: 'Default Actions', action_name: 'X' })
      )
    ).toMatch(/No action "X" in "Default Actions"\. Its actions: Vignette \(selection\)/);
  });

  it('refuses an action that reaches a denied command, through the actions it plays', async () => {
    const { run, sent } = setup({ actions: [inner, outer] });
    expect(
      await refusal(run('actions', 'play', { action_set_name: 'Mine', action_name: 'Outer' }))
    ).toMatch(/file\.close/);
    expect(sent('actions.play')).toHaveLength(0);
  });

  it('checks every action a name could mean, not just the first of that name', async () => {
    const safe: FakeAction = {
      name: 'Export',
      set: 'A',
      steps: [['actions.play', { action: 1 }]],
    };
    const risky: FakeAction = { name: 'Export', set: 'B', steps: [['file.save', {}]] };
    const byIndex = setup({ actions: [safe, risky] });
    expect(
      await refusal(byIndex.run('actions', 'play', { action_set_name: 'A', action_name: 'Export' }))
    ).toMatch(/file\.save/);
    expect(byIndex.sent('actions.play')).toHaveLength(0);
    const byName = setup({
      actions: [{ ...safe, steps: [['actions.play', { action: 'Export' }]] }, risky],
    });
    expect(
      await refusal(byName.run('actions', 'play', { action_set_name: 'A', action_name: 'Export' }))
    ).toMatch(/file\.save/);
  });

  it('honours the allow-code switch', async () => {
    allow.code = false;
    const { run, sent } = setup();
    expect(
      await refusal(
        run('actions', 'play', {
          action_set_name: 'Default Actions',
          action_name: 'Vignette (selection)',
        })
      )
    ).toMatch(/allow_execute_script/);
    expect(sent('actions.play')).toHaveLength(0);
    // Listing only reads.
    await run('actions', 'list', {});
  });
});
