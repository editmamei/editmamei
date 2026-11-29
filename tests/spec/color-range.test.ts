/**
 * Snippet-vs-spec test for the Color Range Lab fix (2026-06-04
 * Bundle 4). Pins the audit STEP 38 fix: emit LbCl (Lab Color) objects
 * with Lmnc/A/B doubles + a top-level colorModel integer, NOT the
 * pre-audit RGBC form.
 *
 * Spec: src/spec/ps27/selection/color-range.ts
 * Capture: JS-38-Color-Range.log
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { extractCalledTypeIDs, goBuild, goCoreBinaryAvailable } from './_helpers.ts';

describe.skipIf(!goCoreBinaryAvailable)('spec: selection/color-range', () => {
  let jsx: string;
  let ids: Set<string>;

  beforeAll(async () => {
    jsx = await goBuild('selectColorRange', {
      red: 200,
      green: 50,
      blue: 50,
      fuzziness: 60,
      selectionType: 'replace',
    });
    ids = extractCalledTypeIDs(jsx);
  });

  it('emits ClrR event + LbCl color class + Lmnc/A/B keys', () => {
    expect(ids.has('ClrR')).toBe(true);
    expect(ids.has('LbCl')).toBe(true);
    expect(ids.has('Lmnc')).toBe(true);
    expect(ids.has('A   ')).toBe(true);
    expect(ids.has('B   ')).toBe(true);
    expect(ids.has('Mnm ')).toBe(true);
    expect(ids.has('Mxm ')).toBe(true);
    expect(ids.has('Fzns')).toBe(true);
  });

  it('emits the colorModel integer that PS uses to pick the matching algorithm', () => {
    expect(ids.has('colorModel')).toBe(true);
    expect(jsx).toContain("putInteger(stringIDToTypeID('colorModel'), 0)");
  });

  it('rejects the legacy RGBC form', () => {
    expect(ids.has('RGBC')).toBe(false);
  });

  it('inlines the sRGB → Lab D65 conversion math (not a coerce-on-PS-side hope)', () => {
    expect(jsx).toContain('_srgbToLin');
    expect(jsx).toContain('_labF');
    expect(jsx).toContain('_rgbToLab');
  });

  it('samples a pixel layer, not the active adjustment layer, and restores it', () => {
    expect(jsx).toContain('var __samp = beginPixelSampling(doc)');
    expect(jsx.indexOf('var __samp = beginPixelSampling(doc)')).toBeLessThan(
      jsx.indexOf("executeAction(charIDToTypeID('ClrR')")
    );
    expect(jsx).toContain('endPixelSampling(doc, __samp)');
  });

  it('clears the existing selection before ClrR (Color Range only searches inside one)', () => {
    const clear = jsx.indexOf('clearSelectionForRange(doc);');
    expect(clear).toBeGreaterThan(-1);
    expect(clear).toBeLessThan(jsx.indexOf("executeAction(charIDToTypeID('ClrR')"));
  });

  it('restores the stashed selection on failure and reports selected from the real selection', () => {
    expect(jsx).toContain('abortRangeSelection(doc, savedCh)');
    expect(jsx).toContain('selected: __info.has_selection');
    expect(jsx).not.toContain('selected: true');
  });

  it('stashes the existing selection for replace too, so a failure cannot drop it', async () => {
    expect(jsx).toContain('var savedCh = saveSelectionToTempChannel(doc);');
    expect(jsx).not.toContain("selType === 'replace') ? null");
  });

  it('getSelectionInfo reports an empty selection as has_selection false', () => {
    expect(jsx).toContain('empty_selection: true');
    expect(jsx).toContain('if (anySel === 0)');
  });

  it('combineWithSavedSelection keeps the original selection when the new op matched nothing', () => {
    expect(jsx).toContain('if (!hasActiveSelection(doc))');
  });
});
