import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import { readFileSync } from 'node:fs';
import ChoiceList from '../src/lib/ChoiceList.svelte';
import { choiceParts, keyMove, typedRow, typedText, TYPING_MS } from '../src/lib/choice-list';

describe('the keys of a dropdown', () => {
  it('open it when it is closed, and leave other keys to the page', () => {
    for (const key of ['ArrowDown', 'ArrowUp', 'Enter', ' ']) expect(keyMove(key, false, 2, 5)).toEqual({ open: true, at: 2 });
    for (const key of ['Escape', 'Tab', 'Home']) expect(keyMove(key, false, 2, 5)).toBeNull();
  });

  it('move through an open list and stop at its ends', () => {
    expect(keyMove('ArrowDown', true, 2, 5)).toEqual({ open: true, at: 3 });
    expect(keyMove('ArrowDown', true, 4, 5)).toEqual({ open: true, at: 4 });
    expect(keyMove('ArrowUp', true, 0, 5)).toEqual({ open: true, at: 0 });
    expect(keyMove('PageDown', true, 2, 5)).toEqual({ open: true, at: 4 });
    expect(keyMove('PageUp', true, 2, 5)).toEqual({ open: true, at: 0 });
    expect(keyMove('Home', true, 3, 5)).toEqual({ open: true, at: 0 });
    expect(keyMove('End', true, 1, 5)).toEqual({ open: true, at: 4 });
  });

  it('take a row, or close the list; Tab takes the row and still moves the focus on', () => {
    expect(keyMove('Enter', true, 3, 5)).toEqual({ take: 3 });
    expect(keyMove(' ', true, 3, 5)).toEqual({ take: 3 });
    expect(keyMove('Escape', true, 3, 5)).toEqual({ close: true });
    expect(keyMove('Tab', true, 3, 5)).toEqual({ take: 3, passOn: true });
  });

  it('add up to typed text until a pause, and a space adds only to text', () => {
    expect(typedText('', 5000, 'c')).toBe('c');
    expect(typedText('c', TYPING_MS - 1, 'o')).toBe('co');
    expect(typedText('c', TYPING_MS, 'o')).toBe('o');
    expect(typedText('the', TYPING_MS - 1, ' ')).toBe('the ');
    expect(typedText('the', TYPING_MS, ' ')).toBeNull();
    expect(typedText('', 0, ' ')).toBeNull();
    for (const key of ['Enter', 'Tab', 'ArrowDown']) expect(typedText('c', 0, key)).toBeNull();
  });

  it('find a row by its first letters', () => {
    const labels = ['Choose...', 'Cinematographer: a', 'Retoucher: b', 'Colorist: c'];
    expect(typedRow(labels, 'r', 0)).toBe(2);
    expect(typedRow(labels, 'c', 1)).toBe(3);
    expect(typedRow(labels, 'cc', 3)).toBe(0);
    expect(typedRow(labels, 'col', 0)).toBe(3);
    expect(typedRow(labels, 'x', 0)).toBe(-1);
    expect(typedRow(['Choose...', 'The Colorist: c', 'The Retoucher: b'], 'r', 0)).toBe(2);
    expect(typedRow(['Choose...', 'The Colorist: c', 'The Retoucher: b'], 'the r', 0)).toBe(2);
  });
});

it('splits a short name from its sentence, and leaves a plain sentence whole', () => {
  expect(choiceParts('Retoucher: the skin, then the eyes.')).toEqual({ name: 'Retoucher', note: 'the skin, then the eyes.' });
  expect(choiceParts('I leave the light as it is.').name).toBe('');
  expect(choiceParts('No fake sky. Keep it believable: the second look rewards.').name).toBe('');
});

it('shows the chosen answer in full on the closed field', () => {
  const label = 'Retoucher: the skin first, then the eyes, then everything that pulls away from the face.';
  const props = { options: [{ value: 'retoucher', label }], empty: 'Choose...', labelledby: 'ask-eye', testid: 'sel-eye' };
  const picked = render(ChoiceList, { props: { ...props, value: 'retoucher' } }).body;
  expect(picked).toContain('everything that pulls away from the face.');
  expect(picked).toContain('role="combobox"');
  expect(picked).toContain('aria-expanded="false"');
  expect(render(ChoiceList, { props: { ...props, value: '' } }).body).toContain('Choose...');
});

it('keeps the native dropdown, which cannot wrap, out of the mindset builder', () => {
  expect(readFileSync(new URL('../src/screens/Mindsets.svelte', import.meta.url), 'utf8')).not.toContain('<select');
});
