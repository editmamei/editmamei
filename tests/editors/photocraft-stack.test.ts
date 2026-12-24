/** Which layer a call works on in PhotoCraft, read off the layer tree. */
import { describe, expect, it } from 'vitest';
import type { FoundLayer } from '@editmamei/editors/photocraft/layers.ts';
import {
  adjustedBy,
  adjustmentsOn,
  clippedWith,
  editsOn,
  isBottom,
  overClipped,
  retouchCopyName,
  shownBy,
  withCopies,
  workLayer,
} from '@editmamei/editors/photocraft/stack.ts';

/**
 * A layer tree from its lines, top first. `^` clips the layer to the one below, `~` makes it an
 * adjustment, `-` hides it, `/` puts it inside the group named before it, and `[T]` makes it text.
 * Ids are the line numbers, from 1.
 */
function tree(...lines: string[]): FoundLayer[] {
  const out: FoundLayer[] = [];
  for (const [i, line] of lines.entries()) {
    const [, marks, group, name, text] = /^([\^~-]*)(?:(\w+)\/)?(.*?)( \[T\])?$/.exec(line)!;
    const parent = group ? out.find((l) => l.name === group)!.id : null;
    out.push({
      id: i + 1,
      name,
      parent,
      group: lines.some((l) => l.includes(`${name}/`)),
      visible: !marks!.includes('-'),
      clipped: marks!.includes('^'),
      kind: text ? 'Type' : marks!.includes('~') ? 'Adjustment' : 'Pixel',
      ...(marks!.includes('~') ? { adjustment: 'curves' } : {}),
      raw: {},
    } as unknown as FoundLayer);
  }
  return out;
}
const at = (all: FoundLayer[], id: number) => all.find((l) => l.id === id)!;

describe('the bottom layer', () => {
  it('has nothing below it, in the document and not only in its group', () => {
    const all = tree('Top', 'G', 'G/Inner', 'Photo');
    expect(all.map((l) => isBottom(all, l))).toEqual([false, false, false, true]);
  });
});

describe('the edits a layer has', () => {
  it.each([
    ['the layers clipped to it', ['Other', '^~two', '^Picture', '^~one', 'Photo', 'Sky'], 5, 2],
    ['none, with an adjustment of everything below over it', ['~all', 'Photo', 'Sky'], 2, 2],
    ['the adjustments right above the bottom layer', ['Logo', '~two', '~one', 'Photo'], 4, 2],
    ['none past another layer', ['~all', 'Logo', 'Photo'], 3, 3],
    // Clipped itself: the picture above is clipped to the same base.
    ['only its adjustments, when it is clipped', ['^~b', '^Second', '^~a', '^First', 'Base'], 4, 3],
    ['none, when another clipped picture is right above', ['^Second', '^First', 'Base'], 2, 2],
  ])('are %s', (_what, lines, of, top) => {
    const all = tree(...lines);
    expect(editsOn(all, at(all, of)).id).toBe(top);
  });

  it('stop at the group’s own layers', () => {
    const all = tree('~out', 'G', '^~G/in', 'G/Photo', 'Sky');
    expect(editsOn(all, at(all, 4)).id).toBe(3);
  });
});

describe('where an adjustment for one layer goes', () => {
  it.each([
    ['over its adjustments', ['Sky', '^~two', '^~one', 'Photo', 'Back'], 4, true, 2],
    ['under a picture clipped to it', ['^~a', '^Logo', '^~one', 'Photo', 'Back'], 4, true, 3],
    ['under one clipped to the bottom layer', ['~all', '^Logo', 'Photo'], 3, false, 3],
    ['over the bottom layer’s free adjustments', ['Logo', '~two', '~one', 'Photo'], 4, false, 2],
    ['under those, when it is to be clipped', ['~two', '^~one', 'Photo'], 3, true, 2],
  ])('%s', (_what, lines, of, clip, above) => {
    const all = tree(...(lines as string[]));
    expect(adjustmentsOn(all, at(all, of as number), clip as boolean).id).toBe(above);
  });
});

describe('what an adjustment on a clipped layer changes beside it', () => {
  it('is the pictures below it down to the base, and nothing for a layer that is not clipped', () => {
    const all = tree('^Second', '^~a', '^First', 'Base', 'Sky');
    const names = (id: number) => clippedWith(all, at(all, id)).map((l) => l.name);
    expect(names(1)).toEqual(['First', 'Base']);
    expect(names(3)).toEqual(['Base']);
    expect(names(4)).toEqual([]);
    expect(names(5)).toEqual([]);
  });
});

describe('the layer a new one goes over', () => {
  it('is the topmost clipped to it, or the layer itself', () => {
    const all = tree('Logo', '^~a', '^First', 'Base', 'Sky');
    expect(overClipped(all, at(all, 4)).id).toBe(2);
    expect(overClipped(all, at(all, 5)).id).toBe(5);
    expect(overClipped(all, at(all, 3)).id).toBe(2);
  });
});

describe('the layer an adjustment is for', () => {
  it('is the base it is clipped to, or the only picture below', () => {
    const all = tree('^~a', '^First', 'Base', 'Sky');
    expect(adjustedBy(all, at(all, 1))?.name).toBe('Base');
    const one = tree('~b', '~a', 'Photo');
    expect(adjustedBy(one, at(one, 1))?.name).toBe('Photo');
  });

  it('is none with several pictures below, a group, or inside one', () => {
    const several = tree('~a', 'Logo', 'Photo');
    expect(adjustedBy(several, at(several, 1))).toBeUndefined();
    const group = tree('~a', 'G', 'G/~in', 'G/Photo');
    expect(adjustedBy(group, at(group, 1))).toBeUndefined();
    expect(adjustedBy(group, at(group, 3))).toBeUndefined();
  });
});

describe('retouch copies', () => {
  const COPY = 'Photo (retouch)';
  it.each([
    ['its copy', [COPY, 'Photo', 'Sky'], 2, 1],
    ['the newest of two', ['Photo (retouch 2)', COPY, 'Photo', 'Sky'], 3, 1],
    ['the copy over its edits', [COPY, '^~a', 'Photo', 'Sky'], 3, 1],
    ['the copy among them, when it is clipped', [`^${COPY}`, '^~a', '^Photo', 'Base'], 3, 1],
    ['itself, with its copy hidden', [`-${COPY}`, 'Photo'], 2, 2],
    ['the older copy, with the newer hidden', ['-Photo (retouch 2)', COPY, 'Photo'], 3, 2],
    ['itself, under another layer’s copy', ['Sky (retouch)', 'Photo'], 2, 2],
    ['itself, with a layer between', [COPY, 'Logo', 'Photo'], 3, 3],
    // Two layers of one name: each has the copy right above it.
    ['the copy of the one asked for', [COPY, 'Photo', COPY, 'Photo'], 4, 3],
  ])('a layer shows by %s', (_what, lines, of, shows) => {
    const all = tree(...lines);
    expect(shownBy(all, at(all, of)).id).toBe(shows);
  });

  it('are listed with the layer, hidden ones too', () => {
    const all = tree('-Photo (retouch 2)', COPY, '^~a', 'Photo', 'Sky');
    expect(withCopies(all, at(all, 4)).map((l) => l.id)).toEqual([4, 2, 1]);
    expect(withCopies(all, at(all, 5)).map((l) => l.id)).toEqual([5]);
  });

  it('get a name no layer has', () => {
    const all = tree(COPY, 'Photo', 'Sky');
    expect(retouchCopyName(all, at(all, 2))).toBe('Photo (retouch 2)');
    expect(retouchCopyName(all, at(all, 1))).toBe('Photo (retouch 2)');
    expect(retouchCopyName(all, at(all, 3))).toBe('Sky (retouch)');
  });
});

describe('the layer a call that names none works on', () => {
  const all = tree('Logo', '~a', 'Title [T]', 'Photo');
  it('is the active one, or the nearest under an active adjustment', () => {
    expect(workLayer(all, 1)?.name).toBe('Logo');
    expect(workLayer(all, 2)?.name).toBe('Title');
    expect(workLayer(all, 3)?.name).toBe('Title');
  });

  it('passes over text to paint on', () => {
    expect(workLayer(all, 2, true)?.name).toBe('Photo');
    expect(workLayer(all, 3, true)?.name).toBe('Photo');
  });

  it('is one above when none is below, and none when there is no picture', () => {
    const low = tree('Logo', '~a');
    expect(workLayer(low, 2)?.name).toBe('Logo');
    const bare = tree('~a');
    expect(workLayer(bare, 1)).toBeUndefined();
  });
});
