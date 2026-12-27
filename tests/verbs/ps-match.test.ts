/** match_layer in Photoshop: measured from two pictures of a duplicate, one clipped Curves layer. */
import { existsSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { computeMatch } from '@editmamei/editors/match-math.ts';
import { layerPixelsScript } from '@editmamei/verbs/families/core/photoshop.ts';
import {
  applyScript,
  LOOK_AT_LAYER,
  measureScript,
  photoshopMatch,
} from '@editmamei/verbs/families/adjust/ps-match.ts';
import { encodePng } from '@editmamei/verbs/reference/image.ts';
import type { BindContext } from '@editmamei/verbs/types.ts';
import { recorder } from './helpers.ts';

const W = 200;
const H = 100;

/** `inside` in a 60x40 box at 40, 30, `outside` around it. */
function picture(inside: number[], outside: number[]) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const at = x >= 40 && x < 100 && y >= 30 && y < 70 ? inside : outside;
      data.set(at, (y * W + x) * 4);
    }
  }
  return { width: W, height: H, data };
}
const LAYER = picture([60, 80, 100, 255], [0, 0, 0, 0]);
const SCENE = picture([10, 10, 10, 255], [160, 140, 120, 255]);

const LOOK = { id: 5, name: 'Car', box: [80, 60, 120, 80], width: 400, height: 200 };

/** Photoshop: it looks, draws the two pictures where the script says, and makes the layer. */
function photoshop(over: { look?: object; below?: boolean; clipped?: boolean } = {}) {
  const r = recorder();
  const files: string[] = [];
  const ctx: BindContext = {
    ...r.ctx({ editor: 'photoshop', id: '7' }),
    executeScript: async (body: string) => {
      r.scripts.push(body);
      if (body === LOOK_AT_LAYER) return { ...LOOK, ...over.look };
      if (body.includes('Editmamei match')) {
        if (over.below === false) return { below: false };
        files.push(...[...body.matchAll(/draw\(w,"([^"]+)"\)/g)].map((m) => m[1]!));
        writeFileSync(files[0]!, encodePng(LAYER, { alpha: true }));
        writeFileSync(files[1]!, encodePng(SCENE));
        return { below: true };
      }
      return { curves: 'Match (Car)', clipped: over.clipped ?? true, replaced: false };
    },
  };
  return { ...r, ctx, files };
}

describe('match_layer in Photoshop', () => {
  it('moves the layer toward the ring around it, and counts in the photo’s own pixels', async () => {
    const ps = photoshop();
    const r = await photoshopMatch.run({ layer: 'Car', strength: 50, surround_px: 20 }, ps.ctx);
    expect(r.structuredContent).toMatchObject({
      layer: 'Car',
      curves_layer: 'Match (Car)',
      replaced: false,
      reference: 'surround',
      surround_px: 20,
      // The pictures are half the photo's size.
      measured: { layer_pixels: 60 * 40 * 4 },
      channels: { red: { before: { mean: 60 }, after: { mean: 110 }, reference: { mean: 160 } } },
      edge: null,
    });
    expect(ps.files).toHaveLength(2);
    expect(ps.files.filter((f) => existsSync(f))).toEqual([]);
  });

  it('refuses what has no pixels to match before it draws anything', async () => {
    const ps = photoshop({ look: { no: 'Sky is a group.' } });
    await expect(photoshopMatch.run({ layer: 'Sky' }, ps.ctx)).rejects.toMatchObject({
      code: 'bad_input',
      message: 'Sky is a group.',
    });
    expect(ps.scripts).toHaveLength(1);
    await expect(
      photoshopMatch.run({ layer: 'Car' }, photoshop({ below: false }).ctx)
    ).rejects.toMatchObject({ code: 'bad_input' });
  });

  it('says so when the Curves layer was not clipped', async () => {
    await expect(
      photoshopMatch.run({ layer: 'Car' }, photoshop({ clipped: false }).ctx)
    ).rejects.toMatchObject({ code: 'edit_failed' });
  });

  it('closes its duplicates whatever happens, and never touches the photo’s own layers', () => {
    const s = measureScript('C:\\t\\a.png', 'C:\\t\\b.png');
    expect(s).toContain('"C:/t/a.png"');
    expect(s.match(/finally\{[a-z]\.close\(SaveOptions\.DONOTSAVECHANGES\)/g)).toHaveLength(2);
    expect(s.indexOf('.visible=')).toBeGreaterThan(s.indexOf("d0.duplicate('Editmamei match'"));
  });

  it('replaces the earlier match only once the new one is there', () => {
    const s = applyScript({ id: 5, name: 'Car' }, { value: [[0, 0]] }, { contract: 0, feather: 0 });
    expect(s.indexOf('old.remove()')).toBeGreaterThan(s.indexOf("c('Mk  ')"));
    expect(s).not.toContain('selection.contract');
    // A removed layer can't be compared any more.
    expect(s).not.toMatch(/old\.remove\(\);[^]*old!==null/);
  });
});

describe('a layer’s transparency with another selection', () => {
  it('goes by way of channels: Photoshop has no command that joins the two', () => {
    const edge = applyScript({ id: 5, name: 'Car' }, {}, { contract: 2, feather: 1 });
    expect(edge).toContain('SelectionType.INTERSECT');
    expect(edge).not.toContain('IntW');
    for (const [combine, how] of [
      ['add', 'EXTEND'],
      ['subtract', 'DIMINISH'],
      ['intersect', 'INTERSECT'],
    ] as const) {
      const s = layerPixelsScript('Car', combine);
      expect(s).toContain(`SelectionType.${how}`);
      expect(s).not.toMatch(/'(AddT|SbtF|IntW)'/);
    }
    expect(layerPixelsScript('Car', 'replace')).not.toContain('channels.add');
  });
});

describe('the measuring', () => {
  const ask = { reference: 'below', match: 'both', strength: 100 } as const;
  const box = [40, 30, 60, 40];

  it('takes no reference from where nothing shows', () => {
    const half = picture([200, 200, 200, 255], [0, 0, 0, 0]);
    const wide = [20, 30, 100, 40];
    const m = computeMatch(LAYER, half, ask, wide, 1);
    expect(m.channels.red!.reference.mean).toBe(200);
    expect(m.measured.reference_pixels).toBe(60 * 40);
  });

  it('says what to change when there is too little to measure', () => {
    const none = picture([0, 0, 0, 0], [0, 0, 0, 0]);
    expect(computeMatch(none, SCENE, ask, box, 1).problem).toMatch(/only 0 visible pixels/);
    expect(computeMatch(LAYER, none, ask, box, 1).problem).toMatch(/raise surround_px/);
  });
});
