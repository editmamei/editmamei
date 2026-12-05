import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { EMPTY_CATALOG, lightSteps, loadTeasers, parseCatalog, shortLine, teaserImage } from '../src/lib/teasers';
// @ts-expect-error plain script module
import { buildCatalog, pictureFor } from '../scripts/mindset-teasers-lib.mjs';

const GOOD = JSON.stringify({
  version: 1,
  eyeQuestion: { ask: 'What do you look at first?', options: [{ value: 'a', name: 'A', note: 'n' }, { value: '', name: 'bad', note: '' }] },
  mindsets: [
    { id: 'a', name: 'A', line: 'looks', eye: { name: 'A', note: 'eye note' }, light: { name: 'L', note: 'light note' }, before: 'a-before.jpg', after: 'a-after.jpg' },
    { id: 'b', name: 'B', line: '', eye: {}, light: {}, before: '../x.jpg', after: 'b-after.jpg' },
    { name: 'no id' },
    null
  ]
});

describe('parseCatalog', () => {
  it('reads a good catalog and keeps a picture pair only when both names are plain', () => {
    const c = parseCatalog(GOOD);
    expect(c.mindsets.map((m) => m.id)).toEqual(['a', 'b']);
    expect(c.mindsets[0]).toMatchObject({ before: 'a-before.jpg', after: 'a-after.jpg', light: { name: 'L', note: 'light note' } });
    expect(c.mindsets[1].before).toBeUndefined();
    expect(c.mindsets[1].after).toBeUndefined();
    expect(c.eyeQuestion.options).toEqual([{ value: 'a', name: 'A', note: 'n' }]);
  });

  it('gives the empty catalog for missing or broken text', () => {
    for (const bad of [null, undefined, '', 'not json', '[]', '42']) expect(parseCatalog(bad as string).mindsets).toEqual([]);
    expect(parseCatalog(null)).toBe(EMPTY_CATALOG);
  });
});

describe('loadTeasers', () => {
  beforeEach(() => invoke.mockReset());

  it('returns the bundled catalog', async () => {
    invoke.mockResolvedValueOnce(GOOD);
    expect((await loadTeasers()).mindsets).toHaveLength(2);
    expect(invoke).toHaveBeenCalledWith('mindset_teasers');
  });

  it('shows an empty state when the build has no catalog, or the command fails', async () => {
    invoke.mockResolvedValueOnce(null);
    expect((await loadTeasers()).mindsets).toEqual([]);
    invoke.mockRejectedValueOnce(new Error('no'));
    expect((await loadTeasers()).mindsets).toEqual([]);
  });

  it('asks for a picture once and returns null when it is not there', async () => {
    invoke.mockResolvedValue(null);
    expect(await teaserImage('zz-before.png')).toBeNull();
    await teaserImage('zz-before.png');
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('mindset_teaser_image', { file: 'zz-before.png' });
  });
});

describe('shortLine', () => {
  it('keeps the first clause and trims long ones at a word', () => {
    expect(shortLine('Where the light falls; and more.')).toBe('Where the light falls');
    expect(shortLine('The subject (the people, the view)')).toBe('The subject');
    const long = shortLine('word '.repeat(40));
    expect(long.length).toBeLessThanOrEqual(73);
    expect(long.endsWith('...')).toBe(true);
  });
});

describe('the catalog script', () => {
  const questions = [
    { key: 'eye', ask: 'Eye?', options: [{ value: 'x', label: 'The X: looks at x' }] },
    { key: 'light', ask: 'Light?', options: [{ value: 'x', label: 'The X: Brighten (it)' }] }
  ];

  it('writes only the eye and light answers, and names a picture pair when both files exist', async () => {
    const c = await buildCatalog({ questions, answersFor: async () => ({ light: 'x', frame: 'x' }), images: ['x-before.jpg', 'x-after.webp'] });
    expect(c.mindsets).toEqual([
      { id: 'x', name: 'The X', line: 'looks at x', eye: { name: 'The X', note: 'looks at x' }, light: { name: 'The X', note: 'Brighten (it)' }, before: 'x-before.jpg', after: 'x-after.webp' }
    ]);
    const none = await buildCatalog({ questions, answersFor: async () => ({ light: 'x' }), images: ['x-before.jpg'] });
    expect(none.mindsets[0].before).toBeUndefined();
  });

  it('refuses an engine that did not return the questions', async () => {
    await expect(buildCatalog({ questions: [], answersFor: async () => ({}) })).rejects.toThrow();
  });

  it('finds pictures by id and side only', () => {
    expect(pictureFor(['a-before.PNG', 'ab-before.png'], 'a', 'before')).toBe('a-before.PNG');
    expect(pictureFor(['a-before.gif'], 'a', 'before')).toBeUndefined();
    expect(pictureFor(['a-beforexpng'], 'a', 'before')).toBeUndefined();
  });
});

describe('lightSteps', () => {
  it('lists the light steps one per line, each with what it looks at', () => {
    expect(
      lightSteps('Brighten the subject (Whether the subject is bright enough.); Clear and crisp (How much of the phone look to take away: noise, haze.)')
    ).toEqual([
      { name: 'Brighten the subject', note: 'Whether the subject is bright enough.' },
      { name: 'Clear and crisp', note: 'How much of the phone look to take away: noise, haze.' }
    ]);
  });
  it('keeps a semicolon or bracket inside a note, and takes plain text as one step', () => {
    expect(lightSteps('Shape (key; fill (soft))')).toEqual([{ name: 'Shape', note: 'key; fill (soft)' }]);
    expect(lightSteps('Honest tone')).toEqual([{ name: 'Honest tone', note: '' }]);
    expect(lightSteps('')).toEqual([]);
  });
});
