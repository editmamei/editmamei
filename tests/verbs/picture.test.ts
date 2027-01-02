/** The picture an answer carries is decoded once, and everything that measures it shares that. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';

const decodes = vi.hoisted(() => ({ count: 0 }));
vi.mock('jpeg-js', async (original) => {
  const real = await original<typeof import('jpeg-js')>();
  const decode = (...a: Parameters<typeof real.decode>) => {
    decodes.count++;
    return real.decode(...a);
  };
  return { ...real, decode };
});

import { toneIn, toneOf } from '@editmamei/verbs/correct/tone.ts';
import { cellsIn, cellsOf } from '@editmamei/verbs/plan/cells.ts';
import { jpeg, PURPLE, YELLOW } from '../fixtures/color-fields.ts';

const shown = (data: string): ToolResult => ({
  content: [
    { type: 'text', text: 'Done.' },
    { type: 'image', data, mimeType: 'image/jpeg' },
  ],
});

describe('a picture that is measured twice', () => {
  const picture = jpeg(YELLOW, PURPLE);
  const other = jpeg(PURPLE, YELLOW);
  const [tone, cells] = [toneOf(picture), cellsOf(picture)];
  beforeEach(() => void (decodes.count = 0));

  it('is decoded once, and measures as it does by itself', () => {
    const result = shown(picture.toString('base64'));
    expect(tone).toBeDefined();
    expect(toneIn(result)).toEqual(tone);
    expect(cellsIn(result)).toEqual(cells);
    expect(decodes.count).toBe(1);
  });

  it('is not taken for the picture of another answer', () => {
    toneIn(shown(picture.toString('base64')));
    expect(cellsIn(shown(other.toString('base64')))).toEqual(cellsOf(other));
  });

  it('that can’t be read is tried once', () => {
    const result = shown('AAAA');
    expect(toneIn(result)).toBeUndefined();
    expect(cellsIn(result)).toBeUndefined();
    expect(decodes.count).toBe(1);
  });
});
