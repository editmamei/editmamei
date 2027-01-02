/** history restore in PhotoCraft with no checkpoint named: the newest one made through Editmamei. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { VerbEngine } from '@editmamei/verbs/engine.ts';
import { CORE_VERBS } from '@editmamei/verbs/catalog.ts';
import { fakePhotoCraft } from '../fixtures/photocraft-fake.ts';

let pc: ReturnType<typeof fakePhotoCraft>;
let engine: VerbEngine;
beforeEach(() => {
  pc = fakePhotoCraft({ layers: [] });
  setPhotoCraft(pc.backend);
  engine = new VerbEngine({
    adapters: [photocraftAdapter],
    invoke: async (): Promise<never> => {
      throw new Error('no tools');
    },
    has: () => false,
  });
});
afterEach(() => setPhotoCraft(undefined));

const call = (verb: string, args: Record<string, unknown>) =>
  engine.call(
    CORE_VERBS.find((v) => v.name === verb)!,
    { document: 'pc:0', ...args }
  );
const checkpoint = async (document = 'pc:0') =>
  (await call('history', { op: 'checkpoint', document })).structuredContent?.checkpoint_id;
const restored = () =>
  pc.sent
    .filter((c) => c.id === 'history.selectSnapshot')
    .map((c) => `editmamei-${c.params.snapshot}`);

describe('history restore in PhotoCraft without checkpoint_id', () => {
  it('goes back to the newest checkpoint, and to the one before it once that is deleted', async () => {
    const first = await checkpoint();
    const second = await checkpoint();
    const listed = await call('inspect', { what: 'history' });
    expect(listed.structuredContent?.checkpoints).toEqual(
      [first, second].map((checkpoint_id) => ({ checkpoint_id, created_at: expect.any(String) }))
    );

    expect((await call('history', { op: 'restore' })).isError).toBeFalsy();
    expect(restored()).toEqual([second]);
    await call('history', { op: 'delete', checkpoint_id: second });
    await call('history', { op: 'restore' });
    expect(restored()).toEqual([second, first]);
  });

  it('is refused when this photo has none, also when another photo has one', async () => {
    await checkpoint('pc:1');
    const r = await call('history', { op: 'restore' });
    expect(r.isError).toBe(true);
    expect(JSON.stringify(r.content)).toContain('checkpoint_id');
    expect(restored()).toEqual([]);
    expect((await call('inspect', { what: 'history' })).structuredContent).not.toHaveProperty(
      'checkpoints'
    );
  });

  it('never takes the checkpoint of a photo that had this number before', async () => {
    await checkpoint();
    await call('close_photo', { document: 'pc:1' });
    expect((await call('history', { op: 'restore' })).isError).toBe(true);

    await checkpoint();
    // Closed by hand: the next photo takes its number.
    pc.state.documents = [{ ...pc.state.documents[0]!, name: 'next.jpg' }];
    expect((await call('history', { op: 'restore' })).isError).toBe(true);
    expect(restored()).toEqual([]);
  });
});
