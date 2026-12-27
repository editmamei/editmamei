/**
 * select in PhotoCraft: its own selections (all, sky, a color range, ...) and Editmamei's local AI
 * (object detection + segmentation) placed as a real selection. An empty result is refused,
 * never left as a silent whole-image selection.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { PhotoCraftError, type PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import { hasSegmenter, OnnxSamSegmenter } from '../../detection/sam-segmenter.js';
import {
  cutObject,
  CutObjectError,
  NO_MAIN,
  NOTHING_THERE,
  type ObjectPrompt,
} from '../../detection/cut-object.js';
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
  /** Follow hair and fur, where the AI's own outline is smooth. */
  hair?: boolean;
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

/** The selection after its last step. Refining, feathering, inverting or taking away can empty it. */
async function kept(pc: PhotoCraftBackend, coverage?: number): Promise<Selected> {
  const r = await result(pc, coverage);
  if (r.hasSelection) return r;
  throw new PhotoCraftError(
    'It was found, but with these settings nothing stays selected.',
    'command_failed'
  );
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
  return kept(pc, r.coverage);
}

export type { ObjectPrompt };
export { pickObject } from '../../detection/cut-object.js';

export interface ObjectSelected extends Selected {
  /** How the object was found (label: its box and confidence). */
  found: Record<string, unknown>;
  maskQuality: number;
  /** How far around the outline hair or fur was looked for, in px, when it was. */
  hairPx?: number;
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
  // Refining works on the whole selection, so not on one that this is added to or taken from.
  const alone = [undefined, 'replace', 'new'].includes(m.combine);
  const cut = await cutObject(segmenterFor(pc), img, document, prompt, {
    hair: m.hair === true && alone,
  }).catch((e: unknown) => {
    if (!(e instanceof CutObjectError || e instanceof ModelMissingError)) throw e;
    const code = e instanceof CutObjectError && e.code === 'bad_input' ? e.code : 'command_failed';
    throw new PhotoCraftError(e.message, code);
  });
  const hairPx = m.hair && alone ? cut.hair : undefined;
  const maskPath = pc.writePath('.editmamei', `mask-${randomUUID()}.png`);
  mkdirSync(dirname(maskPath), { recursive: true });
  writeFileSync(maskPath, encodeGrayPng(cut.gray, cut.width, cut.height));
  try {
    await loadMask(pc, index, maskPath, m.combine);
  } finally {
    rmSync(maskPath, { force: true });
  }
  const after = [
    ...(hairPx === undefined ? [] : [select.refineEdge({ radius: hairPx })]),
    ...finishing(m),
  ];
  if (after.length) await pc.run('Refine object', after);
  return {
    ...(await kept(pc, cut.coverage)),
    found: cut.found,
    maskQuality: cut.quality,
    ...(hairPx === undefined ? {} : { hairPx }),
  };
}

/**
 * Select what the photo is mainly of. PhotoCraft's own finder goes by color and contrast: it tells
 * where the thing is better than what belongs to it. So the AI does it where its model is
 * installed, and something the AI has no name for is outlined inside the box PhotoCraft found.
 */
export async function selectSubject(
  pc: PhotoCraftBackend,
  index: number,
  m: Modifiers = {}
): Promise<Selected & Partial<ObjectSelected>> {
  if (!hasSegmenter()) return selectClassical(pc, index, 'subject', m);
  try {
    return await selectObject(pc, index, { main: true }, m);
  } catch (e) {
    if (!(e instanceof PhotoCraftError && e.message === NO_MAIN)) throw e;
  }
  const alone = [undefined, 'replace', 'new'].includes(m.combine);
  if (!alone) return selectClassical(pc, index, 'subject', m);
  const own = await selectClassical(pc, index, 'subject');
  const b = own.bounds;
  if (b) {
    try {
      const box: ObjectPrompt = { box: [b[0]!, b[1]!, b[0]! + b[2]!, b[1]! + b[3]!] };
      return await selectObject(pc, index, box, m);
    } catch (e) {
      // Said before anything is selected, so what PhotoCraft found still is.
      if (!(e instanceof PhotoCraftError && e.message === NOTHING_THERE)) throw e;
    }
  }
  const after = finishing(m);
  if (after.length) await pc.run('Refine subject', after);
  return kept(pc, own.coverage);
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
