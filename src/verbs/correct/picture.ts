/** The pixels of the small picture an answer carries, for everything that measures it. */
import { decode } from 'jpeg-js';
import type { ToolResult } from '../../core/tool-registry.js';

export interface Picture {
  readonly width: number;
  readonly height: number;
  /** Red, green and blue of each pixel, row by row. */
  readonly data: Uint8Array;
}

/** The pictures measured are small; a larger one is not worth the time. */
const MAX_PIXELS = 3_000_000;

/** A JPEG decoded, or undefined when it can't be read. */
export function pictureOf(jpeg: Buffer): Picture | undefined {
  try {
    const { width, height, data } = decode(jpeg, {
      useTArray: true,
      formatAsRGBA: false,
      maxResolutionInMP: MAX_PIXELS / 1e6,
      maxMemoryUsageInMB: 64,
    });
    return width && height ? { width, height, data } : undefined;
  } catch {
    return undefined;
  }
}

/** Keyed by the image itself, so the pixels go when the answer that carries it does. */
const decoded = new WeakMap<object, Picture | undefined>();

/** The first JPEG in a result, decoded once however many ask for it. */
export function pictureIn(result: ToolResult | undefined): Picture | undefined {
  const image = (result?.content ?? []).find(
    (c) => c.type === 'image' && c.mimeType === 'image/jpeg'
  );
  if (image?.type !== 'image') return undefined;
  if (!decoded.has(image)) decoded.set(image, pictureOf(Buffer.from(image.data, 'base64')));
  return decoded.get(image);
}
