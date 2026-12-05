import { describe, expect, it } from 'vitest';
import { castFrom, chipLabel, facetRows, formProblems, mindsetSlug, newForm, saveArgs, toggleMany, withBaseAnswers, wordRows, type BuilderQuestion } from '../src/lib/mindsets';

const Q: BuilderQuestion[] = [
  {
    key: 'eye',
    ask: 'What do you look at first?',
    kind: 'one',
    optional: false,
    options: [
      { value: 'documentarian', label: 'The Documentarian: the moment' },
      { value: 'retoucher', label: 'The Retoucher: the skin' }
    ]
  },
  {
    key: 'styles',
    ask: 'Which looks?',
    kind: 'many',
    max: 2,
    optional: false,
    options: [
      { value: 'a', label: 'A (X): one' },
      { value: 'b', label: 'B (X): two' },
      { value: 'c', label: 'C (X): three' }
    ]
  },
  { key: 'intensity', ask: 'How strong?', kind: 'one', optional: true, options: [{ value: 'light', label: 'light' }] },
  { key: 'creed', ask: 'Creed?', kind: 'words', max: 10, optional: true }
];

describe('castFrom', () => {
  it('lists the built-ins from the eye question', () => {
    expect(castFrom(Q)).toEqual([
      { id: 'documentarian', name: 'The Documentarian', line: 'the moment' },
      { id: 'retoucher', name: 'The Retoucher', line: 'the skin' }
    ]);
  });
});

describe('newForm and saveArgs', () => {
  it('prefills a tuned form with real options and leaves others blank', () => {
    const f = newForm(Q, 'retoucher', { eye: 'retoucher', styles: ['a', 'zzz'], intensity: 'bold' });
    expect(f.answers).toEqual({ eye: 'retoucher', styles: ['a'], intensity: '', creed: '' });
  });
  it('sends only what changed when tuning', () => {
    const base = { eye: 'retoucher', styles: ['a'] };
    const f = newForm(Q, 'retoucher', base);
    f.name = ' Desktop-Test ';
    f.answers.eye = 'documentarian';
    f.answers.creed = ' my words ';
    expect(saveArgs(f, Q, base)).toEqual({
      op: 'save',
      name: 'desktop-test',
      from: 'retoucher',
      eye: 'documentarian',
      creed: 'my words'
    });
  });
  it('sends every answer from scratch, and the default flag', () => {
    const f = newForm(Q, null);
    f.name = 'mine';
    f.answers.eye = 'retoucher';
    f.answers.styles = ['a', 'b'];
    f.isDefault = true;
    expect(saveArgs(f, Q)).toEqual({ op: 'save', name: 'mine', eye: 'retoucher', styles: ['a', 'b'], default: true });
  });
});

describe('formProblems', () => {
  it('needs a slug name and, from scratch, every required answer', () => {
    const f = newForm(Q, null);
    expect(formProblems(f, Q)).toHaveLength(3);
    f.name = 'ok-name';
    f.answers.eye = 'retoucher';
    f.answers.styles = ['a'];
    expect(formProblems(f, Q)).toEqual([]);
  });
  it('asks nothing of a tuned form but a name, and holds the word caps', () => {
    const f = newForm(Q, 'retoucher');
    f.name = 'x';
    expect(formProblems(f, Q)).toEqual([]);
    f.answers.creed = 'a'.repeat(11);
    expect(formProblems(f, Q)).toHaveLength(1);
    f.name = '!!!';
    expect(formProblems(f, Q)).toHaveLength(2);
    f.name = 'Golden hour streets';
    expect(formProblems(f, Q)).toHaveLength(1);
  });
});

describe('mindsetSlug', () => {
  it('saves a name as typed under its file name', () => {
    expect(mindsetSlug('Golden hour streets')).toBe('golden-hour-streets');
    expect(mindsetSlug('  Café au lait! ')).toBe('cafe-au-lait');
    expect(mindsetSlug('street-light')).toBe('street-light');
    expect(mindsetSlug('---')).toBe('');
    expect(mindsetSlug('a'.repeat(39) + ' b')).toBe('a'.repeat(39));
  });
  it('sends the file name to the engine', () => {
    const f = newForm(Q, 'retoucher');
    f.name = 'My Retouch';
    expect(saveArgs(f, Q)).toMatchObject({ op: 'save', name: 'my-retouch' });
  });
});

describe('toggleMany', () => {
  it('adds in order, removes, and stops at the limit', () => {
    expect(toggleMany([], 'a', 2)).toEqual(['a']);
    expect(toggleMany(['a', 'b'], 'c', 2)).toEqual(['a', 'b']);
    expect(toggleMany(['a', 'b'], 'a', 2)).toEqual(['b']);
  });
});

describe('chipLabel', () => {
  it('shows an intensity sentence as a short word, and keeps short labels', () => {
    expect(
      chipLabel({ value: 'light', label: "Strength: light. The moves stay gentle, about 0.6 of the style's usual size." })
    ).toBe('Light');
    expect(chipLabel({ value: 'moderate', label: 'Strength: moderate, the style as designed.' })).toBe('Moderate');
    expect(chipLabel({ value: 'leave', label: 'Leave skin' })).toBe('Leave skin');
  });
});

describe('mindset card rows', () => {
  it('names each answer and says what it means', () => {
    const rows = facetRows(Q, { eye: 'retoucher', styles: ['a', 'zzz'], intensity: 'light', frame: '' });
    expect(rows.map((r) => r.key)).toEqual(['eye', 'styles', 'intensity']);
    expect(rows[0]).toMatchObject({ title: 'Eye', value: 'The Retoucher', note: 'The skin' });
    expect(rows[1].value).toBe('A (X), zzz');
  });

  it('keeps own-words answers in order and skips blanks', () => {
    expect(wordRows({ voice: 'warm', creed: ' a photo is a moment ', never: '  ' })).toEqual([
      { key: 'creed', title: 'Belief', text: 'a photo is a moment' },
      { key: 'voice', title: 'Voice', text: 'warm' }
    ]);
  });

  it('fills what a tuned mindset left out from its built-in', () => {
    expect(withBaseAnswers({ eye: 'retoucher', frame: undefined }, { eye: 'documentarian', frame: 'documentarian' })).toMatchObject({
      eye: 'retoucher',
      frame: 'documentarian'
    });
  });
});
