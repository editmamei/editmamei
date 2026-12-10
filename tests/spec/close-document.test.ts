/**
 * Close with save: the document is saved with dialogs off BEFORE the close, so a format that can't
 * hold the document (a layered PNG or JPEG) throws a refusal that leaves the document open,
 * instead of close(SAVECHANGES) opening a modal "Save changes?" prompt that blocks Photoshop.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { goBuild, goCoreBinaryAvailable } from './_helpers.ts';

describe.skipIf(!goCoreBinaryAvailable)('closeDocument save path', () => {
  let saving: string;
  let discarding: string;

  beforeAll(async () => {
    saving = await goBuild('closeDocument', { save: true });
    discarding = await goBuild('closeDocument', { save: false });
  });

  it('never closes with SAVECHANGES, which can open a modal prompt', () => {
    expect(saving).not.toContain('SaveOptions.SAVECHANGES');
    expect(discarding).not.toContain('SaveOptions.SAVECHANGES');
  });

  it('saves with dialogs off, then restores the dialog setting', () => {
    const off = saving.indexOf('app.displayDialogs = DialogModes.NO');
    const save = saving.indexOf('doc.save()');
    const restore = saving.indexOf('app.displayDialogs = prevDialogs');
    expect(off).toBeGreaterThan(-1);
    expect(save).toBeGreaterThan(off);
    expect(restore).toBeGreaterThan(save);
  });

  it('refuses before the close when the save fails, naming the reason and that the document stays open', () => {
    const refusal = saving.indexOf('Could not save');
    const close = saving.indexOf('doc.close(SaveOptions.DONOTSAVECHANGES)');
    expect(refusal).toBeGreaterThan(-1);
    expect(saving).toContain('keeps no layers');
    expect(saving).toContain('never saved');
    expect(saving).toContain('the document is still open');
    // The throw sits before the close, so a failed save never reaches it.
    expect(close).toBeGreaterThan(refusal);
  });

  it('does not save when save is false', () => {
    expect(discarding).toMatch(/if \(false\)/);
    expect(discarding).toContain('doc.close(SaveOptions.DONOTSAVECHANGES)');
  });
});
