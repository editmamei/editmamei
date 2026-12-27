/** Answers Photoshop's selection-picture script: writes the two pictures where the script says. */
import { writeFileSync } from 'node:fs';
import { encodeJpeg } from '@editmamei/verbs/reference/image.ts';

/** A small picture, black over its left `share` and white elsewhere: a selection mask. */
export function maskJpeg(share: number): Buffer {
  const [width, height] = [64, 32];
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width * share; x++) data.set([0, 0, 0, 255], (y * width + x) * 4);
  }
  return encodeJpeg({ width, height, data }, 95);
}

export function answerSee(
  body: string,
  drawn: { overlay: Buffer; mask: Buffer },
  history: unknown = { names: ['Open'], index: 0 }
): unknown {
  const paths = [...body.matchAll(/new File\(("(?:[^"\\]|\\.)*")\)/g)].map((m) =>
    JSON.parse(m[1]!)
  );
  if (paths.length !== 2) return undefined;
  writeFileSync(paths[0], drawn.overlay);
  writeFileSync(paths[1], drawn.mask);
  return { result: { rendered: true }, before: history, after: history };
}
