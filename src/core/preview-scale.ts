/**
 * Where a preview's pixels are in the document. A preview is usually smaller than the document it
 * shows, and the tools take document pixels, so a model that reads a position off the picture must
 * be told both sizes or it sends the picture's pixels.
 */

export interface PreviewFrame {
  /** The whole document, in its own pixels. */
  document: { width: number; height: number };
  /** The part of it the picture shows, in document pixels; left out for all of it. */
  shown?: { left: number; top: number; right: number; bottom: number };
  /** The picture itself. */
  picture: { width: number; height: number };
}

export interface PreviewScale {
  document_width: number;
  document_height: number;
  /** Document pixels per picture pixel. */
  scale: number;
  /** Document position of the picture's top-left corner; only for a part of the document. */
  offset_x?: number;
  offset_y?: number;
  /** How to turn a position in the picture into one the tools take, in words. */
  positions: string;
}

/** The output-schema properties for a `PreviewScale`. */
export const PREVIEW_SCALE_SCHEMA = {
  document_width: { type: 'number' },
  document_height: { type: 'number' },
  scale: { type: 'number', description: 'Document pixels per preview pixel.' },
  offset_x: { type: 'number' },
  offset_y: { type: 'number' },
  positions: { type: 'string' },
} as const;

const usable = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;

/** The scale of a preview, or undefined when a size is missing: no factor is better than a wrong one. */
export function previewScale(frame: PreviewFrame): PreviewScale | undefined {
  const { document: doc, shown, picture } = frame;
  if (![doc.width, doc.height, picture.width, picture.height].every(usable)) return undefined;
  const left = shown ? Math.round(shown.left) : 0;
  const top = shown ? Math.round(shown.top) : 0;
  const width = shown ? shown.right - shown.left : doc.width;
  const height = shown ? shown.bottom - shown.top : doc.height;
  if (!usable(width) || !usable(height)) return undefined;

  const w = Math.round(doc.width);
  const h = Math.round(doc.height);
  // The long side: the short one carries more of the rounding to whole pixels.
  const ratio = width >= height ? width / picture.width : height / picture.height;
  const scale = Math.round(ratio * 1000) / 1000;

  const view = shown
    ? `x ${left} to ${Math.round(shown.right)}, y ${top} to ${Math.round(shown.bottom)} of it`
    : 'all of it';
  const steps = [
    ...(scale !== 1 ? [`multiply by ${scale}`] : []),
    ...(left !== 0 || top !== 0 ? [`add ${left} to x and ${top} to y`] : []),
  ];
  const how = steps.length
    ? `Tools take document pixels: for a position read off this picture, ${steps.join(', then ')}.`
    : 'Positions in this picture are document pixels.';
  return {
    document_width: w,
    document_height: h,
    scale,
    ...(shown ? { offset_x: left, offset_y: top } : {}),
    positions: `The document is ${w}x${h} px and this picture shows ${view} at ${picture.width}x${picture.height}. ${how}`,
  };
}
