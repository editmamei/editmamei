/**
 * select in PhotoCraft: its own selections (all, subject, sky, ...) and Editmamei's local AI
 * (object detection + segmentation) placed as a real selection. An empty result is refused,
 * never left as a silent whole-image selection.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { PhotoCraftError, type PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import { OnnxSamSegmenter } from '../../detection/sam-segmenter.js';
import { detectObjects } from '../../detection/object-detector.js';
import { compositeOf, encodeGrayPng, maskOverlay } from './image.js';
import { readActive } from './inspect.js';
import { file, select, type Combine, type Step } from './steps.js';

export interface Selected {
  hasSelection: boolean;
  bounds: number[] | null;
  /** Share of the image selected, 0..1, when the method reports it. */
  coverage?: number;
}

export interface Modifiers {
  combine?: Combine;
  /** Feather radius in px; 0 or absent is a hard edge. */
  featherPx?: number;
  /** Invert the whole result. */
  invert?: boolean;
}

function finishing(m: Modifiers): Step[] {
  return [
    ...(m.featherPx ? [select.feather(m.featherPx)] : []),
    ...(m.invert ? [select.inverse()] : []),
  ];
}

async function result(pc: PhotoCraftBackend, coverage?: number): Promise<Selected> {
  const d = await readActive(pc);
  return {
    hasSelection: Boolean(d.hasSelection),
    bounds: d.selectionBounds ?? null,
    ...(coverage !== undefined ? { coverage } : {}),
  };
}

export async function selectAll(pc: PhotoCraftBackend, index: number): Promise<Selected> {
  await pc.editing(index);
  await pc.run('Select all', [select.all()]);
  return result(pc);
}

/** Clear the selection (nothing to do when there is none). */
export async function deselect(pc: PhotoCraftBackend, index: number): Promise<Selected> {
  await pc.editing(index);
  if ((await readActive(pc)).hasSelection) await pc.run('Deselect', [select.deselect()]);
  return { hasSelection: false, bounds: null };
}

/** PhotoCraft's own subject or sky selection (classical, not a learned model). */
export async function selectClassical(
  pc: PhotoCraftBackend,
  index: number,
  which: 'subject' | 'sky',
  m: Modifiers = {}
): Promise<Selected> {
  await pc.editing(index);
  const [r] = (await pc.run(`Select ${which}`, [select.classical(which, m.combine)])) as Array<
    { selected?: boolean; coverage?: number; message?: string } | undefined
  >;
  if (!r?.selected || !(Number(r.coverage ?? 1) > 0)) {
    throw new PhotoCraftError(
      `PhotoCraft's ${which} selection found nothing (${r?.message ?? 'empty'}). Nothing is selected.`,
      'command_failed'
    );
  }
  const after = finishing(m);
  if (after.length) await pc.run(`Refine ${which}`, after);
  return result(pc, r.coverage);
}

/** What the AI selects: a box, a point (with an optional point to leave out), or a label. */
export type ObjectPrompt =
  | { box: [number, number, number, number] }
  | { point: [number, number]; exclude?: [number, number] }
  | { label: string; which?: string };

type Box = [number, number, number, number];

/** Which of several found objects: best (surest), a side, a size, or a left-to-right index. */
export function pickObject<T extends { bbox: number[]; confidence: number }>(
  hits: T[],
  which = 'best'
): T | undefined {
  const by = (f: (h: T) => number) => [...hits].sort((a, b) => f(a) - f(b));
  const [x1, y1, x2, y2] = [0, 1, 2, 3];
  const area = (h: T) => (h.bbox[x2] - h.bbox[x1]) * (h.bbox[y2] - h.bbox[y1]);
  switch (which) {
    case 'best':
      return by((h) => -h.confidence)[0];
    case 'leftmost':
      return by((h) => h.bbox[x1])[0];
    case 'rightmost':
      return by((h) => -h.bbox[x2])[0];
    case 'topmost':
      return by((h) => h.bbox[y1])[0];
    case 'bottommost':
      return by((h) => -h.bbox[y2])[0];
    case 'largest':
      return by((h) => -area(h))[0];
    case 'smallest':
      return by(area)[0];
  }
  if (/^\d+$/.test(which)) return by((h) => h.bbox[x1])[Number(which)];
  throw new PhotoCraftError(
    `which must be best, leftmost, rightmost, topmost, bottommost, largest, smallest or an index; got ${which}.`,
    'bad_input'
  );
}

export interface ObjectSelected extends Selected {
  /** How the object was found (label: its box and confidence). */
  found: Record<string, unknown>;
  maskQuality: number;
  /** Base64 JPEG: the image with exactly what was selected tinted red. */
  overlay: string;
}

let sam: OnnxSamSegmenter | undefined;

/** Select one object with the local AI, as a real PhotoCraft selection. */
export async function selectObject(
  pc: PhotoCraftBackend,
  index: number,
  prompt: ObjectPrompt,
  m: Modifiers = {}
): Promise<ObjectSelected> {
  await pc.editing(index);
  const img = await compositeOf(pc);
  sam ??= new OnnxSamSegmenter();
  let mask: { mask: Uint8Array; width: number; height: number; iou: number };
  let found: Record<string, unknown>;
  if ('box' in prompt) {
    mask = await sam.segment(img, prompt.box);
    found = { prompt: 'box', box: prompt.box };
  } else if ('point' in prompt) {
    const [x, y] = prompt.point;
    const bg = prompt.exclude ? [{ x: prompt.exclude[0], y: prompt.exclude[1] }] : [];
    mask = await sam.segmentPoints(img, [{ x, y }], bg);
    found = { prompt: 'point', point: [x, y] };
  } else {
    const want = prompt.label.trim().toLowerCase();
    const det = await detectObjects('', { threshold: 0.3 }, img);
    const matches = det.objects.filter((o) => o.label === want);
    if (!matches.length) {
      const seen = [...new Set(det.objects.map((o) => o.label))];
      throw new PhotoCraftError(
        `No ${want} found in the image${seen.length ? ` (found: ${seen.join(', ')})` : ''}. Give a point or region on it instead.`,
        'bad_input'
      );
    }
    const hit = pickObject(matches, prompt.which);
    if (!hit) {
      throw new PhotoCraftError(
        `Only ${matches.length} ${want} found; there is no number ${prompt.which}.`,
        'bad_input'
      );
    }
    mask = await sam.segment(img, hit.bbox as Box);
    found = {
      prompt: 'label',
      label: want,
      of: matches.length,
      confidence: Number(hit.confidence.toFixed(2)),
      box: hit.bbox.map(Math.round),
    };
  }
  let on = 0;
  const gray = new Uint8Array(mask.width * mask.height);
  for (let i = 0; i < gray.length; i++) {
    gray[i] = mask.mask[i] ? 255 : 0;
    on += mask.mask[i];
  }
  if (on === 0) {
    throw new PhotoCraftError('The AI found nothing there. Nothing is selected.', 'command_failed');
  }
  const maskPath = pc.writePath('.editmamei', `mask-${process.pid}-${Date.now()}.png`);
  mkdirSync(dirname(maskPath), { recursive: true });
  writeFileSync(maskPath, encodeGrayPng(gray, mask.width, mask.height));
  try {
    await loadMask(pc, index, maskPath, m.combine);
  } finally {
    rmSync(maskPath, { force: true });
  }
  const after = finishing(m);
  if (after.length) await pc.run('Refine object', after);
  return {
    ...(await result(pc, Number((on / gray.length).toFixed(4)))),
    found,
    maskQuality: Number(mask.iou.toFixed(3)),
    overlay: maskOverlay(img, mask.mask),
  };
}

/** Load a mask file as `index`'s selection: open it, load its composite, close it. */
async function loadMask(
  pc: PhotoCraftBackend,
  index: number,
  maskPath: string,
  combine: Combine | undefined
): Promise<void> {
  await pc.call('doc_open', { path: maskPath });
  const s = await pc.session();
  // The mask opens as the newest (and active) document.
  const maskDoc =
    s.documents.find((d) => d.index === s.active && d.index !== index) ??
    s.documents.filter((d) => d.index !== index).sort((a, b) => b.index - a.index)[0];
  if (!maskDoc)
    throw new PhotoCraftError('The AI mask did not open in PhotoCraft.', 'command_failed');
  try {
    await pc.activate(index);
    await pc.run('Load AI mask', [select.loadMask(maskDoc.index, combine)]);
  } finally {
    const close = file.close(maskDoc.index);
    await pc.command(close.id, close.params).catch(() => undefined);
    await pc.activate(index > maskDoc.index ? index - 1 : index).catch(() => undefined);
  }
}

/**
 * Commands that look only inside a live selection, as Photoshop's do. A replacing selection
 * clears the old one first, so it reads the whole image.
 */
const READS_INSIDE_SELECTION = new Set(['select.colorRange', 'select.focusArea']);

/**
 * A selection made by one PhotoCraft command (a shape, Color Range, the Magic Wand, a layer's
 * pixels), then feathered and inverted as asked, in one run. A result with nothing selected is
 * refused, never left as a silent empty selection.
 */
export async function selectWith(
  pc: PhotoCraftBackend,
  index: number,
  label: string,
  make: Step,
  m: Modifiers = {}
): Promise<Selected> {
  await pc.editing(index);
  const replacing = [undefined, 'replace', 'new'].includes(make.params.mode as string);
  const fresh =
    replacing && READS_INSIDE_SELECTION.has(make.id) && (await readActive(pc)).hasSelection;
  await pc.run(`Select ${label}`, [...(fresh ? [select.deselect()] : []), make, ...finishing(m)]);
  const r = await result(pc);
  if (!r.hasSelection) {
    throw new PhotoCraftError(
      `PhotoCraft's ${label} selection found nothing. Nothing is selected.`,
      'command_failed'
    );
  }
  return r;
}
