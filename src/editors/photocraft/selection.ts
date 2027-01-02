/**
 * modify_selection and saved_selection in PhotoCraft. A saved selection is an alpha channel, as
 * in Photoshop. A change with `saveAs` goes to that channel and leaves the live selection alone.
 */
import { PhotoCraftError, type PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import { readActive } from './inspect.js';
import { findWorkLayer, layerState } from './layers.js';
import { channels, layers, select, type Combine, type Step } from './steps.js';

export interface Selected {
  hasSelection: boolean;
  bounds: number[] | null;
}

/** The names of the document's saved selections (its alpha channels), oldest first. */
async function savedNames(pc: PhotoCraftBackend): Promise<string[]> {
  return ((await readActive(pc)).channels?.alpha ?? []).map((c) => c.name);
}

async function selectedNow(pc: PhotoCraftBackend): Promise<Selected> {
  const d = await readActive(pc);
  return { hasSelection: Boolean(d.hasSelection), bounds: d.selectionBounds ?? null };
}

let kept = 0;

/**
 * Harden: a soft selection, thresholded at half, through a channel. The threshold runs with
 * nothing selected: inside the soft selection it would blend back by the selection's strength and
 * leave a faint halo.
 */
function harden(): Step[] {
  const name = `editmamei-harden-${process.pid}-${++kept}`;
  return [
    channels.storeSelection(name),
    select.deselect(),
    channels.threshold(),
    channels.targetComposite(),
    channels.loadSelection(name),
    channels.remove(name),
  ];
}

/** Put the live selection back from the channel `keep`, whose work is then done. */
const backFrom = (keep: string): Step[] => [channels.loadSelection(keep), channels.remove(keep)];

/**
 * Change the live selection with `change`, or with `saveAs`, keep the result as that saved
 * selection (replacing one of the name) and put the live selection back. A change that leaves
 * nothing selected is not saved.
 */
export async function modifySelection(
  pc: PhotoCraftBackend,
  index: number,
  label: string,
  change: Step[] | 'harden',
  saveAs?: string
): Promise<Selected & { savedAs?: string }> {
  await pc.editing(index);
  const d = await readActive(pc);
  if (!d.hasSelection) {
    throw new PhotoCraftError('Nothing is selected to change. Nothing was changed.', 'bad_input');
  }
  const steps = change === 'harden' ? harden() : change;
  if (saveAs === undefined) {
    await pc.run(label, steps);
    const after = await selectedNow(pc);
    if (!after.hasSelection) {
      throw new PhotoCraftError(
        `${label} left nothing selected (the selection was too small for it).`,
        'command_failed'
      );
    }
    return after;
  }
  const replace = (d.channels?.alpha ?? []).some((c) => c.name === saveAs);
  const keep = `editmamei-keep-${process.pid}-${++kept}`;
  return pc.verbCall(async () => {
    await pc.run(label, [channels.storeSelection(keep), channels.targetComposite(), ...steps]);
    if (!(await selectedNow(pc)).hasSelection) {
      await pc.run(label, backFrom(keep));
      throw new PhotoCraftError(
        `${label} left nothing selected (the selection was too small for it). Nothing was saved, and the current selection is as it was.`,
        'command_failed'
      );
    }
    await pc.run(label, [select.save(saveAs, replace), ...backFrom(keep)]);
    return { ...(await selectedNow(pc)), savedAs: saveAs };
  });
}

/**
 * Refine the selection's edge and clean the background's color out of it. PhotoCraft puts the clean
 * colors on a new masked layer above the layer they come from, hides that layer and uses the
 * selection up: the layer is shown again, and the new one's mask is the refined selection. With
 * `saveAs` that is saved, and the live selection is as it was.
 */
export async function refineClean(
  pc: PhotoCraftBackend,
  index: number,
  refine: Step,
  saveAs?: string
): Promise<Selected & { savedAs?: string; from: string; clean: string }> {
  const from = await findWorkLayer(pc, index);
  const d = await readActive(pc);
  if (!d.hasSelection) {
    throw new PhotoCraftError('Nothing is selected to change. Nothing was changed.', 'bad_input');
  }
  if (from.group) {
    throw new PhotoCraftError(
      `${from.name} is a group, with no pixels of its own to clean: select a layer inside it. Nothing was changed.`,
      'bad_input'
    );
  }
  const replace = (d.channels?.alpha ?? []).some((c) => c.name === saveAs);
  const keep = `editmamei-keep-${process.pid}-${++kept}`;
  return pc.verbCall(async () => {
    const results = await pc.run('Refine edge', [
      ...(saveAs !== undefined ? [channels.storeSelection(keep), channels.targetComposite()] : []),
      layers.target(from.id),
      refine,
    ]);
    const made = results[results.length - 1] as { layer?: number } | null | undefined;
    if (made?.layer === undefined) {
      throw new PhotoCraftError('PhotoCraft made no layer of the clean colors.', 'command_failed');
    }
    await pc.run('Refine edge', [select.layerMask(made.layer)]);
    if (!(await selectedNow(pc)).hasSelection) {
      if (saveAs !== undefined) await pc.run('Refine edge', backFrom(keep));
      throw new PhotoCraftError(
        `Refine edge left nothing selected.${saveAs !== undefined ? ' Nothing was saved.' : ''}`,
        'command_failed'
      );
    }
    await pc.run('Refine edge', [
      ...(saveAs !== undefined ? [select.save(saveAs, replace), ...backFrom(keep)] : []),
      layers.set(from.id, { visible: from.visible }),
      layers.target(from.id),
    ]);
    const clean = (await layerState(pc)).all.find((l) => l.id === made.layer)?.name ?? '';
    return {
      ...(await selectedNow(pc)),
      ...(saveAs !== undefined ? { savedAs: saveAs } : {}),
      from: from.name,
      clean,
    };
  });
}

function refuseUnknown(names: string[], name: string): void {
  if (!names.includes(name)) {
    throw new PhotoCraftError(
      `No saved selection named "${name}". Saved: ${names.join(', ') || 'none'}.`,
      'bad_input'
    );
  }
}

export async function saveSelection(
  pc: PhotoCraftBackend,
  index: number,
  name: string
): Promise<{ name: string; replaced: boolean }> {
  await pc.editing(index);
  const d = await readActive(pc);
  if (!d.hasSelection) {
    throw new PhotoCraftError('Nothing is selected to save. Nothing was changed.', 'bad_input');
  }
  const replaced = (d.channels?.alpha ?? []).some((c) => c.name === name);
  await pc.run('Save selection', [select.save(name, replaced)]);
  return { name, replaced };
}

export async function loadSelection(
  pc: PhotoCraftBackend,
  index: number,
  name: string,
  combine?: Combine
): Promise<Selected> {
  await pc.editing(index);
  refuseUnknown(await savedNames(pc), name);
  await pc.run('Load selection', [select.loadChannel(name, combine)]);
  return selectedNow(pc);
}

export async function duplicateSelection(
  pc: PhotoCraftBackend,
  index: number,
  name: string,
  newName?: string
): Promise<{ name: string }> {
  await pc.editing(index);
  const names = await savedNames(pc);
  refuseUnknown(names, name);
  const to = newName ?? `${name} copy`;
  if (names.includes(to)) {
    throw new PhotoCraftError(`A saved selection named "${to}" already exists.`, 'bad_input');
  }
  await pc.run('Duplicate saved selection', [channels.duplicate(name, to)]);
  return { name: to };
}

export async function deleteSelection(
  pc: PhotoCraftBackend,
  index: number,
  name: string
): Promise<void> {
  await pc.editing(index);
  refuseUnknown(await savedNames(pc), name);
  await pc.run('Delete saved selection', [channels.remove(name)]);
}

export async function listSelections(pc: PhotoCraftBackend, index: number): Promise<string[]> {
  await pc.editing(index);
  return (await savedNames(pc)).filter((n) => !n.startsWith('editmamei-'));
}
