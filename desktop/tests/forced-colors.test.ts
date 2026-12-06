import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../src/app.css', import.meta.url), 'utf8');
const block = css.slice(css.indexOf('@media (forced-colors: active)'));

describe('forced colors (Windows high contrast)', () => {
  it('keeps the switches visible with a border and system-colour knob', () => {
    expect(block).toContain("[role='switch']");
    expect(block).toMatch(/border: 2px solid CanvasText/);
    expect(block).toMatch(/background: Highlight/);
    expect(block).toMatch(/background: HighlightText/);
  });
  it('marks the current page by aria-current', () => {
    expect(block).toMatch(/\[aria-current='page'\][^}]*outline: 2px solid Highlight/);
  });
});
