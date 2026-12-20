import { describe, expect, it } from 'vitest';
import { previewScale } from '@editmamei/core/preview-scale.ts';

describe('previewScale', () => {
  it('gives the document size and the factor for a whole document', () => {
    const s = previewScale({
      document: { width: 4032, height: 3024 },
      picture: { width: 1024, height: 768 },
    });
    expect(s).toEqual({
      document_width: 4032,
      document_height: 3024,
      scale: 3.938,
      positions:
        'The document is 4032x3024 px and this picture shows all of it at 1024x768. Tools take document pixels: for a position read off this picture, multiply by 3.938.',
    });
  });

  it('adds the offset for a part of the document', () => {
    const s = previewScale({
      document: { width: 4000, height: 3000 },
      shown: { left: 1000, top: 500, right: 3000, bottom: 1500 },
      picture: { width: 1000, height: 500 },
    });
    expect(s).toMatchObject({ scale: 2, offset_x: 1000, offset_y: 500 });
    expect(s?.positions).toContain('shows x 1000 to 3000, y 500 to 1500 of it');
    expect(s?.positions).toContain('multiply by 2, then add 1000 to x and 500 to y.');
  });

  it('only adds the offset when a part is shown at full size', () => {
    const s = previewScale({
      document: { width: 4000, height: 3000 },
      shown: { left: 10, top: 0, right: 510, bottom: 400 },
      picture: { width: 500, height: 400 },
    });
    expect(s?.positions).toContain('read off this picture, add 10 to x and 0 to y.');
  });

  it('says so when the picture is the document, pixel for pixel', () => {
    const s = previewScale({
      document: { width: 800, height: 600 },
      picture: { width: 800, height: 600 },
    });
    expect(s?.scale).toBe(1);
    expect(s?.positions).toContain('Positions in this picture are document pixels.');
  });

  it('measures the factor on the long side', () => {
    const s = previewScale({
      document: { width: 100, height: 5000 },
      picture: { width: 20, height: 1024 },
    });
    expect(s?.scale).toBe(4.883);
  });

  it.each([0, NaN, -1])('gives nothing when a size is unusable (%s)', (width) => {
    expect(
      previewScale({ document: { width, height: 600 }, picture: { width: 800, height: 600 } })
    ).toBeUndefined();
  });
});
