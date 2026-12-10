/** findFont, the ExtendScript font lookup, run against a fake font list. */
import { describe, expect, it } from 'vitest';
import { FONT_LOOKUP } from '@editmamei/verbs/families/text/photoshop.ts';

type Font = { family: string; style: string; postScriptName: string; name: string };

const font = (family: string, style: string, postScriptName: string, name?: string): Font => ({
  family,
  style,
  postScriptName,
  name: name ?? `${family} ${style}`,
});

// Variable fonts report one full name for every instance, as Inter does in Photoshop.
const FONTS: Font[] = [
  font('Inter', 'Regular', 'Inter-Regular', 'Inter Regular'),
  font('Inter', 'SemiBold', 'Inter-SemiBold', 'Inter Regular'),
  font('Inter', 'Bold', 'Inter-Bold', 'Inter Regular'),
  font('Playfair Display', 'Bold', 'PlayfairDisplayRoman-Bold', 'Playfair Display Regular'),
  font('Arial', 'Regular', 'ArialMT', 'Arial'),
  font('Arial', 'Bold', 'Arial-BoldMT', 'Arial Bold'),
  font('游ゴシック', 'Regular', 'YuGothic-Regular', '游ゴシック Regular'),
  font('Мириад', 'Regular', 'MyriadCyr-Regular', 'Мириад Regular'),
];

const findFont = new Function('app', `${FONT_LOOKUP}\nreturn findFont;`)({ fonts: FONTS }) as (
  want: string
) => string;

describe('findFont', () => {
  it('matches family and style, PostScript and full names, ignoring case and separators', () => {
    expect(findFont('Inter SemiBold')).toBe('Inter-SemiBold');
    expect(findFont('inter bold')).toBe('Inter-Bold');
    expect(findFont('Inter')).toBe('Inter-Regular');
    expect(findFont('Playfair Display Bold')).toBe('PlayfairDisplayRoman-Bold');
    expect(findFont('Arial Bold')).toBe('Arial-BoldMT');
    expect(findFont('Inter-Bold')).toBe('Inter-Bold');
    expect(findFont('ArialMT')).toBe('ArialMT');
  });

  it('matches names in other scripts exactly, not as an empty key', () => {
    expect(findFont('Мириад')).toBe('MyriadCyr-Regular');
    expect(findFont('游ゴシック')).toBe('YuGothic-Regular');
    expect(() => findFont('ヒラギノ角ゴ')).toThrow(/No installed font matches/);
  });

  it('lists the family\u2019s styles for a style it lacks', () => {
    expect(() => findFont('Inter Heavyish')).toThrow(
      /No style of Inter matches .*Its styles: Regular \(Inter-Regular\); SemiBold \(Inter-SemiBold\); Bold \(Inter-Bold\)/
    );
  });

  it('does not take a longer family name for a shorter one', () => {
    expect(() => findFont('Interstate Bold')).toThrow(
      /No installed font matches "Interstate Bold"/
    );
  });

  it('refuses an empty name', () => {
    expect(() => findFont('  ')).toThrow(/font is empty/);
  });
});
