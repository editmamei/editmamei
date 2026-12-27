/**
 * select in PhotoCraft: its own selections (all, subject, sky, ...) and Editmamei's local AI
 * (object detection + segmentation) placed as a real selection. An empty result is refused,
 * never left as a silent whole-image selection.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { PhotoCraftError, type PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import { OnnxSamSegmenter } from '../../detection/sam-segmenter.js';
import { cutObject, CutObjectError, type ObjectPrompt } from '../../detection/cut-object.js';
import { ModelMissingError } from '../../detection/runtime.js';
import { encodeGrayPng } from './image.js';
import { renderPicture } from './render.js';
import { readActive } from './inspect.js';
import { openNew } from './open-photo.js';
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

export type { ObjectPrompt };
export { pickObject } from '../../detection/cut-object.js';

export interface ObjectSelected extends Selected {
  /** How the object was found (label: its box and confidence). */
  found: Record<string, unknown>;
  maskQuality: number;
}

/**
 * One segmenter per PhotoCraft connection: its embedding cache recognises a photo by a sampled
 * hash, so it is never shared between conversations. The model itself loads once per process.
 */
const segmenters = new WeakMap<PhotoCraftBackend, OnnxSamSegmenter>();

/** The segmenter for `pc`, made on first use. Exported for tests. */
export function segmenterFor(pc: PhotoCraftBackend): OnnxSamSegmenter {
  let s = segmenters.get(pc);
  if (!s) {
    s = new OnnxSamSegmenter();
    segmenters.set(pc, s);
  }
  return s;
}

/** Select one object with the local AI, as a real PhotoCraft selection. */
export async function selectObject(
  pc: PhotoCraftBackend,
  index: number,
  prompt: ObjectPrompt,
  m: Modifiers = {}
): Promise<ObjectSelected> {
  await pc.editing(index);
  // The AI looks at a picture; its prompts and its mask are in the document's own pixels.
  const { image: img, document } = await renderPicture(pc, index);
  const cut = await cutObject(segmenterFor(pc), img, document, prompt).catch((e: unknown) => {
    if (!(e instanceof CutObjectError || e instanceof ModelMissingError)) throw e;
    const code = e instanceof CutObjectError && e.code === 'bad_input' ? e.code : 'command_failed';
    throw new PhotoCraftError(e.message, code);
  });
  const maskPath = pc.writePath('.editmamei', `mask-${randomUUID()}.png`);
  mkdirSync(dirname(maskPath), { recursive: true });
  writeFileSync(maskPath, encodeGrayPng(cut.gray, cut.width, cut.height));
  try {
    await loadMask(pc, index, maskPath, m.combine);
  } finally {
    rmSync(maskPath, { force: true });
  }
  const after = finishing(m);
  if (after.length) await pc.run('Refine object', after);
  return {
    ...(await result(pc, cut.coverage)),
    found: cut.found,
    maskQuality: cut.quality,
  };
}

/** Load a mask file as `index`'s selection: open it, load its composite, close it. */
export async function loadMask(
  pc: PhotoCraftBackend,
  index: number,
  maskPath: string,
  combine: Combine | undefined
): Promise<void> {
  // The mask file has a fresh name, so it opens as a new document; openNew refuses otherwise.
  const maskDoc = await openNew(pc, maskPath);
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
