/**
 * PhotoCraft's typed functions (src/editors/photocraft) against a fake PhotoCraft: the guards the
 * old pc_* tools held now live here, and must hold for every verb that runs PhotoCraft directly.
 */
import { afterEach, describe, it, expect } from 'vitest';
import { addAdjustment } from '@editmamei/editors/photocraft/add-adjustment.ts';
import { exportPhoto } from '@editmamei/editors/photocraft/export-photo.ts';
import { selectClassical, selectWith } from '@editmamei/editors/photocraft/select.ts';
import { select as selectSteps } from '@editmamei/editors/photocraft/steps.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import {
  asVerbError,
  photoCraftPresent,
  setPhotoCraft,
} from '@editmamei/editors/photocraft/connection.ts';
import { PhotoCraftError } from '@editmamei/backends/photocraft/backend.ts';
import { VerbError } from '@editmamei/verbs/types.ts';
import { fakePhotoCraft } from '../fixtures/photocraft-fake.ts';

afterEach(() => setPhotoCraft(undefined));

describe('PhotoCraft connection', () => {
  it('is present only once the module has set it', () => {
    expect(photoCraftPresent()).toBe(false);
    setPhotoCraft(fakePhotoCraft().backend);
    expect(photoCraftPresent()).toBe(true);
  });

  it("maps PhotoCraft's failures onto the verb layer's codes", () => {
    const e = asVerbError(new PhotoCraftError('gone', 'not_connected'));
    expect(e).toBeInstanceOf(VerbError);
    expect((e as VerbError).code).toBe('editor_unavailable');
    expect((asVerbError(new PhotoCraftError('x', 'contract')) as VerbError).code).toBe(
      'not_on_this_host'
    );
  });

  it('ping reports commands the running PhotoCraft lacks', async () => {
    setPhotoCraft(fakePhotoCraft({ missing: ['layer.newAdjustmentLayer.curves'] }).backend);
    const r = await photocraftAdapter.ping!();
    expect(r.structuredContent).toMatchObject({
      version: 'photocraft test',
      degraded: ['command layer.newAdjustmentLayer.curves'],
    });
  });
});

describe('selectWith', () => {
  const range = selectSteps.colorRange({ select: 'sampledColors', color: '#5a8a3a' });

  it('clears a live selection before a replacing Color Range, which reads only inside one', async () => {
    const { backend, commands } = fakePhotoCraft({ hasSelection: true });
    await selectWith(backend, 0, 'color range', range);
    expect(commands()).toEqual([
      'history.newSnapshot',
      'select.deselect',
      'select.colorRange',
      'history.deleteSnapshot',
    ]);
  });

  it('keeps the selection when Color Range adds to it, and needs no clearing without one', async () => {
    const add = fakePhotoCraft({ hasSelection: true });
    await selectWith(
      add.backend,
      0,
      'color range',
      selectSteps.colorRange({ select: 'shadows', mode: 'add' })
    );
    expect(add.commands()).toEqual(['select.colorRange']);
    const none = fakePhotoCraft({ hasSelection: false });
    await selectWith(none.backend, 0, 'color range', range);
    expect(none.commands()).toEqual(['select.colorRange']);
  });
});

describe('addAdjustment', () => {
  it('refuses an adjustment whose command the running PhotoCraft lacks', async () => {
    const { backend, commands } = fakePhotoCraft({ missing: ['layer.newAdjustmentLayer.curves'] });
    await backend.connect();
    await expect(
      addAdjustment(backend, 0, { kind: 'curves', settings: {}, mask: 'none' })
    ).rejects.toThrow(/no layer\.newAdjustmentLayer\.curves/);
    expect(commands()).toEqual([]);
  });

  it('refuses a selection mask with nothing selected, instead of covering the whole image', async () => {
    const { backend, commands } = fakePhotoCraft({ hasSelection: false });
    await expect(
      addAdjustment(backend, 0, { kind: 'levels', settings: { gamma: 0.8 }, mask: 'selection' })
    ).rejects.toThrow(/nothing is selected/);
    expect(commands()).toEqual([]);
  });

  it('covers the image despite a live selection, which stays, as one unit', async () => {
    const { backend, commands, state } = fakePhotoCraft({ hasSelection: true });
    const r = await addAdjustment(backend, 0, {
      kind: 'vibrance',
      settings: { vibrance: 20 },
      opacity: 0.5,
      mask: 'none',
    });
    expect(r).toMatchObject({ layerId: 2, masked: false });
    const ids = commands();
    expect(ids[0]).toBe('history.newSnapshot');
    expect(ids).toContain('history.deleteSnapshot');
    const at = (id: string) => ids.indexOf(id);
    expect(at('select.deselect')).toBeGreaterThan(at('channel.new'));
    expect(at('layer.newAdjustmentLayer.vibrance')).toBeGreaterThan(at('select.deselect'));
    expect(at('select.loadSelection')).toBeGreaterThan(at('layer.newAdjustmentLayer.vibrance'));
    // The channel that held the selection is gone, and so is the mask that hides nothing.
    expect(state).toMatchObject({ hasSelection: true, alpha: [] });
    expect(state.layers.find((l) => l.kind === 'Adjustment')).toMatchObject({ hasMask: false });
  });

  it('masks to a live selection, which stays', async () => {
    const { backend, commands, state } = fakePhotoCraft({ hasSelection: true });
    const r = await addAdjustment(backend, 0, {
      kind: 'exposure',
      settings: { exposure: 0.3 },
      mask: 'selection',
    });
    expect(r.masked).toBe(true);
    expect(commands()).not.toContain('select.deselect');
    expect(state).toMatchObject({ hasSelection: true, alpha: [] });
    expect(state.layers.find((l) => l.kind === 'Adjustment')).toMatchObject({ hasMask: true });
  });

  it("refuses to act while a dialog is open in the person's window", async () => {
    const { backend, commands } = fakePhotoCraft({ dialogs: [{ id: '9', key: 'discard' }] });
    await expect(
      addAdjustment(backend, 0, { kind: 'vibrance', settings: {}, mask: 'none' })
    ).rejects.toThrow(/dialog is open/);
    expect(commands()).toEqual([]);
  });
});

describe('selectClassical', () => {
  it('refuses an empty result rather than leaving nothing selected silently', async () => {
    const { backend, commands } = fakePhotoCraft({ classical: { selected: false, coverage: 0 } });
    await expect(selectClassical(backend, 0, 'sky')).rejects.toThrow(/found nothing/);
    expect(commands()).toEqual(['select.sky']);
  });

  it('feathers and inverts after the selection is known to be there', async () => {
    const { backend, sent } = fakePhotoCraft();
    const r = await selectClassical(backend, 0, 'subject', {
      combine: 'add',
      featherPx: 2,
      invert: true,
    });
    expect(r).toMatchObject({ hasSelection: true, coverage: 0.25 });
    expect(sent.map((s) => [s.id, s.params])).toEqual([
      ['select.subject', { mode: 'add' }],
      ['history.newSnapshot', { name: 'Before Refine subject' }],
      ['select.modify.feather', { radius: 2 }],
      ['select.inverse', {}],
      ['history.deleteSnapshot', { snapshot: 7 }],
    ]);
  });
});

describe('exportPhoto', () => {
  it('refuses a path outside the output folder', async () => {
    const { backend, log } = fakePhotoCraft();
    await expect(exportPhoto(backend, 0, '../../outside.jpg')).rejects.toThrow(/output folder/);
    expect(log.some((l) => l.tool === 'doc_export' || l.tool === 'doc_save')).toBe(false);
  });

  it('saves a layered format, and exports anything else flattened', async () => {
    const { backend, log } = fakePhotoCraft({ mode: 'headless' });
    await exportPhoto(backend, 0, 'out/a.psd');
    await exportPhoto(backend, 0, 'out/a.jpg', 80);
    const writes = log.filter((l) => l.tool === 'doc_save' || l.tool === 'doc_export');
    expect(writes.map((l) => l.tool)).toEqual(['doc_save', 'doc_export']);
    expect(writes[1].args.quality).toBe(80);
  });
});

describe('history by verb calls', () => {
  const ctx = {
    doc: { editor: 'photocraft' as const, id: '0' },
    invoke: async (): Promise<never> => {
      throw new Error('no tools');
    },
    has: () => false,
  };
  const verb = (name: string, op: string, args: Record<string, unknown>) =>
    photocraftAdapter.bindings[name]![op]!.run({ op, ...args }, ctx);
  const rows = (fake: ReturnType<typeof fakePhotoCraft>) =>
    fake.state.history.slice(0, fake.state.current + 1);

  it('undoes a call of several runs in one step, and redoes back to where each call ended', async () => {
    const fake = fakePhotoCraft({ layers: [{ name: 'Outer', children: [{ name: 'In' }] }] });
    setPhotoCraft(fake.backend);
    await verb('layer', 'create', { name: 'A' });
    const afterA = rows(fake).length;
    // Grouping into another group is two runs (make the group, then move it): one call.
    await verb('layer', 'create', { name: 'B' });
    const runs = fake.commands().length;
    await verb('layer', 'group', { layers: ['B'], name: 'G2', group: 'Outer' });
    expect(fake.commands().slice(runs)).toContain('layer.moveTo');
    const end = rows(fake).length;
    await verb('history', 'undo', { steps: 2 });
    expect(rows(fake).length).toBe(afterA);
    const rest = await verb('history', 'undo', { steps: 9 });
    expect(JSON.stringify(rest)).toContain('9 were asked for; that was all there was.');
    await verb('history', 'redo', {});
    await verb('history', 'redo', {});
    expect(rows(fake).at(-1)).toBe('layer.new.layer');
    await verb('history', 'redo', {});
    expect(rows(fake).length).toBe(end);
    await expect(verb('history', 'redo', {})).rejects.toThrow(/Nothing to redo/);
  });

  it('names the layer it copies a selection to, inside the group asked for, as one step', async () => {
    const fake = fakePhotoCraft({
      hasSelection: true,
      layers: [{ name: 'Outer', children: [{ name: 'In' }] }, { name: 'Photo' }],
    });
    setPhotoCraft(fake.backend);
    const before = rows(fake).length;
    const r = await verb('layer', 'copy_selection', {
      layer: 'Photo',
      name: 'Bottle',
      group: 'Outer',
    });
    expect(r.structuredContent?.layer).toBe('Bottle');
    expect(fake.commands()).toContain('layer.moveTo');
    await verb('history', 'undo', {});
    expect(rows(fake).length).toBe(before);
  });

  it('copies no selection from a group', async () => {
    const fake = fakePhotoCraft({
      hasSelection: true,
      layers: [{ name: 'Outer', children: [{ name: 'In' }] }, { name: 'Photo' }],
    });
    setPhotoCraft(fake.backend);
    await expect(verb('layer', 'copy_selection', { layer: 'Outer' })).rejects.toThrow(
      'Outer is a group: name one of its layers in layer. Nothing was changed.'
    );
    expect(fake.commands()).not.toContain('layer.new.layerViaCopy');
  });

  it('forgets redo after a new edit, and refuses when History has shifted', async () => {
    const fake = fakePhotoCraft();
    setPhotoCraft(fake.backend);
    await verb('layer', 'create', { name: 'A' });
    await verb('history', 'undo', {});
    await verb('layer', 'create', { name: 'B' });
    await expect(verb('history', 'redo', {})).rejects.toThrow(/Nothing to redo/);
    // Rows changed by hand since the last call: undo would take back someone else's work.
    fake.state.history = fake.state.history.map((r) => `${r}*`);
    await expect(verb('history', 'undo', {})).rejects.toThrow(/History has changed/);
  });

  it('still undoes whole calls once History is full and PhotoCraft drops its oldest rows', async () => {
    const fake = fakePhotoCraft();
    setPhotoCraft(fake.backend);
    fake.state.history = ['Open', ...Array.from({ length: 50 }, (_, i) => `Row ${i + 1}`)];
    fake.state.current = 50;
    await verb('layer', 'create', { name: 'A' });
    await verb('layer', 'create', { name: 'B' });
    expect(rows(fake)).toHaveLength(51);
    expect(rows(fake)[0]).toBe('Row 2');
    await verb('history', 'undo', { steps: 2 });
    expect(rows(fake).at(-1)).toBe('Row 50');
    await verb('history', 'redo', {});
    expect(rows(fake)).toHaveLength(50);
    expect(rows(fake).at(-1)).toBe('layer.new.layer');
  });

  it("refuses, not guesses, when a full History's same-named rows hide what the last call added", async () => {
    const fake = fakePhotoCraft();
    setPhotoCraft(fake.backend);
    fake.state.history = Array.from({ length: 51 }, () => 'layer.new.layer');
    fake.state.current = 50;
    await verb('layer', 'create', { name: 'A' });
    await expect(verb('history', 'undo', {})).rejects.toThrow(/rows with the same names/);
    expect(fake.commands()).not.toContain('history.selectState');
  });

  it('checkpoints are editmamei-<n>, and restoring one is an undoable step', async () => {
    const fake = fakePhotoCraft();
    setPhotoCraft(fake.backend);
    const r = await verb('history', 'checkpoint', {});
    const id = (r.structuredContent as { checkpoint_id: string }).checkpoint_id;
    expect(id).toMatch(/^editmamei-\d+$/);
    await verb('history', 'restore', { checkpoint_id: id });
    expect(fake.commands()).toContain('history.selectSnapshot');
    await verb('history', 'undo', {});
    await expect(verb('history', 'restore', { checkpoint_id: '3' })).rejects.toThrow(
      /not a PhotoCraft checkpoint/
    );
  });
});
