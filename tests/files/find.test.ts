import { describe, expect, it } from 'vitest';
import {
  average,
  fit,
  needsFacts,
  partsOf,
  readQuery,
  wordFits,
  type Seen,
} from '../../src/files/find.js';
import { isAppFolder, isLitter, kindOf } from '../../src/files/kinds.js';

const words = (find: string) =>
  readQuery(find).words.map((w) =>
    w.is === 'date' ? w.date : w.is === 'stars' ? w.stars : w.text
  );
const seen = (name: string, over: Partial<Seen> & { day?: string } = {}): Seen => ({
  file: { name, modified: new Date(`${over.day ?? '2020-01-15'}T12:00:00`).getTime() },
  inside: [],
  ...over,
});
const fits = (find: string, s: Seen) => average(wordFits(readQuery(find), s));

describe('the words of a search', () => {
  it('keeps the ones that say something', () => {
    expect(words('the elephant one from my holiday photos')).toEqual(['elephant', 'holiday']);
    expect(words('Please find my newest photo')).toEqual([]);
    expect(readQuery('the oldest boat').oldest).toBe(true);
  });

  it('takes a name apart where a person would', () => {
    expect(partsOf('ourHouse_final-v2 (Copy).JPG')).toEqual([
      ...['our', 'house', 'final', 'v', '2', 'copy', 'jpg'],
    ]);
    expect(partsOf('Café Señor')).toEqual(['cafe', 'senor']);
    expect(partsOf('海边日落')).toEqual(['海边日落']);
  });

  it('knows dates and stars', () => {
    expect(words('march 2024')).toEqual(['-03-', '2024']);
    expect(words('2024-03-09')).toEqual(['2024-03-09']);
    expect(words('2024/03 boat')).toEqual(['2024-03', 'boat']);
    expect(words('5 stars')).toEqual([5]);
    expect(words('a 4-star photo')).toEqual([4]);
    // Not a date: a longer number that only begins like one.
    expect(words('20240309123')).toEqual(['20240309123']);
  });

  it('reads the photos only for what a name cannot tell', () => {
    for (const q of ['square', '5 stars', 'march', 'transparent logo'])
      expect(needsFacts(readQuery(q)), q).toBe(true);
    expect(needsFacts(readQuery('boat raw'))).toBe(false);
  });

  it('takes a size for what is to be made, not for a name', () => {
    expect(words('my Trip folder 1200 pixels wide for my website')).toEqual(['trip', 'website']);
    expect(words('boat 1080x1350 px')).toEqual(['boat']);
    expect(words('IMG 4032')).toEqual(['img', '4032']);
  });

  it('stays small with a very long text', () => {
    expect(readQuery('boat car '.repeat(5000)).words).toHaveLength(12);
  });
});

describe('how well a word fits', () => {
  it('prefers the word itself, then its plural, a beginning, a part, a slip of the finger', () => {
    const order = [
      fit('boat', ['boat']),
      fit('boats', ['boat']),
      fit('boa', ['boat']),
      fit('oat', ['boat']),
      fit('baot', ['boat']),
    ];
    expect(order).toEqual([...order].sort((a, b) => b - a));
    expect(new Set(order).size).toBe(5);
    expect(order.at(-1)).toBeGreaterThan(0);
  });

  it('does not take one short word or one number for another', () => {
    expect(fit('car', ['cat'])).toBe(0);
    expect(fit('4032', ['4033'])).toBe(0);
    expect(fit('at', ['boat'])).toBe(0);
    expect(fit('elefant', ['elephant'])).toBe(0);
    expect(fit('elephnat', ['elephant'])).toBeGreaterThan(0);
  });

  it('finds a short word in a script without spaces', () => {
    expect(fit('日落', ['海边日落'])).toBeGreaterThan(0);
  });

  it('counts a name before a folder, and a near folder before a far one', () => {
    const order = [
      fits('trip', seen('trip.jpg')),
      fits('trip', seen('a.jpg', { inside: ['Trip', 'Photos'] })),
      fits('trip', seen('a.jpg', { inside: ['Day 1', 'Trip'] })),
      fits('trip', seen('a.jpg', { inside: ['Work'] })),
    ];
    expect(order).toEqual([1, 0.8, 0.6, 0]);
  });

  it('finds a date in a name, in the photo, or in when the file was changed', () => {
    expect(fits('2024-03-09', seen('IMG_20240309_101500.jpg'))).toBe(1);
    expect(fits('march 2024', seen('a.jpg', { facts: { taken: '2024-03-09' } }))).toBe(1);
    expect(fits('march 2024', seen('a.jpg', { day: '2024-03-20' }))).toBe(0.6);
    // The day it was taken is what counts, not the day it was copied here.
    expect(
      fits('march 2024', seen('a.jpg', { day: '2024-03-20', facts: { taken: '2023-07-01' } }))
    ).toBe(0);
  });

  it('knows types, shapes and what the person said of the photo', () => {
    expect(fits('raw', seen('a.CR3'))).toBe(1);
    expect(fits('raws', seen('a.jpg'))).toBe(0);
    expect(fits('photoshop file', seen('a.psb'))).toBe(1);
    expect(fits('fonts', seen('a.otf'))).toBe(1);
    const facts = {
      width: 1000,
      height: 1500,
      stars: 5,
      keywords: ['Harbor'],
      camera: 'Canon EOS R5',
    };
    for (const q of ['vertical', 'portrait', '5 stars'])
      expect(fits(q, seen('a.jpg', { facts })), q).toBe(1);
    expect(fits('landscape', seen('a.jpg', { facts }))).toBe(0);
    for (const q of ['harbor', 'canon']) expect(fits(q, seen('a.jpg', { facts })), q).toBe(0.9);
  });
});

describe('what a file is', () => {
  it('goes by its type', () => {
    expect(
      ['a.NEF', 'b.svg', 'c.woff2', 'd.mp4', 'e.flac', 'f.csv', 'g.pdf', 'h'].map(kindOf)
    ).toEqual(['image', 'image', 'font', 'video', 'audio', 'data', 'document', 'other']);
  });

  it('leaves out what systems and photo apps keep for themselves', () => {
    for (const n of ['.DS_Store', 'Thumbs.db', 'desktop.ini', 'IMG_1.xmp', 'IMG_1.AAE'])
      expect(isLitter(n), n).toBe(true);
    for (const n of ['photo.jpg', 'notes.txt', 'thumbs.png']) expect(isLitter(n), n).toBe(false);
    for (const n of [
      '.git',
      'node_modules',
      '$RECYCLE.BIN',
      'Main Previews.lrdata',
      'Photos Library.photoslibrary',
    ])
      expect(isAppFolder(n), n).toBe(true);
    for (const n of ['Trip', 'Applications for grants', 'app'])
      expect(isAppFolder(n), n).toBe(false);
  });
});
