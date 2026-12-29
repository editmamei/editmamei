/**
 * An edit that washes out the light parts of a photo, or turns its blacks gray, is told so with the
 * numbers. Held on made pictures: a dark band, a gray one and a white one, each a share of the frame.
 */
import { encode } from 'jpeg-js';
import { describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { moves, together, toneOf, ToneWatch, withTone } from '@editmamei/verbs/correct/tone.ts';
import { SHOWS } from '@editmamei/verbs/correct/looks.ts';
import { VerbEngine } from '@editmamei/verbs/engine.ts';
import type { EditorAdapter } from '@editmamei/verbs/types.ts';
import { verbNamed, type Args } from './probe.ts';

/** A picture of 100 by 100 whose rows are `black`, then gray, then `white` percent of white. */
function jpeg(blackLevel: number, white: number): Buffer {
  const data = Buffer.alloc(100 * 100 * 4, 255);
  for (let y = 0; y < 100; y++) {
    const level = y < 10 ? blackLevel : y >= 100 - white ? 255 : 128;
    data.fill(level, y * 400, (y + 1) * 400);
  }
  return Buffer.from(encode({ data, width: 100, height: 100 }, 95).data);
}
const good = jpeg(5, 0);
const washed = jpeg(5, 40);
const hazy = jpeg(60, 0);

describe('the tones of a picture', () => {
  it('reads the share near white and the darkest level', () => {
    expect(toneOf(washed)!.nearWhite).toBeGreaterThan(36);
    expect(toneOf(good)!.nearWhite).toBeLessThan(1);
    expect(toneOf(good)!.black).toBeLessThan(20);
    expect(toneOf(hazy)!.black).toBeGreaterThan(50);
  });

  it('says nothing of a picture it can’t read', () => {
    expect(toneOf(Buffer.from('AAAA', 'base64'))).toBeUndefined();
    expect(toneOf(Buffer.alloc(0))).toBeUndefined();
  });
});

describe('what an edit did to them', () => {
  const start = toneOf(good)!;
  const watch = () => {
    const w = new ToneWatch();
    w.looked('a', start);
    return w;
  };

  it('says a washed-out photo once, and again only when it gets worse', () => {
    const w = watch();
    expect(w.after('a', toneOf(washed)!, 'tones')).toMatch(/% of the photo is near white now/);
    expect(w.after('a', toneOf(washed)!, 'tones')).toBeUndefined();
    expect(w.after('a', toneOf(jpeg(5, 60))!, 'tones')).toContain('washing out');
  });

  it('says it again when it was undone and came back', () => {
    const w = watch();
    expect(w.after('a', toneOf(washed)!, 'tones')).toBeTruthy();
    expect(w.after('a', start, 'anew')).toBeUndefined();
    expect(w.after('a', toneOf(washed)!, 'tones')).toBeTruthy();
  });

  it('says blacks that turned gray, not blacks that were gray', () => {
    expect(watch().after('a', toneOf(hazy)!, 'tones')).toContain('blacks have turned gray');
    const foggy = new ToneWatch();
    foggy.looked('a', toneOf(hazy)!);
    expect(foggy.after('a', toneOf(hazy)!, 'tones')).toBeUndefined();
  });

  it('says less of it to a strict critic, and only to one', () => {
    const paler = toneOf(jpeg(5, 7))!;
    const lifted = toneOf(jpeg(40, 0))!;
    expect(watch().after('a', paler, 'tones')).toBeUndefined();
    expect(watch().after('a', lifted, 'tones')).toBeUndefined();
    expect(watch().after('a', paler, 'tones', true)).toContain('near white now');
    expect(watch().after('a', lifted, 'tones', true)).toContain('blacks have turned gray');
    // An edit that harms nothing stays quiet for a strict one too.
    expect(watch().after('a', toneOf(good)!, 'tones', true)).toBeUndefined();
  });

  it('counts a white page as new content, and an edit after it from there', () => {
    const w = watch();
    expect(w.after('a', toneOf(washed)!, 'content')).toBeUndefined();
    expect(w.after('a', toneOf(washed)!, 'tones')).toBeUndefined();
    expect(w.after('a', toneOf(jpeg(5, 60))!, 'tones')).toContain('washing out');
  });

  it('does not blame an edit for what an undo brought back', () => {
    // A bright sky, cropped off, and the crop undone.
    const w = new ToneWatch();
    w.looked('a', toneOf(washed)!);
    expect(w.after('a', start, 'slight')).toBeUndefined();
    expect(w.after('a', toneOf(washed)!, 'anew')).toBeUndefined();
    expect(w.after('a', toneOf(washed)!, 'tones')).toBeUndefined();
  });

  it('blames only the call that made it worse', () => {
    const w = watch();
    w.after('a', toneOf(jpeg(5, 60))!, 'tones');
    expect(w.after('a', toneOf(jpeg(5, 50))!, 'tones')).toBeUndefined();
  });

  it('keeps a bounded number of photos', () => {
    const w = watch();
    for (let i = 0; i < 100; i++) w.looked(`p${i}`, start);
    expect(w.knows('a')).toBe(false);
    expect(w.knows('p99')).toBe(true);
  });

  it('compares with nothing when the photo was never seen before the edit', () => {
    expect(new ToneWatch().after('a', toneOf(washed)!, 'tones')).toBeUndefined();
  });

  it('knows which calls change the tones and which bring new content', () => {
    expect(moves('add_adjustment', 'curves')).toBe('tones');
    const all = Object.entries(SHOWS).flatMap(([v, ops]) => ops.map((op) => [v, op] as const));
    const that = (did: string) =>
      new Set(all.filter(([v, op]) => moves(v, op) === did).map(([v]) => v));
    expect([...that('tones')].sort()).toEqual([
      'add_adjustment',
      'add_effect',
      'develop',
      'match_layer',
      'relight',
    ]);
    // What may take an edit back or change its reach is compared from there on.
    for (const v of ['history', 'layer', 'layer_mask', 'manage_filters'])
      expect(that('anew')).toContain(v);
    expect(moves('add_adjustment', 'invert')).toBe('anew');
    expect(moves('add_effect', 'gaussian_blur')).toBe('slight');
    expect(moves('place_image', 'default')).toBe('content');
    expect(moves('product_shot', 'default')).toBe('content');
    expect(together([])).toBeUndefined();
    expect(moves('crop', 'default')).toBe('framing');
    expect(together(['tones', 'content'])).toBe('content');
    expect(together(['tones', 'anew'])).toBe('anew');
    // Cropped and brightened in one list: the brightening is still told.
    expect(together([moves('crop', 'default'), 'tones'])).toBe('tones');
  });

  it('puts the words before the picture and beside a warning there is', () => {
    const image = { type: 'image' as const, data: '', mimeType: 'image/jpeg' };
    const r = withTone({ content: [image], structuredContent: { warning: 'One.' } }, 'Two.');
    expect(r.content.map((c) => c.type)).toEqual(['text', 'image']);
    expect(r.structuredContent!.warning).toBe('One. Two.');
  });
});

/** An editor whose photo looks as `now` says. */
function engine(previewsAllowed = () => true) {
  const state = { now: good, other: good };
  let edits = 0;
  const run = (result: ToolResult, by = 0) => ({
    tool: 'stand_in',
    run: async () => {
      edits += by;
      return result;
    },
  });
  const edit = run({ content: [] }, 1);
  const adapter: EditorAdapter = {
    editor: 'photoshop',
    presenceTool: 'ps_ping',
    present: () => true,
    listDocuments: async () => [{ id: '7', name: 'a', active: true }],
    focus: async () => {},
    undoable: () => edits,
    bindings: {
      open_photo: { default: run({ content: [], structuredContent: { document: 'ps:7' } }) },
      add_adjustment: { curves: edit, exposure: edit, invert: edit },
      close_photo: { default: run({ content: [] }) },
      place_image: { file: run({ content: [] }) },
      history: { undo: run({ content: [], structuredContent: { undone: 1 } }, -1) },
      crop: { default: run({ content: [] }) },
      preview: {
        default: {
          tool: 'stand_in',
          run: async (_a, ctx) => {
            const jpg = ctx.doc?.id === '8' ? state.other : state.now;
            return {
              content: [{ type: 'image', data: jpg.toString('base64'), mimeType: 'image/jpeg' }],
            };
          },
        },
      },
    },
  };
  const e = new VerbEngine({
    adapters: [adapter],
    invoke: async () => ({ content: [] }),
    has: () => true,
    previewsAllowed,
  });
  const call = (verb: string, args: Args) => e.call(verbNamed(verb), args);
  return { e, state, call };
}
const EXPOSURE = { type: 'exposure', exposure: 1, document: 'ps:7' };
const warningOf = (r: ToolResult) => r.structuredContent?.warning as string | undefined;

describe('through the engine', () => {
  it.each(['open_photo', 'preview'])('warns after an edit, from the photo %s showed', async (v) => {
    const { state, call } = engine();
    await call(v, v === 'preview' ? { document: 'ps:7' } : { file_path: 'C:/Photos/a.jpg' });
    state.now = washed;
    const r = await call('add_adjustment', EXPOSURE);
    expect(r.isError, JSON.stringify(r.content)).toBeFalsy();
    expect(warningOf(r)).toContain('near white now');
  });

  it('does not take a close look at one part for the photo', async () => {
    const { state, call } = engine();
    state.now = washed;
    await call('preview', {
      document: 'ps:7',
      region: { x: 0, y: 0, width: 10, height: 10 },
    });
    state.now = good;
    await call('preview', { document: 'ps:7' });
    state.now = washed;
    expect(warningOf(await call('add_adjustment', EXPOSURE))).toContain('near white now');
  });

  it('starts over for a photo that was closed and opened again', async () => {
    const { state, call } = engine();
    await call('open_photo', { file_path: 'C:/Photos/a.jpg' });
    await call('close_photo', { document: 'ps:7' });
    state.now = washed;
    await call('open_photo', { file_path: 'C:/Photos/b.jpg' });
    expect(warningOf(await call('add_adjustment', EXPOSURE))).toBeUndefined();
  });

  it('warns at the end of a list of steps', async () => {
    const { e, state, call } = engine();
    await call('open_photo', { file_path: 'C:/Photos/a.jpg' });
    const r = await e.withOnePicture(async () => {
      state.now = washed;
      const step = await call('add_adjustment', EXPOSURE);
      expect(warningOf(step)).toBeUndefined();
      return { content: [{ type: 'text', text: 'done' }] };
    });
    expect(warningOf(r)).toContain('near white now');
  });

  it('puts new content in a list down to its own photo, whichever comes last', async () => {
    for (const last of ['ps:7', 'ps:8']) {
      const { e, state, call } = engine();
      await call('preview', { document: 'ps:7' });
      await call('preview', { document: 'ps:8' });
      const r = await e.withOnePicture(async () => {
        const placed = await call('place_image', {
          file_path: 'C:/Photos/page.png',
          document: 'ps:7',
        });
        expect(placed.isError, JSON.stringify(placed)).toBeFalsy();
        state.now = washed;
        await call('add_adjustment', { ...EXPOSURE, document: 'ps:8' });
        if (last === 'ps:7') await call('add_adjustment', EXPOSURE);
        return { content: [] };
      });
      expect(warningOf(r), last).toBeUndefined();
      expect(warningOf(await call('add_adjustment', EXPOSURE)), last).toBeUndefined();
    }
  });

  it.each([false, true])(
    'puts a crop in a list down to its own photo when another comes last (brightened too: %s)',
    async (brightened) => {
      const { e, state, call } = engine();
      await call('preview', { document: 'ps:7' });
      await e.withOnePicture(async () => {
        const region = { x: 0, y: 0, width: 50, height: 50 };
        const cropped = await call('crop', { region, document: 'ps:7' });
        expect(cropped.isError, JSON.stringify(cropped)).toBeFalsy();
        if (brightened) await call('add_adjustment', EXPOSURE);
        state.now = washed;
        await call('add_adjustment', { ...EXPOSURE, document: 'ps:8' });
        return { content: [] };
      });
      expect(warningOf(await call('add_adjustment', EXPOSURE))).toBeUndefined();
    }
  );

  it.each([
    ['invert', undefined],
    ['exposure', 'near white now'],
  ])('compares an edit in place of %s with the right start', async (first, says) => {
    // An inverted photo is no start to compare with; one that was brightened keeps its own.
    const { state, call } = engine();
    state.now = first === 'invert' ? washed : good;
    await call('open_photo', { file_path: 'C:/Photos/a.jpg' });
    if (first === 'invert') state.now = good;
    const args = first === 'invert' ? { type: 'invert', document: 'ps:7' } : EXPOSURE;
    await call('add_adjustment', args);
    state.now = washed;
    const r = await call('add_adjustment', { ...EXPOSURE, exposure: 2, replace_last: true });
    expect(r.structuredContent?.replaced, JSON.stringify(r)).toBe(true);
    if (says) expect(warningOf(r)).toContain(says);
    else expect(warningOf(r)).toBeUndefined();
  });

  it('starts over for a photo a list opens under a number used before', async () => {
    const { e, state, call } = engine();
    await call('open_photo', { file_path: 'C:/Photos/a.jpg' });
    state.now = washed;
    const r = await e.withOnePicture(async () => {
      await call('open_photo', { file_path: 'C:/Photos/b.jpg' });
      await call('add_adjustment', EXPOSURE);
      return { content: [] };
    });
    expect(warningOf(r)).toBeUndefined();
  });

  it('does not blame the edit after an undo', async () => {
    const { state, call } = engine();
    await call('open_photo', { file_path: 'C:/Photos/a.jpg' });
    state.now = washed;
    await call('history', { op: 'undo', document: 'ps:7' });
    expect(warningOf(await call('add_adjustment', EXPOSURE))).toBeUndefined();
  });

  it('forgets a photo its host gave another number', async () => {
    const { e, state, call } = engine();
    await call('open_photo', { file_path: 'C:/Photos/a.jpg' });
    e.moveDocument({ editor: 'photoshop', id: '7' }, { editor: 'photoshop', id: '9' });
    state.now = washed;
    expect(warningOf(await call('add_adjustment', EXPOSURE))).toBeUndefined();
  });

  it('measures nothing while pictures are off', async () => {
    let allowed = false;
    const { state, call } = engine(() => allowed);
    await call('preview', { document: 'ps:7' });
    allowed = true;
    state.now = washed;
    expect(warningOf(await call('add_adjustment', EXPOSURE))).toBeUndefined();
  });
});
