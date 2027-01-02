/**
 * close_photo in PhotoCraft, which numbers its photos by position: the ones after a closed photo
 * get new ids, and the answer has to say so, or the next call reaches another photo.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { PhotoCraftBackend } from '@editmamei/backends/photocraft/backend.ts';
import { closePhoto } from '@editmamei/editors/photocraft/close-photo.ts';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { CORE_VERBS } from '@editmamei/verbs/catalog.ts';
import { VerbEngine } from '@editmamei/verbs/engine.ts';
import { fakePhotoCraft } from '../fixtures/photocraft-fake.ts';

afterEach(() => setPhotoCraft(undefined));

describe('close_photo in PhotoCraft', () => {
  const verb = CORE_VERBS.find((v) => v.name === 'close_photo')!;
  const close = async (document: string) => {
    setPhotoCraft(fakePhotoCraft({ mode: 'headless' }).backend);
    const e = new VerbEngine({
      adapters: [photocraftAdapter],
      invoke: async (): Promise<never> => {
        throw new Error('no tools');
      },
      has: () => false,
    });
    const r = await e.call(verb, { document });
    return { r, text: (r.content ?? []).map((c) => (c.type === 'text' ? c.text : '')).join(' ') };
  };

  it('names the new id of every photo after the closed one', async () => {
    const { r, text } = await close('pc:0');
    expect(r.isError).toBeFalsy();
    expect(text).toContain('Closed photo.jpg.');
    expect(text).toContain('other.jpg is pc:0 now (was pc:1)');
    expect(r.structuredContent).toMatchObject({
      closed: true,
      // What a list of steps passes on from a step.
      note: 'Other photos have new ids: other.jpg is pc:0 now (was pc:1).',
      new_ids: [{ name: 'other.jpg', document: 'pc:0', was: 'pc:1' }],
    });
  });

  it('says nothing of ids when the last one is closed', async () => {
    const { r, text } = await close('pc:1');
    expect(text).toMatch(/Closed other\.jpg\.$/);
    expect(r.structuredContent).not.toHaveProperty('new_ids');
  });
});

describe('closePhoto', () => {
  /** Three photos; the list cannot be read after the close, or still holds the closed one. */
  const pc = (after: 'unread' | 'still there') => {
    const names = ['a.jpg', 'b.jpg', 'c.jpg'];
    let closed = false;
    return {
      editing: async () => ({ index: 0, name: 'a.jpg' }),
      requireCommands: () => undefined,
      forgetHistory: () => undefined,
      command: async () => {
        closed = true;
      },
      session: async () => {
        if (closed && after === 'unread') throw new Error('no answer');
        return { active: 0, documents: names.map((name, index) => ({ index, name })) };
      },
    } as unknown as PhotoCraftBackend;
  };

  it('does not guess the new ids when the list does not show them', async () => {
    for (const after of ['unread', 'still there'] as const) {
      expect(await closePhoto(pc(after), 0)).toEqual({ name: 'a.jpg', moved: 'unknown' });
    }
  });
});
