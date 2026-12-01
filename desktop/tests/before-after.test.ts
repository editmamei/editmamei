import { describe, expect, it } from 'vitest';
import { clampPct, nudge, pctFromPointer } from '../src/lib/before-after';

describe('before and after slider', () => {
  it('clamps to 0..100 and falls back to the middle for nonsense', () => {
    expect(clampPct(-5)).toBe(0);
    expect(clampPct(140)).toBe(100);
    expect(clampPct(37)).toBe(37);
    expect(clampPct(NaN)).toBe(50);
  });

  it('turns a pointer position into a percentage of the box', () => {
    expect(pctFromPointer(150, 100, 200)).toBe(25);
    expect(pctFromPointer(50, 100, 200)).toBe(0);
    expect(pctFromPointer(900, 100, 200)).toBe(100);
    expect(pctFromPointer(10, 0, 0)).toBe(50);
  });

  it('moves with the arrow keys and jumps with Home and End', () => {
    expect(nudge(50, 'ArrowRight')).toBe(55);
    expect(nudge(50, 'ArrowLeft')).toBe(45);
    expect(nudge(98, 'ArrowRight')).toBe(100);
    expect(nudge(2, 'ArrowLeft')).toBe(0);
    expect(nudge(40, 'Home')).toBe(0);
    expect(nudge(40, 'End')).toBe(100);
    expect(nudge(40, 'a')).toBe(40);
  });
});
