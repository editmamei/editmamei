/**
 * PhotoCraft's typed functions (src/editors/photocraft) against a fake PhotoCraft: the guards the
 * old pc_* tools held now live here, and must hold for every verb that runs PhotoCraft directly.
 */
import { afterEach, describe, it, expect } from 'vitest';
import { addAdjustment } from '@editmamei/editors/photocraft/add-adjustment.ts';
import { exportPhoto } from '@editmamei/editors/photocraft/export-photo.ts';
import { selectClassical } from '@editmamei/editors/photocraft/select.ts';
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

  it('clears a live selection first when the layer is to cover the image, as one unit', async () => {
    const { backend, commands } = fakePhotoCraft({ hasSelection: true });
    const r = await addAdjustment(backend, 0, {
      kind: 'vibrance',
      settings: { vibrance: 20 },
      opacity: 0.5,
      mask: 'none',
    });
    expect(r).toMatchObject({ layerId: 2, masked: false });
    expect(commands()).toEqual([
      'history.newSnapshot',
      'select.deselect',
      'layer.newAdjustmentLayer.vibrance',
      'history.deleteSnapshot',
    ]);
  });

  it('masks to a live selection with one command', async () => {
    const { backend, commands } = fakePhotoCraft({ hasSelection: true });
    const r = await addAdjustment(backend, 0, {
      kind: 'exposure',
      settings: { exposure: 0.3 },
      mask: 'selection',
    });
    expect(r.masked).toBe(true);
    expect(commands()).toEqual(['layer.newAdjustmentLayer.exposure']);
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
