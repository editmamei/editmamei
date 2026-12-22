/**
 * Verb calls on the PhotoCraft backend: calls made at once wait for each other, so each lands in
 * its own document, and a call that fails part way is stepped back to where it began.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { undo } from '@editmamei/editors/photocraft/history.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { fakePhotoCraft } from '../fixtures/photocraft-fake.ts';

afterEach(() => setPhotoCraft(undefined));

const ctxFor = (id: string) => ({
  doc: { editor: 'photocraft' as const, id },
  invoke: async (): Promise<never> => {
    throw new Error('no tools');
  },
  has: () => false,
});

describe('PhotoCraft verb calls', () => {
  it('runs calls made at once one after the other, each in its own document', async () => {
    const fake = fakePhotoCraft({ layers: [{ name: 'Logo' }] });
    setPhotoCraft(fake.backend);
    const b = photocraftAdapter.bindings;
    await Promise.all([
      b.add_adjustment!.vibrance!.run({ type: 'vibrance', vibrance: 20 }, ctxFor('1')),
      b.inspect!.document!.run({ what: 'document' }, ctxFor('0')),
      b.add_adjustment!.exposure!.run({ type: 'exposure', exposure: 0.5 }, ctxFor('0')),
    ]);
    const made = fake.ranOn.filter((c) => c.id.startsWith('layer.newAdjustmentLayer.'));
    expect(made).toEqual([
      { id: 'layer.newAdjustmentLayer.vibrance', document: 1 },
      { id: 'layer.newAdjustmentLayer.exposure', document: 0 },
    ]);
  });

  it("reads one document's names without moving a call at work in another", async () => {
    const fake = fakePhotoCraft({ layers: [{ name: 'Logo' }] });
    setPhotoCraft(fake.backend);
    const pc = fake.backend;
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    const edit = pc.verbCall(async () => {
      await pc.editing(0);
      await pc.run('First', [{ id: 'select.all', params: {} }]);
      await held;
      await pc.run('Second', [{ id: 'select.inverse', params: {} }]);
    });
    const names = photocraftAdapter.documentNames!({ editor: 'photocraft', id: '1' }, ctxFor('1'));
    await new Promise((r) => setTimeout(r, 20));
    release();
    await edit;
    expect((await names).layers).toContain('Logo');
    const made = fake.ranOn.filter((c) => c.id.startsWith('select.'));
    expect(made).toEqual([
      { id: 'select.all', document: 0 },
      { id: 'select.inverse', document: 0 },
    ]);
  });

  it('steps a call that fails part way back to where it began', async () => {
    const fake = fakePhotoCraft({ batchFailsAt: 1 });
    setPhotoCraft(fake.backend);
    const pc = fake.backend;
    await pc.verbCall(async () => {
      await pc.editing(0);
      await pc.run('First', [{ id: 'select.all', params: {} }]);
    });
    const before = await pc.readHistory();
    await expect(
      pc.verbCall(async () => {
        await pc.run('Second', [{ id: 'select.inverse', params: {} }]);
        await pc.run('Third', [
          { id: 'layer.newAdjustmentLayer.vibrance', params: {} },
          { id: 'select.deselect', params: {} },
        ]);
      })
    ).rejects.toThrow(/Rolled back/);
    expect((await pc.readHistory()).names).toEqual(before.names);
    // Undo still takes back exactly the call before the failed one.
    await undo(pc, 0);
    expect((await pc.readHistory()).names).toEqual(['Open']);
  });
});
