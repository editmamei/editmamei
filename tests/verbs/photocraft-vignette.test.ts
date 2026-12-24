/** The vignette's settings as PhotoCraft's, and back. */
import { describe, expect, it } from 'vitest';
import { vignetteFor, vignetteFrom } from '@editmamei/verbs/families/adjust/photocraft-vignette.ts';

const ALL = [0, 5, 12.5, 25, 37.5, 50, 62.5, 75, 87.5, 100];

describe('a vignette’s settings on PhotoCraft', () => {
  it('read back as they were given, to a tenth, and stay within what PhotoCraft takes', () => {
    const wrong: string[] = [];
    for (const amount of [0.1, ...ALL.slice(1), 99.9])
      for (const midpoint of ALL)
        for (const feather of ALL) {
          const own = vignetteFor({ amount, midpoint, feather });
          const back = vignetteFrom(own);
          const same =
            back.amount === amount && back.midpoint === midpoint && back.feather === feather;
          if (!same || Object.values(own).some((v) => !(v >= 0 && v <= 100))) {
            wrong.push(JSON.stringify({ amount, midpoint, feather, own, back }));
          }
        }
    expect(wrong).toEqual([]);
  });

  it('are none for an amount of 0', () => {
    expect(vignetteFor({ amount: 0, midpoint: 50, feather: 50 }).amount).toBe(0);
  });

  it('are read from any filter as settings the verb takes', () => {
    expect(vignetteFrom({ feather: 85 }).amount).toBe(0);
    for (const amount of [0, 45, 100, 400])
      for (const midpoint of ALL)
        for (const feather of ALL)
          for (const v of Object.values(vignetteFrom({ amount, midpoint, feather }))) {
            expect(v >= 0 && v <= 100).toBe(true);
          }
  });
});
