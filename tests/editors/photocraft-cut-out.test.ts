/** The temporary copy place_image op=cut_out works in: never left open when it can't be finished. */
import { describe, expect, it } from 'vitest';
import type { PhotoCraftBackend } from '@editmamei/backends/photocraft/backend.ts';
import { mergedCopy } from '@editmamei/editors/photocraft/cut-out.ts';

/** A PhotoCraft with two photos open, where the command `fails` is refused. */
function open(fails?: string) {
  const documents = ['photo', 'other'];
  const ran: string[] = [];
  const pc = {
    editing: async () => undefined,
    session: async () => ({ documents: [...documents], active: documents.length - 1 }),
    command: async (id: string, params: Record<string, unknown>) => {
      ran.push(id);
      if (id === fails) throw new Error(`${id} was refused`);
      if (id === 'file.close') documents.splice(Number(params.document), 1);
      else if (ran.length === 1) documents.push('copy');
    },
  } as unknown as PhotoCraftBackend;
  return { pc, documents, ran };
}

describe('mergedCopy', () => {
  it('is a new document, with the same selection when asked for', async () => {
    const plain = open();
    expect(await mergedCopy(plain.pc, 0)).toBe(2);
    expect(plain.ran).toHaveLength(1);
    const selected = open();
    expect(await mergedCopy(selected.pc, 0, true)).toBe(2);
    expect(selected.ran[1]).toBe('select.loadSelection');
    expect(selected.documents).toEqual(['photo', 'other', 'copy']);
  });

  it('closes the copy, and no photo, when the selection does not come along', async () => {
    const { pc, documents } = open('select.loadSelection');
    await expect(mergedCopy(pc, 0, true)).rejects.toThrow('select.loadSelection was refused');
    expect(documents).toEqual(['photo', 'other']);
  });
});
