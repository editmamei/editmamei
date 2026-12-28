/**
 * An edit that names what it is for (src/verbs/correct/target.ts): the thing is selected for that
 * one call, the person's own selection comes back, and nothing changes when it isn't found.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { setPathPlatformForTests } from '@editmamei/utils/local-path.ts';
import { useSessionLogSandbox } from '../fixtures/session-log-sandbox.ts';
import { engineCall, type Outcome } from './engine-call.ts';
import { PROBED, type Args } from './probe.ts';

setPathPlatformForTests('win32');
afterAll(() => setPathPlatformForTests(undefined));
useSessionLogSandbox();

const [photoshop, gimp, photocraft] = PROBED as [
  (typeof PROBED)[number],
  (typeof PROBED)[number],
  (typeof PROBED)[number],
];
const main = () => ({ content: [{ type: 'text' as const, text: 'ok' }], structuredContent: {} });
const names = (r: Outcome) => r.ran.map((x) => `${x.verb} ${x.op}`);
const selected = (r: Outcome): Args | undefined =>
  r.ran.find((x) => x.verb === 'select' && x.op !== 'none')?.args;
const brighter = { type: 'exposure', exposure: 0.5 };

describe('an edit on a thing', () => {
  it.each(PROBED.map((e) => [e.editor, e] as const))(
    '%s: is selected for the call, and the selection there was comes back',
    async (_n, editor) => {
      const r = await engineCall(
        editor,
        'add_adjustment',
        { ...brighter, on: 'the dog' },
        { main }
      );
      expect(r.refused, r.text).toBe(false);
      expect(names(r)).toEqual([
        'saved_selection save',
        'select named_object',
        'add_adjustment exposure',
        'saved_selection load',
        'saved_selection delete',
      ]);
      expect(selected(r)).toMatchObject({ label: 'dog', combine: 'replace', feather_px: 1 });
      expect(selected(r)).not.toHaveProperty('invert');
      expect(r.main).toEqual(brighter);
      expect(r.text).toContain('Only on: dog, found at x 100, y 80, 400 x 300 px.');
    }
  );

  it('leaves nothing selected when nothing was', async () => {
    for (const fails of [[], ['select named_object']]) {
      let looks = 0;
      const box = { left: 1, top: 2, right: 11, bottom: 22 };
      const r = await engineCall(
        photocraft,
        'add_adjustment',
        { ...brighter, on: 'dog' },
        {
          main,
          fails,
          photo: { 'inspect selection': () => ({ has_selection: looks++ > 0, bounds: box }) },
        }
      );
      expect(r.refused).toBe(fails.length > 0);
      expect(names(r)).toEqual([
        'select named_object',
        ...(fails.length ? [] : ['add_adjustment exposure']),
        'select none',
      ]);
    }
  });

  it('takes the subject and the sky by their own words', async () => {
    const of = async (on: string) =>
      (await engineCall(photocraft, 'add_adjustment', { ...brighter, on }, { main })).ran.find(
        (x) => x.verb === 'select'
      );
    expect(await of('the main subject')).toMatchObject({ op: 'subject' });
    expect(await of('Sky')).toMatchObject({ op: 'sky' });
    expect(await of('the red car')).toMatchObject({ op: 'named_object', args: { label: 'car' } });
  });

  it('turns around for not_on, for the background and for invert_mask', async () => {
    const of = async (args: Args) =>
      selected(await engineCall(photocraft, 'add_adjustment', { ...brighter, ...args }, { main }));
    expect(await of({ not_on: 'subject' })).toMatchObject({ invert: true });
    expect(await of({ on: 'the background' })).toMatchObject({ invert: true });
    expect(await of({ not_on: 'background' })).not.toHaveProperty('invert');
    expect(await of({ on: 'dog', invert_mask: true })).toMatchObject({
      label: 'dog',
      invert: true,
    });
    expect(await of({ not_on: 'dog', invert_mask: true })).not.toHaveProperty('invert');
  });

  it('never changes anything when the thing is not found, and says what to do', async () => {
    const r = await engineCall(
      photocraft,
      'add_adjustment',
      { ...brighter, on: 'the unicorn' },
      { main, fails: ['select named_object'] }
    );
    expect(r.refused).toBe(true);
    expect(r.main).toBeUndefined();
    expect(names(r)).toEqual([
      'saved_selection save',
      'select named_object',
      'saved_selection load',
      'saved_selection delete',
    ]);
    expect(r.text).toContain('Nothing was changed: unicorn could not be selected.');
    expect(r.text).toContain('select mode=object region=');
  });

  it('leaves the kept selection alone when the editor stops answering', async () => {
    const r = await engineCall(
      photocraft,
      'add_adjustment',
      { ...brighter, on: 'dog' },
      { main, silent: ['select named_object'] }
    );
    expect(r.refused).toBe(true);
    expect(names(r)).toEqual(['saved_selection save', 'select named_object']);
    expect(r.text).toContain('Check the photo');
    expect(r.notDone.join()).toContain('saved_selection load');
  });

  it('runs nothing when the selection there is can’t be read', async () => {
    const r = await engineCall(
      photocraft,
      'add_adjustment',
      { ...brighter, on: 'dog' },
      { main, photo: { 'inspect selection': undefined } }
    );
    expect(r.refused).toBe(true);
    expect(r.ran).toEqual([]);
  });

  it('puts the selection back when the edit itself fails', async () => {
    const r = await engineCall(
      photocraft,
      'add_adjustment',
      { ...brighter, on: 'dog' },
      { main: () => ({ ...main(), isError: true }) }
    );
    expect(r.refused).toBe(true);
    expect(names(r).slice(-2)).toEqual(['saved_selection load', 'saved_selection delete']);
  });
});

describe('the calls around a targeted edit', () => {
  it('run as one with it, where the editor can group them into one undo step', async () => {
    const groups: number[] = [];
    let ran = 0;
    const editor = {
      ...photocraft,
      together: async <T>(run: () => Promise<T>): Promise<T> => {
        const before = ran;
        const result = await run();
        groups.push(ran - before);
        return result;
      },
    };
    const calls = { main: () => (ran++, main()) };
    await engineCall(editor, 'add_adjustment', { ...brighter, on: 'dog' }, calls);
    expect(groups).toEqual([1]);
    await engineCall(editor, 'add_adjustment', brighter, calls);
    expect(groups).toEqual([1]);
  });
});

describe('an install without the model that cuts things out', () => {
  it('says the ways the editor names, not one that needs the same model', async () => {
    const r = await engineCall(
      photocraft,
      'add_adjustment',
      { ...brighter, on: 'dog' },
      { main, fails: ['select named_object'], because: 'No model here. Use mode=polygon.' }
    );
    expect(r.refused).toBe(true);
    expect(r.main).toBeUndefined();
    expect(r.text).toContain('Use mode=polygon. Then send this call without on.');
    expect(r.text).not.toContain('mode=object');
  });
});

describe('a target the action can’t take', () => {
  it('is never left out, as the mask would land on everything', async () => {
    const r = await engineCall(
      photocraft,
      'layer_mask',
      { op: 'gradient', layer: 'Photo', from: [0, 0], to: [0, 90], on: 'dog' },
      { main }
    );
    expect(r.refused).toBe(true);
    expect(r.ran).toEqual([]);
  });
});

describe('a finder goes by plain names', () => {
  it('looks for a red car as a car', async () => {
    const r = await engineCall(
      photoshop,
      'add_adjustment',
      { ...brighter, on: 'the red car' },
      { main }
    );
    expect(r.refused, r.text).toBe(false);
    expect(selected(r)).toMatchObject({ label: 'car' });
    expect(r.text).toContain('Only on: red car (looked for as "car")');
  });

  it('unless the editor says its own takes any words', async () => {
    const r = await engineCall(
      { ...photocraft, findsPhrases: true },
      'add_adjustment',
      { ...brighter, on: 'the red car' },
      { main }
    );
    expect(selected(r)).toMatchObject({ label: 'red car' });
  });

  it.each([
    'the shadow of the dog',
    'the man on the bike',
    "the dog's bowl",
    'grass under a horse',
    'man holding an umbrella',
    'woman wearing backpack',
    'girl walking the dog',
    'barefoot girl walking dog',
    'person who rides a horse',
    'dog beneath the bench',
    'man horse',
  ])('and never takes the last word of "%s"', async (on) => {
    const r = await engineCall(photoshop, 'add_adjustment', { ...brighter, on }, { main });
    expect(selected(r)?.label).toBe(on.replace(/^the /, ''));
  });

  it.each([
    ['the left person', { label: 'person', which: 'leftmost' }],
    ['person on the right', { label: 'person', which: 'rightmost' }],
    ['the biggest car', { label: 'car', which: 'largest' }],
  ])('and reads which one from "%s"', async (on, args) => {
    const photo = { 'select named_object': { found: { of: 3 } } };
    const r = await engineCall(photocraft, 'add_adjustment', { ...brighter, on }, { main, photo });
    expect(r.refused, r.text).toBe(false);
    expect(selected(r)).toMatchObject(args);
  });

  it.each(['the sleeping dog', 'my old brown dog', 'the orange dog'])(
    'but takes it of "%s", where the rest only describes it',
    async (on) => {
      const r = await engineCall(photoshop, 'add_adjustment', { ...brighter, on }, { main });
      expect(selected(r)).toMatchObject({ label: 'dog' });
    }
  );

  it.each(['the biggest red car', 'the red car on the left', 'the cars on the left'])(
    'and asks which when "%s" leaves it open',
    async (on) => {
      const args = { ...brighter, on };
      const several = { 'select named_object': { found: { of: 3 } } };
      const r = await engineCall(photocraft, 'add_adjustment', args, { main, photo: several });
      expect(r.refused).toBe(true);
      expect(r.main).toBeUndefined();
      expect(r.text).toContain('There are 3');
      // With one there, it can only be that one.
      const one = await engineCall(photocraft, 'add_adjustment', args, { main });
      expect(one.refused, one.text).toBe(false);
    }
  );

  it('reads everything but a thing as not that thing', async () => {
    const on = 'everything but the dog';
    const r = await engineCall(photoshop, 'add_adjustment', { ...brighter, on }, { main });
    expect(selected(r)).toMatchObject({ label: 'dog', invert: true });
  });

  it.each([
    ['photoshop', photoshop, { found: 3 }],
    ['photocraft', photocraft, { found: { label: 'dog', of: 3 } }],
  ])('%s: one of several is never picked in silence', async (_n, editor, found) => {
    for (const args of [{ on: 'dogs' }, { on: 'dog' }, { not_on: 'dog' }]) {
      const r = await engineCall(
        editor,
        'add_adjustment',
        { ...brighter, ...args },
        { main, photo: { 'select named_object': found } }
      );
      expect(r.refused).toBe(true);
      expect(r.main).toBeUndefined();
      expect(r.text).toContain('There are 3');
    }
  });

  it('but not when there are several, as it can’t tell which is red', async () => {
    const r = await engineCall(
      photoshop,
      'add_adjustment',
      { ...brighter, on: 'the red car' },
      { main, photo: { 'select named_object': { found: 3 } } }
    );
    expect(r.refused).toBe(true);
    expect(r.main).toBeUndefined();
    expect(r.text).toContain('There are 3 (car)');
    expect(names(r).slice(-2)).toEqual(['saved_selection load', 'saved_selection delete']);
  });
});

describe('the other edits that take a target', () => {
  it('an effect', async () => {
    const r = await engineCall(
      photocraft,
      'add_effect',
      { type: 'gaussian_blur', radius_px: 8, not_on: 'subject' },
      { main }
    );
    expect(r.refused, r.text).toBe(false);
    expect(r.main).toEqual({ type: 'gaussian_blur', radius_px: 8 });
    expect(r.text).toContain('On everything but: subject.');
  });

  it.each(PROBED.map((e) => [e.editor, e] as const))(
    '%s: a mask, drawn from the thing whatever source says',
    async (_n, editor) => {
      const r = await engineCall(
        editor,
        'layer_mask',
        { op: 'create', layer: 'Photo', on: 'dog', source: 'reveal_all' },
        { main }
      );
      expect(r.refused, r.text).toBe(false);
      expect(r.main).toMatchObject({ layer: 'Photo', source: 'selection' });
      expect(r.main).not.toHaveProperty('on');
    }
  );

  it('not a re-tune, whose mask stays as it is', async () => {
    const r = await engineCall(
      photocraft,
      'add_adjustment',
      { ...brighter, edit: 'Exposure 1', on: 'dog' },
      { main }
    );
    expect(names(r)).toEqual(['add_adjustment exposure']);
    expect(r.notDone.join()).toContain('on');
  });

  it('on wins over mask_from_selection false', async () => {
    const r = await engineCall(
      photocraft,
      'add_adjustment',
      { ...brighter, on: 'dog', mask_from_selection: false },
      { main }
    );
    expect(selected(r)).toMatchObject({ label: 'dog' });
    expect(r.main).toEqual(brighter);
    expect(r.adjusted.join()).toMatch(/mask_from_selection not used/);
  });

  it('on beside not_on is asked about, as neither may be dropped', async () => {
    for (const more of [{}, { invert_mask: true }]) {
      const r = await engineCall(
        photocraft,
        'add_adjustment',
        { ...brighter, on: 'car', not_on: 'person', ...more },
        { main }
      );
      expect(r.refused).toBe(true);
      expect(r.ran).toEqual([]);
    }
  });

  it('a field that names nothing is left out, and the answer says so', async () => {
    for (const on of ['', ' ', 'the ']) {
      const r = await engineCall(
        photocraft,
        'add_adjustment',
        { ...brighter, on, not_on: 'dog' },
        { main }
      );
      expect(selected(r)).toMatchObject({ label: 'dog', invert: true });
      expect(r.main).toEqual(brighter);
      expect(r.adjusted.join()).toContain('on left out');
    }
  });

  it('a field that is no text is never dropped, as the edit would land on everything', async () => {
    for (const on of [true, 3, { label: 'dog' }, ['dog', 'cat'], 'this', 'that']) {
      const fails = ['select named_object'];
      const r = await engineCall(
        photocraft,
        'add_adjustment',
        { ...brighter, on },
        { main, fails }
      );
      expect(r.refused, JSON.stringify(on)).toBe(true);
      expect(r.main).toBeUndefined();
    }
    const list = await engineCall(
      photocraft,
      'add_adjustment',
      { ...brighter, on: ['dog'] },
      { main }
    );
    expect(selected(list)).toMatchObject({ label: 'dog' });
  });

  it('says nothing of the old selection when it could not be put back', async () => {
    const r = await engineCall(
      photocraft,
      'add_adjustment',
      { ...brighter, on: 'dog' },
      { main, fails: ['saved_selection load'] }
    );
    expect(r.refused).toBe(false);
    expect(r.text).toContain('Only on: dog');
    expect(r.text).not.toContain('as it was');
    expect(r.notDone.join()).toContain('saved_selection load');
  });

  it('GIMP puts an edit on the subject and on a thing by name', async () => {
    for (const [on, op] of [
      ['subject', 'subject'],
      ['dog', 'named_object'],
    ] as const) {
      const r = await engineCall(gimp, 'add_adjustment', { ...brighter, on }, { main });
      expect(r.refused, on).toBe(false);
      expect(r.main).toEqual(brighter);
      expect(names(r)).toContain(`select ${op}`);
    }
  });

  it('an editor with no subject finder says so before anything changes', async () => {
    const { subject: _none, ...select } = gimp.bindings.select!;
    const plain = { ...gimp, bindings: { ...gimp.bindings, select } };
    const r = await engineCall(plain, 'add_adjustment', { ...brighter, on: 'subject' }, { main });
    expect(r.refused).toBe(true);
    expect(r.main).toBeUndefined();
    expect(r.text).toMatch(/name the thing/i);
  });
});
