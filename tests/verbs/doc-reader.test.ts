/**
 * What the engine reads of a document before it puts a call right, from what the editors' own
 * inspect calls answer.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { DocReader } from '@editmamei/verbs/correct/read.ts';
import { engineCall } from './engine-call.ts';
import { fakePhotoCraft } from '../fixtures/photocraft-fake.ts';

afterEach(() => setPhotoCraft(undefined));

const answering = (answer: Record<string, unknown>) =>
  new DocReader(
    async () => answer,
    () => true
  );

describe('the selection', () => {
  const box = { x: 5, y: 6, width: 70, height: 20 };

  it('is read from what PhotoCraft answers', async () => {
    setPhotoCraft(fakePhotoCraft({ hasSelection: true, selected: [5, 6, 70, 20] }).backend);
    const ctx = {
      doc: { editor: 'photocraft' as const, id: '0' },
      invoke: async (): Promise<never> => {
        throw new Error('no tools');
      },
      has: () => false,
    };
    const read = new DocReader(
      async (verb, op, args) =>
        (await photocraftAdapter.bindings[verb]![op]!.run(args, ctx)).structuredContent,
      () => true
    );
    expect(await read.selection()).toEqual({ has: true, box });
  });

  it.each([
    ['a named box', { selection_bounds: box }],
    ['four numbers', { selection_bounds: [5, 6, 70, 20] }],
    ['its sides', { bounds: { left: 5, top: 6, right: 75, bottom: 26 } }],
  ])('is read from %s', async (_n, where) => {
    expect(await answering({ has_selection: true, ...where }).selection()).toEqual({
      has: true,
      box,
    });
  });

  it('has no box where the editor gives none', async () => {
    const none = answering({ has_selection: true, selection_bounds: null });
    expect(await none.selection()).toEqual({ has: true });
  });
});

it('softens an edge by the size of the selection, not of the photo, in PhotoCraft', async () => {
  const sized = async (selection_bounds: unknown) => {
    const photo = { 'inspect selection': { has_selection: true, selection_bounds } };
    const r = await engineCall(photocraftAdapter, 'modify_selection', { op: 'feather' }, { photo });
    return Number(r.main?.px);
  };
  const small = await sized({ x: 10, y: 10, width: 60, height: 40 });
  expect(small).toBeGreaterThan(0);
  expect(small).toBeLessThan(await sized(null));
});
