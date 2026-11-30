/**
 * The magic wand samples a pixel layer, never an active adjustment layer, and
 * reports `selected` from the real selection.
 */

import { describe, it, expect } from 'vitest';
import { goBuild, goCoreBinaryAvailable } from './_helpers.ts';

describe.skipIf(!goCoreBinaryAvailable)('spec: selection/magic-wand sampling', () => {
  it('switches to a pixel layer for the click and restores the active layer', async () => {
    const jsx = await goBuild('magicWand', {
      x: 10,
      y: 20,
      tolerance: 32,
      contiguous: true,
      antiAlias: true,
      sampleAllLayers: false,
      selectionType: 'add',
    });
    expect(jsx).toContain('var __samp = beginPixelSampling(doc)');
    expect(jsx).toContain('endPixelSampling(doc, __samp)');
    expect(jsx).toContain('abortRangeSelection(doc, savedCh)');
    expect(jsx).toContain('selected: __info.has_selection');
  });
});
