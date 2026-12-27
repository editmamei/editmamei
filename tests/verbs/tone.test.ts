/**
 * An edit that washes out the light parts of a photo, or turns its blacks gray, is told so with the
 * numbers. Held on made pictures: a dark band, a gray one and a white one, each a share of the frame.
 */
import { encode } from 'jpeg-js';
import { describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { both, moves, toneOf, ToneWatch, withTone } from '@editmamei/verbs/correct/tone.ts';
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
    expect(w.after('a', start, undefined)).toBeUndefined();
    expect(w.after('a', toneOf(washed)!, 'tones')).toBeTruthy();
  });

  it('says blacks that turned gray, not blacks that were gray', () => {
    expect(watch().after('a', toneOf(hazy)!, 'tones')).toContain('blacks have turned gray');
    const foggy = new ToneWatch();
    foggy.looked('a', toneOf(hazy)!);
    expect(foggy.after('a', toneOf(hazy)!, 'tones')).toBeUndefined();
  });

  it('counts a white page as new content, and an edit after it from there', () => {
    const w = watch();
    expect(w.after('a', toneOf(washed)!, 'content')).toBeUndefined();
    expect(w.after('a', toneOf(washed)!, 'tones')).toBeUndefined();
    expect(w.after('a', toneOf(jpeg(5, 60))!, 'tones')).toContain('washing out');
  });

  it('compares with nothing when the photo was never seen before the edit', () => {
    expect(new ToneWatch().after('a', toneOf(washed)!, 'tones')).toBeUndefined();
  });

  it('knows which calls change the tones and which bring new content', () => {
    expect(moves('add_adjustment', 'curves')).toBe('tones');
    expect(moves('add_effect', 'gaussian_blur')).toBeUndefined();
    expect(moves('place_image', 'default')).toBe('content');
    expect(moves('history', 'undo')).toBeUndefined();
    expect(both('tones', undefined)).toBe('tones');
    expect(both('tones', 'content')).toBe('content');
    // Cropped and brightened in one list: the brightening is still told.
    expect(both(moves('crop', 'default'), 'tones')).toBe('tones');
    expect(both('tones', moves('crop', 'default'))).toBe('tones');
  });

  it('puts the words before the picture and beside a warning there is', () => {
    const image = { type: 'image' as const, data: '', mimeType: 'image/jpeg' };
    const r = withTone({ content: [image], structuredContent: { warning: 'One.' } }, 'Two.');
    expect(r.content.map((c) => c.type)).toEqual(['text', 'image']);
    expect(r.structuredContent!.warning).toBe('One. Two.');
  });
});

/** An editor whose photo looks as `now` says. */
function engine() {
  const state = { now: good };
  const run = (result: ToolResult) => ({ tool: 'stand_in', run: async () => result });
  const adapter: EditorAdapter = {
    editor: 'photoshop',
    presenceTool: 'ps_ping',
    present: () => true,
    listDocuments: async () => [{ id: '7', name: 'a', active: true }],
    focus: async () => {},
    bindings: {
      open_photo: { default: run({ content: [], structuredContent: { document: 'ps:7' } }) },
      add_adjustment: { curves: run({ content: [] }), exposure: run({ content: [] }) },
      close_photo: { default: run({ content: [] }) },
      preview: {
        default: {
          tool: 'stand_in',
          run: async () => ({
            content: [
              { type: 'image', data: state.now.toString('base64'), mimeType: 'image/jpeg' },
            ],
          }),
        },
      },
    },
  };
  const e = new VerbEngine({
    adapters: [adapter],
    invoke: async () => ({ content: [] }),
    has: () => true,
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
});
