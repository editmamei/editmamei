import { describe, expect, it } from 'vitest';
import { COCO_LABELS, knownObject, unknownObject } from '@editmamei/detection/object-labels.ts';

describe('the object finder’s words', () => {
  it('knows each of its own labels, however spaced, and in the plural', () => {
    for (const l of COCO_LABELS) expect(knownObject(l)).toBe(l);
    expect(knownObject('Dining Table')).toBe('diningtable');
    expect(knownObject('potted_plant')).toBe('pottedplant');
    expect(knownObject('cars')).toBe('car');
    expect(knownObject('skis')).toBe('skis');
  });

  it('takes another name for the same thing', () => {
    expect(knownObject('couch')).toBe('sofa');
    expect(knownObject('airplanes')).toBe('aeroplane');
    expect(knownObject('TV')).toBe('tvmonitor');
  });

  it('does not take a narrower or a described thing for the thing, but says what to try', () => {
    for (const [words, near] of [
      ['red car', 'car'],
      ['woman', 'person'],
      ['the man on the left', undefined],
      ['wooden tables', 'diningtable'],
    ] as const) {
      expect(knownObject(words)).toBeUndefined();
      expect(unknownObject(words)).toContain(`"${words}" is not one of them`);
      if (near) expect(unknownObject(words)).toContain(`Try "${near}"`);
    }
  });

  it('lists what it knows when nothing is near', () => {
    expect(knownObject('lighthouse')).toBeUndefined();
    expect(unknownObject('lighthouse')).toContain('toothbrush.');
    expect(unknownObject('')).toContain('person, ');
  });
});
