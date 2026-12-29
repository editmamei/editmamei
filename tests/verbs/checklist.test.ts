/**
 * The checklist of an edit, and its check. Held on made pictures of flat color fields, through a
 * made-up editor whose photo each test changes.
 */
import { encode } from 'jpeg-js';
import { beforeEach, describe, expect, it } from 'vitest';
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
import { readChecklist, type Point } from '@editmamei/verbs/plan/checklist.ts';
import { judge, pageFaults, told } from '@editmamei/verbs/plan/critic.ts';
import { PlanKeeper, type Kept } from '@editmamei/verbs/plan/keeper.ts';
import { planEdit } from '@editmamei/verbs/plan/plan-edit.ts';
import { generalPlan } from '@editmamei/verbs/general-plan.ts';
import { VerbEngine } from '@editmamei/verbs/engine.ts';
import type { EditorAdapter } from '@editmamei/verbs/types.ts';
import { verbNamed, type Args } from './probe.ts';

type Rgb = [number, number, number];
const GRAY: Rgb = [150, 150, 150];
const YELLOW: Rgb = [230, 215, 150];
const WHITE: Rgb = [225, 225, 225];

/** A picture of `width` by `height`: `ground`, with a field of `cup` in its right half's middle. */
function jpeg(ground: Rgb, cup: Rgb = ground, width = 200, height = 100): Buffer {
  const data = Buffer.alloc(width * height * 4, 255);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const inCup = x >= width / 2 && y >= height / 4 && y < (height * 3) / 4;
      (inCup ? cup : ground).forEach((v, i) => (data[(y * width + x) * 4 + i] = v));
    }
  }
  return Buffer.from(encode({ data, width, height }, 95).data);
}
const cells = (...a: Parameters<typeof jpeg>): Cells => cellsOf(jpeg(...a))!;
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

describe('a point held against the photo', () => {
  const size = { width: 2000, height: 1000 };
  const list = (base: Cells, more: Partial<Kept> = {}): Kept => ({
    points: [],
    base,
    frame: { x: 0, y: 0, ...size },
    cropped: false,
    lost: false,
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

  it.each([
    ['brighter', [190, 190, 190], [110, 110, 110]],
    ['darker', [110, 110, 110], [190, 190, 190]],
    ['warmer', [170, 150, 120], [130, 150, 175]],
    ['cooler', [130, 150, 175], [170, 150, 120]],
    ['more_color', [190, 140, 100], GRAY],
  ] as [Point['check'], Rgb, Rgb][])('measures %s against the start', (check, yes, no) => {
    const p: Point = { goal: check, check };
    const from = list(cells(GRAY));
    expect(judge(p, from, { now: cells(yes), size }).result).toBe('met');
    expect(judge(p, from, { now: cells(no), size }).result).toBe('not_met');
    expect(judge(p, from, { now: cells(GRAY), size }).result).toBe('not_met');
  });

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
  });

  it('finds words across layers, whatever their quotes and case', () => {
    const p: Point = { goal: 'The words', check: 'words', value: "Kids' cut | $25" };
    const of = (words: string[]) => judge(p, list(was), { words });
    expect(of(['KIDS\u2019 CUT', '$25']).result).toBe('met');
    expect(of(['Kids’ cut'])).toMatchObject({
      result: 'not_met',
      found: 'not in the text layers: "$25"',
    });
    // Words may be part of the picture itself.
    expect(of([]).result).toBe('look');
  });

  it('asks for a look where it can’t follow the place, or has no picture', () => {
    const p: Point = { goal: 'The cup is white', check: 'neutral', region: CUP };
    expect(judge(p, list(was, { lost: true }), { now: was, size }).result).toBe('look');
    expect(judge(p, list(was), { size }).result).toBe('look');
  });
});

describe('what is kept of a photo', () => {
  const size = { width: 2000, height: 1000 };
  const white: Point = { goal: 'White cup', check: 'neutral', region: [1000, 250, 2000, 750] };

  it('follows a place through a crop, and gives up after an undo of it', () => {
    const k = new PlanKeeper();
    const start = cells(GRAY, YELLOW);
    k.seen('a', start, undefined);
    const list = k.keep('a', [white], size);
    k.did('a', 'crop', true, { x: 500, y: 250, width: 1500, height: 500 });
    expect(list.frame).toEqual({ x: 500, y: 250, width: 1500, height: 500 });
    const now = croppedTo(start, { x: 0.25, y: 0.25, width: 0.75, height: 0.5 });
    const facts = { now, size: { width: 1500, height: 500 } };
    expect(judge(white, list, facts)).toMatchObject({
      result: 'not_met',
      region: { x: 500, y: 0, width: 1000, height: 500 },
    });
    k.did('a', 'history', true);
    expect(judge(white, list, facts).result).toBe('look');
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

  it('holds a first list to the start, and a later one to the photo as it is then', () => {
    const k = new PlanKeeper();
    const [start, edited] = [cells(GRAY), cells(WHITE)];
    k.seen('a', start, undefined);
    k.seen('a', edited, 'tones');
    expect(k.keep('a', [white], size).base).toBe(start);
    expect(k.keep('a', [white], size, edited).base).toBe(edited);
  });

  it('gives a list written before there was a document to the next one, once', () => {
    const k = new PlanKeeper();
    k.seen('open', cells(GRAY), undefined);
    k.keepForNext('chat', [white]);
    expect(k.waits('chat', 'open')).toBeUndefined();
    expect(k.waits('another', 'new')).toBeUndefined();
    expect(k.waits('chat', 'new')).toEqual([white]);
    expect(k.waits('chat', 'newer')).toBeUndefined();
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
  it('has nothing to say of an edit without a list or damage', () => {
    expect(told({ ...none, unlisted: true })).toBeUndefined();
  });
  it('does not send the AI round in circles', () => {
    const points = [{ goal: 'White cup', result: 'not_met' as const, found: 'it is yellow' }];
    expect(told({ ...none, points })).toContain('Fix what is off');
    const again = told({ ...none, points, again: true })!;
    expect(again).toContain('Not met: White cup (it is yellow)');
    expect(again).toContain('leave a point that is as good as it gets, and tell the person');
  });
});

describe('an edit from its request to its save', () => {
  let photo: Buffer;
  let size: { width: number; height: number };
  let engine: VerbEngine;
  let pictures = true;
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
    texts = [];
    const adapter: EditorAdapter = {
      editor: 'photoshop',
      presenceTool: 'ps_ping',
      listDocuments: async () => [{ id: '1', name: 'a.jpg', active: true }],
      bindings: {
        open_photo: { default: run(() => did({ document: 'ps:1' })) },
        preview: { default: run(() => image(photo)) },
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
        export_photo: { default: run(() => did({ file_path: 'C:/out/a.jpg' })) },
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
    });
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
  });

  it('measures no picture when pictures are off, and still checks the shape', async () => {
    pictures = false;
    await call('open_photo', { file_path: 'C:/a.jpg' });
    await plan({ op: 'plan', checklist: [CUP, { goal: 'Wide', check: 'shape', value: '2:1' }] });
    const r = await save();
    expect(textOf(r)).toContain('Judge by eye: The cup is white');
    expect(textOf(r)).toContain('1 of 1 measured points met');
  });
});
