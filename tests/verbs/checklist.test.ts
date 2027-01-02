/**
 * The checklist of an edit, and its check. Held on made pictures of flat color fields, through a
 * made-up editor whose photo each test changes.
 */
import { encode } from 'jpeg-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import {
  castBetween,
  cellsOf,
  changeIn,
  croppedTo,
  hueWord,
  labOf,
  type Cells,
} from '@editmamei/verbs/plan/cells.ts';
import {
  CHECKLIST_FIELD,
  forEmptyPage,
  placesOfPreview,
  readChecklist,
  wishOf,
  type Point,
} from '@editmamei/verbs/plan/checklist.ts';
import { judge, pageFaults, told } from '@editmamei/verbs/plan/critic.ts';
import { PlanKeeper, sameList, type Kept } from '@editmamei/verbs/plan/keeper.ts';
import { planEdit } from '@editmamei/verbs/plan/plan-edit.ts';
import { generalPlan } from '@editmamei/verbs/general-plan.ts';
import { PLAN_EDIT_DESCRIPTION } from '@editmamei/verbs/pro-schemas.ts';
import { VerbEngine } from '@editmamei/verbs/engine.ts';
import type { EditorAdapter } from '@editmamei/verbs/types.ts';
import { cells, GRAY, jpeg, PURPLE, WHITE, YELLOW, type Rgb } from '../fixtures/color-fields.ts';
import { verbNamed, type Args } from './probe.ts';

const textOf = (r: ToolResult): string =>
  (r.content ?? []).map((c) => (c.type === 'text' ? c.text : '')).join('\n');

describe('a photo as cells', () => {
  it('reads colors, and nothing from what is no picture', () => {
    expect(labOf(255, 255, 255)[0]).toBeCloseTo(100, 0);
    expect(Math.hypot(...labOf(120, 120, 120).slice(1))).toBeLessThan(0.1);
    expect(labOf(255, 0, 0)[1]).toBeGreaterThan(70);
    expect(cellsOf(Buffer.from('AAAA', 'base64'))).toBeUndefined();
    const c = cells(GRAY);
    expect(Math.max(c.width, c.height)).toBe(96);
  });

  it('names colors as people do', () => {
    expect(hueWord(0, 20)).toBe('yellow');
    expect(hueWord(0, -20)).toBe('blue');
    expect(hueWord(7, -17)).toBe('purple');
    expect(hueWord(-9, 32)).toBe('yellow');
    expect(hueWord(-20, 2)).toBe('green');
    expect(hueWord(20, 1)).toBe('red');
  });

  it.each<[string, Rgb]>([
    ['red', [255, 0, 0]],
    ['red', [150, 20, 20]],
    ['red', [220, 60, 30]],
    ['orange', [255, 100, 0]],
    ['orange', [255, 140, 0]],
    ['yellow', [255, 200, 0]],
    ['yellow', [255, 230, 0]],
    ['green', [0, 160, 60]],
    ['cyan', [0, 190, 210]],
    ['blue', [0, 0, 255]],
    ['blue', [30, 60, 200]],
    ['blue', [20, 30, 90]],
    ['purple', [120, 40, 200]],
    ['purple', [128, 0, 128]],
    ['pink', [255, 105, 180]],
    // Slight ones, where the eye puts the same place on the axes under another name.
    ['orange', [225, 170, 140]],
    ['yellow', [250, 235, 215]],
    ['blue', [220, 225, 245]],
    ['purple', [180, 150, 220]],
    ['purple', [230, 220, 245]],
  ])('says %s of %j', (word, rgb) => {
    const [, a, b] = labOf(...rgb);
    expect(hueWord(a, b)).toBe(word);
  });

  it('measures how far the grays moved, and only from enough of them', () => {
    const by = castBetween(cells(GRAY), cells([160, 140, 180]))!;
    expect(by.a).toBeGreaterThan(8);
    expect(by.b).toBeLessThan(-8);
    expect(castBetween(cells([200, 60, 40]), cells([160, 140, 180]))).toBeUndefined();
    expect(castBetween(cells(GRAY), cells(GRAY, GRAY, 100, 200))).toBeUndefined();
  });

  it('compares a crop with the same part of the photo before it', () => {
    const whole = cells(GRAY, YELLOW);
    const cup = croppedTo(whole, { x: 0.5, y: 0.25, width: 0.5, height: 0.5 });
    expect(changeIn(cup, cells(YELLOW))).toBeLessThan(2);
    expect(changeIn(cup, cells(GRAY))).toBeGreaterThan(10);
  });

  it('is not misled by fine detail that a crop puts between two cells', () => {
    // Stripes with no whole number of cells to them, seen before and after the crop.
    const stripes = (from: number, wide: number, light: number, tint = 0): Cells => {
      const [width, height] = [640, 480];
      const data = Buffer.alloc(width * height * 4, 255);
      for (let i = 0; i < width * height; i++) {
        const x = from + ((i % width) * wide) / width;
        const on = Math.floor(x * 17) % 2 === 0;
        const v = on ? 190 : 60;
        data[i * 4] = Math.min(255, v * light + tint);
        data[i * 4 + 1] = Math.min(255, v * light);
        data[i * 4 + 2] = Math.min(255, (on ? 60 : 190) * light);
      }
      return cellsOf(Buffer.from(encode({ data, width, height }, 95).data))!;
    };
    const part = { x: 0.13, y: 0.1, width: 0.6, height: 0.6 };
    const was = croppedTo(stripes(0, 1, 1), part);
    const by = (now: Cells): number => changeIn(was, now, undefined, true)!;
    expect(changeIn(was, stripes(0.13, 0.6, 1))).toBeGreaterThan(3);
    expect(by(stripes(0.13, 0.6, 1))).toBeLessThan(1.5);
    expect(by(stripes(0.13, 0.6, 1.15))).toBeGreaterThan(3);
    expect(by(stripes(0.13, 0.6, 1, 25))).toBeGreaterThan(3);
  });
});

describe('a checklist as it is written', () => {
  it('takes points, plain sentences, and a list sent as text', () => {
    expect(readChecklist(['Make the cup white'])).toEqual([
      { goal: 'Make the cup white', check: 'look' },
    ]);
    expect(readChecklist('Warmer\nCrop it')).toHaveLength(2);
    expect(readChecklist('[{"goal":"Warmer","check":"warmer"}]')).toEqual([
      { goal: 'Warmer', check: 'warmer' },
    ]);
  });

  it('keeps a point it can’t measure as one for the eye', () => {
    const [cup, form, odd, words] = readChecklist([
      { goal: 'The cup is white', check: 'neutral' },
      { goal: 'Nice crop', check: 'shape' },
      { goal: 'Pretty', check: 'beauty' },
      { goal: 'The title', check: 'words' },
    ]);
    for (const p of [cup, form, odd, words]) expect(p!.check).toBe('look');
  });

  it('remembers what a point asks for that only lacks its place', () => {
    const wishes = (region?: number[]) =>
      readChecklist([
        { goal: 'The wall stays as it is', check: 'kept', region },
        { goal: 'The cup is white', check: 'neutral', region },
        { goal: 'Nice crop', check: 'shape', region },
      ]);
    expect(wishes().map((p) => [p.check, p.wanted])).toEqual([
      ['look', 'kept'],
      ['look', 'neutral'],
      ['look', undefined],
    ]);
    expect(wishes().map(wishOf)).toEqual(['kept', 'neutral', 'look']);
    expect(wishes([1, 1, 9, 9]).map((p) => [p.check, p.wanted])).toEqual([
      ['kept', undefined],
      ['neutral', undefined],
      ['look', undefined],
    ]);
  });

  it('reads a box however its corners are given', () => {
    const of = (region: unknown) =>
      readChecklist([{ goal: 'x', check: 'neutral', region }])[0]!.region;
    expect(of([10, 20, 5, 8])).toEqual([5, 8, 10, 20]);
    expect(of({ x: 1, y: 2, width: 3, height: 4 })).toEqual([1, 2, 4, 6]);
    expect(of([1, 1, 1, 1])).toBeUndefined();
  });

  it('refuses only a list that says nothing', () => {
    for (const empty of [[], '', [{}], [{ check: 'warmer' }]]) {
      expect(() => readChecklist(empty)).toThrow(/checklist is empty/);
    }
  });
});

describe('where the points of a checklist are', () => {
  const at = (...regions: [number, number, number, number][]): Point[] =>
    regions.map((region) => ({ goal: 'x', check: 'neutral', region }));
  const large = { width: 4096, height: 2048 };

  it('asks about places that all fit in a preview of the photo', () => {
    const said = placesOfPreview(at([500, 100, 1024, 512], [0, 0, 90, 90]), large)!;
    expect(said).toContain('4096 x 2048 pixels');
    expect(said).toContain('its first 1024 x 512');
    expect(placesOfPreview(at([10, 10, 500, 1000]), { width: 2048, height: 4096 })).toBeDefined();
  });

  it('says nothing when one place is past it, or there is none', () => {
    expect(placesOfPreview(at([10, 10, 90, 90], [500, 100, 1030, 500]), large)).toBeUndefined();
    expect(placesOfPreview(at([500, 100, 900, 520]), large)).toBeUndefined();
    expect(placesOfPreview([{ goal: 'Warmer', check: 'warmer' }], large)).toBeUndefined();
  });

  it('is not misled by a place that is the whole photo', () => {
    const said = placesOfPreview(at([80, 60, 740, 500], [0, 0, 4096, 2048]), large);
    expect(said).toContain('every other region lies in its first 1024 x 512');
    expect(placesOfPreview(at([0, 0, 4096, 2048]), large)).toBeUndefined();
  });

  it('says nothing of a photo hardly larger than its preview', () => {
    const place = at([10, 10, 90, 90]);
    expect(placesOfPreview(place, { width: 1535, height: 900 })).toBeUndefined();
    expect(placesOfPreview(place, { width: 1536, height: 900 })).toBeDefined();
  });

  it('names whose pixels are meant, with no numbers to copy', () => {
    expect(JSON.stringify(CHECKLIST_FIELD)).toContain('pixels of the photo itself');
    expect(PLAN_EDIT_DESCRIPTION).toContain('"region": [x1, y1, x2, y2]');
    expect(PLAN_EDIT_DESCRIPTION).not.toMatch(/"region": \[\d/);
  });

  it('leaves a direction to the eye on a page that starts empty', () => {
    const checks = ['brighter', 'darker', 'warmer', 'cooler', 'more_color', 'less_color'] as const;
    const points: Point[] = checks.map((check) => ({ goal: check, check }));
    expect(forEmptyPage(points).map((p) => p.check)).toEqual(checks.map(() => 'look'));
    const shape: Point = { goal: 'Square', check: 'shape', value: '1:1' };
    expect(forEmptyPage([shape])).toEqual([shape]);
  });
});

describe('a point held against the photo', () => {
  const size = { width: 2000, height: 1000 };
  const list = (base: Cells, more: Partial<Kept> = {}): Kept => ({
    points: [],
    base,
    frame: { x: 0, y: 0, ...size },
    cropped: false,
    lost: false,
    unseen: false,
    checked: 0,
    ...more,
  });
  const CUP: Point['region'] = [1000, 250, 2000, 750];
  const was = cells(GRAY, YELLOW);

  it('tells a white cup from a yellow one, by its own place', () => {
    const p: Point = { goal: 'The cup is white', check: 'neutral', region: CUP };
    expect(judge(p, list(was), { now: was, size })).toMatchObject({
      result: 'not_met',
      found: expect.stringContaining('yellow'),
      region: { x: 1000, y: 250, width: 1000, height: 500 },
    });
    expect(judge(p, list(was), { now: cells(GRAY, WHITE), size }).result).toBe('met');
  });

  describe('a white thing with other things in its place', () => {
    const TEA: Rgb = [150, 140, 50];
    const WOOD: Rgb = [150, 100, 55];
    const PALE: Rgb = [230, 215, 180];
    const DEEP: Rgb = [240, 205, 110];
    /** A photo that is only the place, in stripes of these colors with these shares. */
    const place = (...parts: [Rgb, number][]): Cells => {
      const width = 100;
      const row = parts.flatMap(([rgb, n]) => Array.from({ length: n }, () => rgb));
      expect(row).toHaveLength(width);
      const rgb = Uint8Array.from(Array.from({ length: 10 }, () => row.flat()).flat());
      return { width, height: 10, rgb };
    };
    const found = (now: Cells) => {
      const p: Point = { goal: 'The cup is white', check: 'neutral', region: [0, 0, 2000, 1000] };
      const { result, found: said } = judge(p, list(now), { now, size });
      return [result, said];
    };

    it('does not call a white cup colored for the tea in it or the table around it', () => {
      const [result, said] = found(place([WHITE, 45], [TEA, 30], [WOOD, 25]));
      expect(result).toBe('look');
      expect(said).toBe(
        'its place is partly yellow: that may be the thing itself, or something by it'
      );
      // Most of the light half is tea here.
      expect(found(place([[200, 200, 200], 30], [[175, 165, 80], 70]))[0]).toBe('look');
    });

    it.each([
      ['red', [190, 35, 35]],
      ['blue', [40, 70, 170]],
      ['green', [40, 120, 60]],
      ['orange', [225, 120, 30]],
      ['yellow', [235, 200, 40]],
      ['maroon', [100, 30, 40]],
      ['navy', [30, 40, 80]],
      ['brown', [100, 70, 50]],
    ] as [string, Rgb][])('never passes a %s cup on a light table', (_, color) => {
      for (const share of [90, 74, 60, 50, 34])
        for (const table of [GRAY, WHITE, [200, 200, 200]] as Rgb[])
          expect(found(place([color, share], [table, 100 - share]))[0]).not.toBe('met');
    });

    it.each([
      [
        'yellow all over',
        [
          [YELLOW, 70],
          [GRAY, 30],
        ],
      ],
      [
        'pale yellow',
        [
          [PALE, 70],
          [GRAY, 30],
        ],
      ],
      [
        'yellow with a white highlight',
        [
          [YELLOW, 64],
          [[255, 255, 255], 6],
          [GRAY, 30],
        ],
      ],
      [
        'deep yellow with a white highlight',
        [
          [DEEP, 64],
          [[255, 255, 255], 6],
          [GRAY, 30],
        ],
      ],
      [
        'yellow, with tea and a table',
        [
          [YELLOW, 45],
          [TEA, 30],
          [WOOD, 25],
        ],
      ],
      [
        'pale yellow, with tea and a table',
        [
          [PALE, 45],
          [TEA, 30],
          [WOOD, 25],
        ],
      ],
      [
        'yellow beside a white plate',
        [
          [YELLOW, 60],
          [WHITE, 33],
          [GRAY, 7],
        ],
      ],
      [
        'yellow beside a white plate as large',
        [
          [YELLOW, 48],
          [WHITE, 48],
          [GRAY, 4],
        ],
      ],
      [
        'deep yellow beside a white plate',
        [
          [DEEP, 60],
          [WHITE, 33],
          [GRAY, 7],
        ],
      ],
      [
        'pale yellow beside a white plate',
        [
          [PALE, 60],
          [WHITE, 33],
          [GRAY, 7],
        ],
      ],
    ] as [string, [Rgb, number][]][])('does not pass a cup that is %s', (_, parts) => {
      const [result, said] = found(place(...parts));
      expect(result).toBe('not_met');
      expect(said).toMatch(/yellow|orange/);
    });

    it('passes a white cup with a small colored print on it', () => {
      expect(found(place([WHITE, 91], [[190, 35, 35], 9]))).toEqual([
        'met',
        'it is without a color',
      ]);
      expect(found(place([WHITE, 90], [[190, 35, 35], 10]))[0]).toBe('look');
    });

    it('leaves a white cup on a cream cloth, or one with a colored side, to the eye', () => {
      const [result, said] = found(place([WHITE, 60], [PALE, 40]));
      expect(result).toBe('look');
      expect(said).toContain('it may also be something by it');
      expect(found(place([WHITE, 40], [PALE, 20], [GRAY, 40]))[0]).toBe('look');
      expect(found(place([WHITE, 41], [PALE, 19], [GRAY, 40]))[0]).toBe('met');
    });

    it('names both parts of a white thing that is tinted in one of them', () => {
      for (const parts of [
        [
          [WHITE, 50],
          [PALE, 50],
        ],
        [
          [WHITE, 45],
          [PALE, 25],
          [TEA, 30],
        ],
      ] as [Rgb, number][][]) {
        const [result, said] = found(place(...parts));
        expect(result).toBe('look');
        expect(said).toMatch(/^part of its place is without a color and part is yellow: /);
        expect(said).toContain('no change of the whole photo can fix it');
        expect(said).toContain('select the yellow part');
      }
      // Blue light on a side is named as such.
      expect(found(place([WHITE, 60], [[190, 210, 240], 40]))[1]).toContain('part is blue:');
    });

    it('does not call a shaded white cup colored for a small bright thing beside it', () => {
      const shaded = Array.from({ length: 46 }, (_, i): [Rgb, number] => {
        const v = 171 + i;
        return [[v, v, v], 1];
      });
      const [result, said] = found(place([[120, 25, 30], 30], ...shaded, [[255, 240, 50], 24]));
      expect(result).toBe('look');
      expect(said).toContain('partly red and yellow');
    });

    it('asks for a look from a third of a dull, dark color on, and from a tenth of a strong one', () => {
      const brown: Rgb = [100, 70, 50];
      expect(found(place([brown, 33], [WHITE, 67]))[0]).toBe('met');
      expect(found(place([brown, 34], [WHITE, 66]))[0]).toBe('look');
      expect(found(place([[40, 70, 170], 9], [WHITE, 91]))[0]).toBe('met');
      expect(found(place([[40, 70, 170], 10], [WHITE, 90]))[0]).toBe('look');
    });

    it('names each color that a place has a part of', () => {
      expect(found(place([[40, 120, 60], 20], [[175, 165, 80], 30], [WHITE, 50]))[1]).toContain(
        'partly yellow and green:'
      );
      expect(found(place([[40, 120, 60], 9], [[175, 165, 80], 40], [WHITE, 51]))[1]).toContain(
        'partly yellow:'
      );
    });

    it('sets the darker things aside only while a quarter of the place is left', () => {
      const cup = (share: number) => found(place([DEEP, share], [WOOD, 100 - share]))[0];
      for (const share of [24, 25, 26]) expect(cup(share)).toBe('not_met');
    });

    it('sees a yellow cup beside its tea and a white saucer', () => {
      const [result, said] = found(place([DEEP, 30], [TEA, 40], [WHITE, 30]));
      expect(result).not.toBe('met');
      expect(said).toMatch(/yellow/);
    });

    it('is sure of a red cup that fills its place', () => {
      expect(found(place([[190, 35, 35], 80], [WHITE, 20]))[0]).toBe('not_met');
    });
  });

  it.each([
    ['brighter', [190, 190, 190], [110, 110, 110]],
    ['darker', [110, 110, 110], [190, 190, 190]],
    ['warmer', [170, 150, 120], [130, 150, 175]],
    ['cooler', [130, 150, 175], [170, 150, 120]],
    ['more_color', [190, 140, 100], GRAY],
    ['less_color', [150, 150, 150], [190, 140, 100], [170, 145, 125]],
  ] as [Point['check'], Rgb, Rgb, Rgb?][])(
    'measures %s against the start',
    (check, yes, no, at = GRAY) => {
      const p: Point = { goal: check, check };
      const from = list(cells(at));
      expect(judge(p, from, { now: cells(yes), size }).result).toBe('met');
      expect(judge(p, from, { now: cells(no), size }).result).toBe('not_met');
      expect(judge(p, from, { now: cells(at), size }).result).toBe('not_met');
    }
  );

  it.each([
    ['brighter', 'darker', [90, 90, 90]],
    ['darker', 'brighter', [190, 190, 190]],
    ['warmer', 'cooler', [130, 150, 175]],
    ['cooler', 'warmer', [170, 150, 120]],
    ['more_color', 'less colorful', [175, 150, 130]],
    ['less_color', 'more colorful', [210, 130, 70]],
  ] as [Point['check'], string, Rgb][])(
    'says of %s that it went the wrong way',
    (check, way, to) => {
      const from = check.endsWith('color') ? ([190, 140, 100] as Rgb) : GRAY;
      const got = judge({ goal: check, check }, list(cells(from)), { now: cells(to), size });
      expect(got).toMatchObject({ result: 'not_met', found: `it is ${way} than before` });
      const same = judge({ goal: check, check }, list(cells(from)), { now: cells(from), size });
      expect(same.found).toMatch(/^it is not /);
    }
  );

  it('sees that a part was left alone while the rest changed', () => {
    const p: Point = { goal: 'The cup stays', check: 'kept', region: CUP };
    const now = cells([90, 90, 90], YELLOW);
    expect(judge(p, list(was), { now, size }).result).toBe('met');
    const all = judge(p, list(was), { now: cells([90, 90, 90]), size });
    expect(all).toMatchObject({ result: 'not_met', found: 'it has changed' });
  });

  it('measures shape and size, a smaller saved copy included', () => {
    const shape: Point = { goal: 'For Instagram', check: 'shape', value: '4:5' };
    const tall = { width: 1081, height: 1350 };
    expect(judge(shape, list(was), { size: tall }).result).toBe('met');
    expect(judge(shape, list(was), { size }).result).toBe('not_met');
    const px: Point = { goal: '1080 x 1350', check: 'size' };
    const written = { width: 1080, height: 1350 };
    expect(judge(px, list(was), { size, written }).result).toBe('met');
    expect(judge(px, list(was), { size }).found).toBe('it is 2000 x 1000');
    // One that is only larger is written smaller, never made smaller itself.
    const large = { size: { width: 2160, height: 2700 } };
    expect(judge(px, list(was), { ...large, smallerCopies: true })).toMatchObject({
      result: 'look',
      found: 'save it with long_edge_px 1350',
    });
    // Some editors save at the size of the document alone.
    expect(judge(px, list(was), large)).toMatchObject({
      result: 'not_met',
      found: 'it is 2160 x 2700',
    });
    expect(judge(px, list(was), { ...large, written: large.size }).result).toBe('not_met');
  });

  it('knows which editor saves at full size alone', async () => {
    const { gimpCore } = await import('@editmamei/verbs/families/core/gimp.ts');
    const { photoshopCore } = await import('@editmamei/verbs/families/core/photoshop.ts');
    expect(gimpCore.export_photo!.default!.fullSizeOnly).toBe(true);
    expect(photoshopCore.export_photo!.default!.fullSizeOnly).toBeUndefined();
  });

  it('finds words across layers, whatever their quotes and case', () => {
    const p: Point = { goal: 'The words', check: 'words', value: "Kids' cut | $25" };
    const of = (words: string[]) =>
      judge(p, list(was), { texts: words.map((w) => ({ name: w, words: w })) });
    expect(of(['KIDS\u2019 CUT', '$25']).result).toBe('met');
    expect(of(['Kids’ cut'])).toMatchObject({
      result: 'not_met',
      found: 'not in the text layers: "$25"',
    });
    // Words may be part of the picture itself.
    expect(of([]).result).toBe('look');
  });

  it.each([
    ['$2', 'Kids $25', 'not_met'],
    ['$25', 'Kids $2', 'not_met'],
    ['$2', 'Tea $2.50', 'not_met'],
    ['$2', 'Tea $2, cake $4', 'met'],
    ['June 1', 'June 13', 'not_met'],
    ['June 13', 'June 1', 'not_met'],
    ['June 1', 'June 1, 2026', 'met'],
    ['June 1', 'June 1,2026', 'met'],
    ['2026', 'June 1,2026', 'met'],
    ['$2', 'Rent $2,500', 'not_met'],
    ['500', 'Rent $2,500', 'not_met'],
    ['Harbor', 'Har\u00adbor', 'met'],
    ['Doors 5', 'Doors 5:30', 'not_met'],
    ['Open (daily)', 'OPEN (DAILY)!', 'met'],
    ['Harbor Night', 'Harbor\u0003Night', 'met'],
  ])('reads "%s" in "%s" as %s', (value, page, result) => {
    const p: Point = { goal: 'x', check: 'words', value };
    expect(judge(p, list(was), { texts: [{ name: 'T', words: page }] }).result).toBe(result);
  });

  it('never calls words missing that it could not read, or that stand apart', () => {
    const p: Point = { goal: 'x', check: 'words', value: '$12' };
    const of = (...texts: { name: string; words?: string; cut?: boolean }[]) =>
      judge(p, list(was), { texts }).result;
    expect(of({ name: 'A', words: 'Soup' }, { name: 'B', cut: true })).toBe('look');
    expect(of({ name: 'A', words: 'Soup', cut: true })).toBe('look');
    expect(of({ name: 'A', words: 'Soup $12', cut: true })).toBe('met');
    const night: Point = { goal: 'x', check: 'words', value: 'Harbor Night' };
    const texts = [
      { name: 'B', words: 'Night' },
      { name: 'A', words: 'Harbor' },
    ];
    expect(judge(night, list(was), { texts }).result).toBe('look');
    const both: Point = { ...night, value: 'Harbor Night | Free entry' };
    expect(judge(both, list(was), { texts })).toMatchObject({
      result: 'not_met',
      found: 'not in the text layers: "Free entry"; not together in one text: "Harbor Night"',
    });
  });

  it('asks for a look where it can’t follow the place, or has no picture', () => {
    const p: Point = { goal: 'The cup is white', check: 'neutral', region: CUP };
    expect(judge(p, list(was, { lost: true }), { now: was, size }).result).toBe('look');
    const all: Point = { goal: 'Brighter', check: 'brighter' };
    const bright = { now: cells(WHITE), size };
    expect(judge(all, list(cells(GRAY)), bright).result).toBe('met');
    expect(judge(all, list(cells(GRAY), { lost: true }), bright).result).toBe('look');
    expect(judge(p, list(was), { size }).result).toBe('look');
  });
});

describe('what is kept of a photo', () => {
  const size = { width: 2000, height: 1000 };
  const white: Point = { goal: 'White cup', check: 'neutral', region: [1000, 250, 2000, 750] };

  it('follows a place through a crop, and back when the crop is undone', () => {
    const k = new PlanKeeper();
    const start = cells(GRAY, YELLOW);
    k.seen('a', start, undefined);
    const list = k.keep('a', [white], size);
    const small = { width: 1500, height: 500 };
    k.did('a', 'crop', true, { left: { x: 500, y: 250, ...small }, size: small });
    expect(list.frame).toEqual({ x: 500, y: 250, width: 1500, height: 500 });
    const now = croppedTo(start, { x: 0.25, y: 0.25, width: 0.75, height: 0.5 });
    const facts = { now, size: small };
    expect(judge(white, list, facts)).toMatchObject({
      result: 'not_met',
      region: { x: 500, y: 0, width: 1000, height: 500 },
    });
    // A step back that is not the crop's leaves the place where it is.
    k.did('a', 'history', true, { size: small });
    expect(list.frame).toEqual({ x: 500, y: 250, width: 1500, height: 500 });
    k.did('a', 'history', true, { size });
    expect(list).toMatchObject({ lost: false, cropped: false, frame: { x: 0, y: 0, ...size } });
    expect(list.base).toBe(start);
    expect(k.get('a')!.start).toBe(start);
    // Forward again to a frame it did not keep.
    k.did('a', 'history', true, { size: small });
    expect(judge(white, list, facts).result).toBe('look');
    expect(k.get('a')!.start).toBeUndefined();
  });

  it.each([
    ['a crop from before the list', 'crop', { left: { x: 0, y: 0, width: 1000, height: 1000 } }],
    ['a turn', 'transform_image', {}],
    ['a larger canvas', 'canvas_size', {}],
  ])('compares nothing with another frame after stepping back over %s', (_what, verb, after) => {
    const k = new PlanKeeper();
    k.seen('a', cells(GRAY, YELLOW), undefined);
    k.did('a', verb, true, after);
    const square = { width: 1000, height: 1000 };
    k.seen('a', cells(GRAY, GRAY, 100, 100), undefined);
    const list = k.keep('a', [white], square);
    k.did('a', 'history', true, { size: verb === 'crop' ? size : square });
    expect(list.lost).toBe(true);
    expect(list.base).toBeUndefined();
    expect(k.get('a')!.start).toBeUndefined();
  });

  it('keeps its places through a resize, and gives them up when the frame changed unseen', () => {
    const k = new PlanKeeper();
    k.seen('a', cells(GRAY, YELLOW), undefined);
    const list = k.keep('a', [white], size);
    const half = { width: 1000, height: 500 };
    k.did('a', 'resize', true, { size: half });
    k.sized('a', half);
    expect(judge(white, list, { now: cells(GRAY, YELLOW), size: half }).region).toEqual({
      x: 500,
      y: 125,
      width: 500,
      height: 250,
    });
    k.sized('a', { width: 700, height: 500 });
    expect(list.lost).toBe(true);
  });

  it('takes a list for the same one only as long as that is of use', () => {
    const k = new PlanKeeper();
    k.seen('b', cells(GRAY, YELLOW), undefined);
    const list = k.keep('b', [white], size, undefined, 'a');
    const again = [{ ...white }];
    expect(sameList(list, again, 'a')).toBe(true);
    expect(sameList(list, again)).toBe(false);
    expect(sameList(list, [{ ...white, goal: 'Another' }], 'a')).toBe(false);
    expect(sameList({ ...list, checked: 1 }, again, 'a')).toBe(false);
    k.did('b', 'transform_image', true, {});
    expect(list.lost).toBe(true);
    expect(sameList(list, again, 'a')).toBe(false);
  });

  it('says a cast once, again when it came back, and never of a mindset’s look', () => {
    const k = new PlanKeeper();
    const purple = cells([160, 140, 180]);
    k.seen('a', cells(GRAY), undefined);
    expect(k.seen('a', purple, 'tones')).toMatch(/turned purple/);
    expect(k.seen('a', purple, 'tones')).toBeUndefined();
    expect(k.cast('a')).toBeTruthy();
    expect(k.seen('a', cells(GRAY), 'anew')).toBeUndefined();
    expect(k.cast('a')).toBeUndefined();
    expect(k.seen('a', purple, 'tones')).toBeTruthy();
    k.tookMindset('a');
    expect(k.cast('a')).toBeUndefined();
  });

  it('lets a photo be warmed when that was asked, and tells a strict critic of less', () => {
    const warm = cells([172, 150, 126]);
    const of = (points: Point[], now: Cells, strict = false) => {
      const k = new PlanKeeper();
      k.seen('a', cells(GRAY), undefined);
      if (points.length) k.keep('a', points, size);
      return k.seen('a', now, 'tones', strict);
    };
    expect(of([], warm)).toMatch(/turned (orange|yellow)/);
    expect(of([{ goal: 'Warm it', check: 'warmer' }], warm)).toBeUndefined();
    const slight = cells([153, 148, 154]);
    expect(of([], slight)).toBeUndefined();
    expect(of([], slight, true)).toBeTruthy();
  });

  it('does not blame an edit for colors that came with new content', () => {
    const k = new PlanKeeper();
    k.seen('a', cells(GRAY), undefined);
    k.seen('a', cells([160, 140, 180]), 'content');
    expect(k.cast('a')).toBeUndefined();
  });

  it('does not blame it for a part that was covered before, nor for a cast taken back', () => {
    const k = new PlanKeeper();
    k.seen('a', cells(GRAY), undefined);
    k.seen('a', cells(PURPLE), 'anew');
    expect(k.cast('a')).toBeUndefined();
    const b = new PlanKeeper();
    b.seen('b', cells(GRAY), undefined);
    b.seen('b', cells(PURPLE), 'tones');
    b.seen('b', cells(GRAY), 'anew');
    expect(b.cast('b')).toBeUndefined();
    expect(b.seen('b', cells(PURPLE), 'tones')).toMatch(/purple/);
  });

  it('tells of a cast that a step in the history brought, though it was never seen before', () => {
    const k = new PlanKeeper();
    k.seen('a', cells(GRAY), undefined);
    k.did('a', 'history', true, { moves: 'anew', steps: 1 });
    k.seen('a', cells(PURPLE), 'anew');
    expect(k.cast('a')).toMatch(/purple/);
  });

  it('holds a first list to the start, and a later one to the photo as it is then', () => {
    const k = new PlanKeeper();
    const [start, edited] = [cells(GRAY), cells(WHITE)];
    k.seen('a', start, undefined);
    k.seen('a', edited, 'tones');
    expect(k.keep('a', [white], size).base).toBe(start);
    expect(k.keep('a', [white], size, edited).base).toBe(edited);
  });

  it('gives a list written before there was a document to the one it is for, once', () => {
    const k = new PlanKeeper();
    k.keepForNext('chat', [white], true);
    // A photo opened for the design is not the design.
    expect(k.waits('chat', 'a', 'opened')).toBeUndefined();
    k.did('a', 'open_photo', true);
    expect(k.waits('chat', 'a', 'met')).toBeUndefined();
    expect(k.waits('another', 'b', 'made')).toBeUndefined();
    expect(k.waits(undefined, 'b', 'made')).toBeUndefined();
    expect(k.waits('chat', 'b', 'made')).toEqual([white]);
    expect(k.waits('chat', 'b', 'made')).toBeUndefined();
    k.keepForNext('chat', [white], false);
    expect(k.waits('chat', 'a', 'opened')).toEqual([white]);
  });

  it('gives it to a document made elsewhere, but to none that was there before', () => {
    const k = new PlanKeeper();
    k.did('old', 'text', true);
    k.keepForNext('chat', [white], true, 'in use');
    expect(k.waits('chat', 'old', 'met')).toBeUndefined();
    expect(k.waits('chat', 'in use', 'met')).toBeUndefined();
    k.rename((photo) => (photo === 'old' ? 'old again' : undefined));
    expect(k.waits('chat', 'old again', 'met')).toBeUndefined();
    expect(k.waits('chat', 'new page', 'met')).toEqual([white]);
  });

  it('takes the first look at a photo as the base of a list written before it', () => {
    const k = new PlanKeeper();
    k.did('a', 'open_photo', true);
    const list = k.keep('a', [white], size);
    k.seen('a', cells(GRAY, YELLOW), 'anew');
    expect(list.base).toBeDefined();
    const late = k.keep('b', [white], size);
    k.did('b', 'add_adjustment', true);
    k.seen('b', cells(GRAY, YELLOW), 'tones');
    expect(late.base).toBeUndefined();
  });

  it('keeps a bounded number of photos', () => {
    const k = new PlanKeeper();
    k.seen('a', cells(GRAY), undefined);
    for (let i = 0; i < 100; i++) k.did(`p${i}`, 'text', true);
    expect(k.get('a')).toBeUndefined();
    expect(k.get('p99')).toBeDefined();
  });
});

describe('the faults of a page', () => {
  const at = (x: number, y: number, width = 400, height = 100) => ({ x, y, width, height });
  const page = { width: 1000, height: 1000 };
  it('names a text off the page and two on top of each other', () => {
    const faults = pageFaults(
      [
        { name: 'Title', at: at(700, 0) },
        { name: 'Date', at: at(100, 500) },
        { name: 'Place', at: at(100, 550) },
      ],
      page
    );
    expect(faults).toEqual([
      'The text "Title" runs 100 px off the page.',
      'The texts "Date" and "Place" overlap.',
    ]);
  });
  it('leaves boxes that only touch alone', () => {
    const texts = [
      { name: 'Date', at: at(100, 500) },
      { name: 'Place', at: at(100, 590) },
    ];
    expect(pageFaults(texts, page)).toEqual([]);
  });
});

describe('the report', () => {
  const none = { points: [], problems: [], unlisted: false, again: false, saving: true };
  const said = (r: Parameters<typeof told>[0]) => {
    const t = told(r);
    return t && `${t.said}\n${t.next}`;
  };
  it('has nothing to say of an edit without a list or damage', () => {
    expect(said({ ...none, unlisted: true })).toBeUndefined();
  });
  it('does not send the AI round in circles', () => {
    const points = [{ goal: 'White cup', result: 'not_met' as const, found: 'it is yellow' }];
    expect(said({ ...none, points })).toContain('Fix what is off');
    const again = said({ ...none, points, again: true })!;
    expect(again).toContain('Not met: White cup (it is yellow)');
    expect(again).toContain('leave a point that is as good as it gets, and tell the person');
  });
});

describe('an edit from its request to its save', () => {
  let photo: Buffer;
  let size: { width: number; height: number };
  let engine: VerbEngine;
  let pictures = true;
  let looks = 0;
  let wrote: Args = {};
  let texts: { name: string; text: string }[] = [];
  const image = (b: Buffer): ToolResult => ({
    content: [{ type: 'image', data: b.toString('base64'), mimeType: 'image/jpeg' }],
  });
  const did = (sc: Args = {}): ToolResult => ({
    content: [{ type: 'text', text: 'done' }],
    structuredContent: sc,
  });
  const run = (f: (a: Args) => ToolResult) => ({ run: async (a: Args) => f(a) });
  const call = (verb: string, args: Args) => engine.call(verbNamed(verb), args);
  const plan = (args: Args, more: (a: Args) => ToolResult = (a) => generalPlan(a.op)) =>
    planEdit(engine, args, async (a) => more(a));

  beforeEach(() => {
    photo = jpeg(GRAY, YELLOW);
    size = { width: 2000, height: 1000 };
    pictures = true;
    wrote = {};
    texts = [];
    const adapter: EditorAdapter = {
      editor: 'photoshop',
      presenceTool: 'ps_ping',
      listDocuments: async () => [{ id: '1', name: 'a.jpg', active: true }],
      bindings: {
        open_photo: { default: run(() => did({ document: 'ps:1' })) },
        preview: {
          default: run(() => {
            looks += 1;
            return image(photo);
          }),
        },
        inspect: {
          document: run(() => did(size)),
          layers: run(() => did({ tree: texts.map((t) => ({ name: t.name, kind: 'TEXT' })) })),
          layer: run((a) =>
            did({
              bounds: { left: 10, top: 10, width: 100, height: 20 },
              text: { text: texts.find((t) => t.name === a.layer)?.text },
            })
          ),
        },
        crop: {
          default: run((a) => {
            const r = a.region as { width: number; height: number };
            size = { width: r.width, height: r.height };
            return did(size);
          }),
        },
        add_adjustment: { curves: run(() => did()) },
        text: { create: run(() => did({ layer: 'Title' })) },
        retouch: { heal: run(() => did()) },
        export_photo: { default: run(() => did({ file_path: 'C:/out/a.jpg', ...wrote })) },
      },
    };
    engine = new VerbEngine({
      adapters: [adapter],
      invoke: async () => did(),
      has: () => true,
      previewsAllowed: () => pictures,
    });
  });

  const CUP = { goal: 'The cup is white', check: 'neutral', region: [1000, 250, 2000, 750] };
  const curves = {
    op: 'curves',
    points: [
      [0, 0],
      [255, 255],
    ],
  };
  const save = () => call('export_photo', { file_path: 'C:/out/a.jpg' });

  it('keeps the list, says how things are, and checks it at the save', async () => {
    await call('open_photo', { file_path: 'C:/a.jpg' });
    const kept = await plan({ op: 'plan', checklist: [CUP] });
    expect(kept.isError).toBeFalsy();
    expect(textOf(kept)).toContain('1. The cup is white (neutral; now yellow)');
    expect(textOf(kept)).not.toContain('Editmamei Pro');
    expect(textOf(await call('add_adjustment', curves))).not.toContain('no checklist');

    const open = await save();
    expect(open.isError).toBeFalsy();
    expect(textOf(open)).toContain('Critic: 0 of 1 measured points met.');
    expect(textOf(open)).toContain('then save again');
    expect(textOf(open)).toMatch(/Not met: The cup is white \(it is .*yellow\)/);
    expect((open.content ?? []).some((c) => c.type === 'image')).toBe(false);
    expect(open.structuredContent).toMatchObject({
      critic: { checklist: [{ result: 'not_met' }] },
    });

    photo = jpeg(GRAY, WHITE);
    await call('add_adjustment', curves);
    expect(textOf(await save())).toContain('Critic: 1 of 1 measured points met.');
  });

  it('follows the cup through a crop', async () => {
    await call('open_photo', { file_path: 'C:/a.jpg' });
    const shape = { goal: 'Square', check: 'shape', value: '1:1' };
    await plan({ op: 'plan', checklist: [CUP, shape] });
    photo = jpeg(YELLOW, YELLOW, 100, 100);
    await call('crop', { region: { x: 1000, y: 250, width: 500, height: 500 } });
    const r = await save();
    expect(textOf(r)).toContain('Critic: 1 of 2 measured points met.');
    expect(textOf(r)).toContain('Not met: The cup is white');
  });

  it('asks once for a list that is missing, and looks for damage without one', async () => {
    await call('open_photo', { file_path: 'C:/a.jpg' });
    expect(textOf(await call('add_adjustment', curves))).toContain(
      'This edit has no checklist yet'
    );
    photo = jpeg([160, 140, 180], YELLOW);
    const second = textOf(await call('add_adjustment', curves));
    expect(second).not.toContain('no checklist yet');
    expect(second).toContain('has turned purple');
    const saved = textOf(await save());
    expect(saved).toContain('has turned purple');
    expect(saved).toContain('No checklist was written');
  });

  it('leaves a photo that was only opened and saved alone', async () => {
    await call('open_photo', { file_path: 'C:/a.jpg' });
    expect((await save()).structuredContent).not.toHaveProperty('critic');
  });

  it('asks and checks once for a list of steps', async () => {
    await call('open_photo', { file_path: 'C:/a.jpg' });
    photo = jpeg([160, 140, 180], YELLOW);
    const r = await engine.withOnePicture(async () => {
      await call('add_adjustment', curves);
      await call('add_adjustment', curves);
      await save();
      return did();
    });
    expect(textOf(r).match(/no checklist yet/g)).toHaveLength(1);
    expect(textOf(r).match(/Critic:/g)).toHaveLength(1);
  });

  it('reviews with the photo and a close look at what the eye must judge', async () => {
    await call('open_photo', { file_path: 'C:/a.jpg' });
    const steam = { goal: 'The tea looks fresh', region: [1000, 250, 1400, 500] };
    await plan({ op: 'plan', checklist: [steam] });
    await call('retouch', { op: 'heal', points: [[30, 30]], offset_px: [0, -30], size_px: 20 });
    const r = await plan({ op: 'review' });
    expect(textOf(r)).toContain('Judge by eye: The tea looks fresh');
    expect(textOf(r)).toContain('The repair leaves no smear');
    expect((r.content ?? []).filter((c) => c.type === 'image')).toHaveLength(3);
    // The general critique is for an edit with no points of its own.
    expect(textOf(r)).not.toContain('Editmamei Pro');
    // Shown a moment ago, so the save does not ask for it again.
    expect(textOf(await save())).not.toContain('Judge by eye');
  });

  it('reads the words of a page from its live text', async () => {
    await call('open_photo', { file_path: 'C:/a.jpg' });
    await plan({ checklist: [{ goal: 'The date', check: 'words', value: 'June 13' }] });
    texts = [{ name: 'Title', text: 'Yard sale, June 3' }];
    expect(textOf(await save())).toContain('not in the text layers: "June 13"');
    texts = [{ name: 'Title', text: 'Yard sale, June 13' }];
    expect(textOf(await save())).toContain('1 of 1 measured points met');
  });

  it('gives a mindset the list too, and leaves the look to its critic', async () => {
    await call('open_photo', { file_path: 'C:/a.jpg' });
    const seen: Args[] = [];
    const r = await plan({ op: 'plan', mindset: 'romantic', checklist: [CUP] }, (a) => {
      seen.push(a);
      return did({ mindset: 'romantic' });
    });
    expect(seen).toEqual([{ op: 'plan', mindset: 'romantic' }]);
    expect(r.structuredContent).toMatchObject({
      mindset: 'romantic',
      checklist: [{ now: 'yellow' }],
      next: expect.stringContaining('the plan says how to do the rest'),
    });
    expect(textOf(r)).not.toContain('nothing else');
    expect(textOf(await plan({ checklist: [CUP] }))).toContain('Make these edits and nothing else');
    photo = jpeg([160, 140, 180], YELLOW);
    expect(textOf(await call('add_adjustment', curves))).not.toContain('turned purple');
    expect(textOf(await save())).toContain('Not met: The cup is white');
  });

  it('plans without a list as before', async () => {
    const r = await plan({ op: 'plan' });
    expect(r.structuredContent).toMatchObject({ needs_pro: true });
    expect(textOf(r)).toContain('checklist');
  });

  it('refuses a document that is not open, and an empty list', async () => {
    const empty = await plan({ op: 'plan', checklist: [] });
    expect(empty).toMatchObject({ isError: true, structuredContent: { code: 'bad_input' } });
    const gone = await plan({ op: 'plan', checklist: [CUP], document: 'nowhere:9' });
    expect(gone).toMatchObject({ isError: true, structuredContent: { code: 'no_document' } });
    const typo = await plan({ op: 'plan', checklist: [CUP], document_id: 'ps:1' });
    expect(typo).toMatchObject({ isError: true, structuredContent: { code: 'unsupported_field' } });
  });

  it('says how many points it left out', async () => {
    await call('open_photo', { file_path: 'C:/a.jpg' });
    const r = await plan({ checklist: [...Array(13).fill('A point'), { check: 'warmer' }] });
    expect(r.structuredContent?.warning).toMatch(/^2 of the points sent were left out/);
    expect((await plan({ checklist: ['One'] })).structuredContent).not.toHaveProperty('warning');
  });

  it('asks once whether places were read off a preview', async () => {
    size = { width: 6000, height: 4000 };
    await call('open_photo', { file_path: 'C:/a.jpg' });
    const small = { ...CUP, region: [400, 100, 900, 600] };
    const r = await plan({ checklist: [small] });
    expect(r.structuredContent?.warning).toContain('6000 x 4000 pixels');
    expect(textOf(r)).toContain('6000 x 4000 pixels');
    // Sent again as it was, it is meant so.
    expect((await plan({ checklist: [small] })).structuredContent).not.toHaveProperty('warning');
    const right = await plan({ checklist: [{ ...CUP, region: [2400, 600, 5400, 3600] }] });
    expect(right.structuredContent).not.toHaveProperty('warning');
  });

  it('compares a place that is given later with the photo from before the edit', async () => {
    const stays = { goal: 'The wall stays as it is', check: 'kept' };
    await call('open_photo', { file_path: 'C:/a.jpg' });
    await plan({ checklist: [stays] });
    photo = jpeg([190, 190, 190], YELLOW);
    await call('add_adjustment', curves);
    await plan({ checklist: [{ ...stays, region: [0, 0, 800, 1000] }] });
    expect(textOf(await plan({ op: 'review' }))).toContain(
      'Not met: The wall stays as it is (it has changed)'
    );
  });

  it('takes a list whose place was left out as a new one, about the photo now', async () => {
    const stays = { goal: 'The wall stays as it is', check: 'kept', region: [0, 0, 800, 1000] };
    const bright = { goal: 'Brighter', check: 'brighter' };
    photo = jpeg(GRAY);
    await call('open_photo', { file_path: 'C:/a.jpg' });
    await plan({ checklist: [bright, stays] });
    photo = jpeg([190, 190, 190]);
    await call('add_adjustment', curves);
    await plan({ checklist: [bright, { ...stays, region: undefined }] });
    expect(textOf(await plan({ op: 'review' }))).toContain('Not met: Brighter');
  });

  it('measures a list whose places were put right from the start, not from the edit', async () => {
    size = { width: 6000, height: 4000 };
    const BRIGHT = { goal: 'Brighter', check: 'brighter' };
    const list = (region: number[]) => plan({ checklist: [{ ...BRIGHT, region }] });
    const found = async () => textOf(await plan({ op: 'review' }));
    photo = jpeg(GRAY);
    await call('open_photo', { file_path: 'C:/a.jpg' });
    const asked = textOf(await list([400, 100, 900, 600]));
    expect(asked).toMatch(/First: The photo is 6000 x 4000 pixels[^]*Then: Make these edits/);
    photo = jpeg([190, 190, 190]);
    await call('add_adjustment', curves);
    await found();
    await list([2400, 600, 5400, 3600]);
    expect(await found()).toContain('1 of 1 measured points met');
    // The same list once more is a new wish: brighter than it is now.
    await list([2400, 600, 5400, 3600]);
    expect(await found()).toContain('Not met: Brighter');
    // And so is a list with another goal.
    await plan({ checklist: [{ goal: 'The car is brighter', check: 'brighter' }] });
    expect(await found()).toContain('Not met: The car is brighter');
  });

  it('measures no picture when pictures are off, and still checks the shape', async () => {
    pictures = false;
    looks = 0;
    await call('open_photo', { file_path: 'C:/a.jpg' });
    await plan({ op: 'plan', checklist: [CUP, { goal: 'Wide', check: 'shape', value: '2:1' }] });
    const r = await save();
    expect(textOf(r)).toContain('Judge by eye: The cup is white');
    expect(textOf(r)).toContain('1 of 1 measured points met');
    const review = await plan({ op: 'review' });
    expect(textOf(review)).toContain('Critic:');
    expect((review.content ?? []).some((c) => c.type === 'image')).toBe(false);
    expect(looks).toBe(0);
  });

  it('measures the file a save wrote, by the names each editor gives its sides', async () => {
    await call('open_photo', { file_path: 'C:/a.jpg' });
    await plan({ checklist: [{ goal: 'For the web', check: 'size', value: '1000x500' }] });
    expect(textOf(await save())).toContain('save it with long_edge_px 1000');
    for (const sides of [
      { width_px: 1000, height_px: 500 },
      { width: 1000, height: 500 },
    ]) {
      wrote = sides;
      expect(textOf(await save())).toContain('1 of 1 measured points met');
    }
  });

  it('keeps a call that worked, whatever goes wrong beside it', async () => {
    await call('open_photo', { file_path: 'C:/a.jpg' });
    await plan({ checklist: [CUP] });
    for (const hook of ['follow', 'check', 'seen', 'looked'] as const) {
      const broken = vi.spyOn(engine.plans, hook).mockImplementation(() => {
        throw new TypeError('broken');
      });
      expect((await call('add_adjustment', curves)).isError, hook).toBeFalsy();
      expect((await call('preview', {})).isError, hook).toBeFalsy();
      expect((await save()).isError, hook).toBeFalsy();
      broken.mockRestore();
    }
  });

  it('holds a list sent with a review to the photo at once', async () => {
    await call('open_photo', { file_path: 'C:/a.jpg' });
    const r = await plan({ op: 'review', checklist: [CUP] });
    expect(textOf(r)).toContain('Critic: 0 of 1 measured points met.');
  });

  it('tells when a mindset’s own critique failed, beside its check', async () => {
    await call('open_photo', { file_path: 'C:/a.jpg' });
    const failed = (): ToolResult => ({
      isError: true,
      content: [{ type: 'text', text: 'no critique today' }],
    });
    await plan({ checklist: [CUP] });
    expect(textOf(await plan({ op: 'review' }, failed))).not.toContain('no critique today');
    await plan({ op: 'plan', mindset: 'romantic' }, () => did({ mindset: 'romantic' }));
    const r = await plan({ op: 'review' }, failed);
    expect(r.isError).toBeFalsy();
    expect(textOf(r)).toContain('no critique today');
    expect(textOf(r)).toContain('Critic:');
  });
});
