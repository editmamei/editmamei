/**
 * relight in PhotoCraft: its Relight filter (one light, read from the photo's own tones, rendered
 * on this computer), kept on the layer as a Smart Filter so it stays editable. A preview renders
 * it in a duplicate of the document, which is then closed.
 */
import { PhotoCraftError, type PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import type { DecodedImage } from '../../detection/runtime.js';
import { applyEffect, assertOwnMask, filtersOf, retuneEffect, sf } from './effects.js';
import { downscale, exactComposite } from './image.js';
import { readActive } from './inspect.js';
import { findEditLayer, flatten, layerState, type FoundLayer, type RawLayer } from './layers.js';
import { inThrowaway } from './look.js';
import { layers } from './steps.js';

export const RELIGHT = 'filter.render.relight';

/**
 * The layer's Relight filter, the topmost when it has several (1 at the bottom). A layer covered by
 * its retouch copy is lit on the copy.
 */
async function relightFilter(
  pc: PhotoCraftBackend,
  index: number,
  layerName: string | undefined
): Promise<{ on: FoundLayer; filterId?: number }> {
  const on = await findEditLayer(pc, index, layerName);
  const filters = await filtersOf(pc, on.id);
  const at = filters.map((f) => f.command).lastIndexOf(RELIGHT);
  return at < 0 ? { on } : { on, filterId: at + 1 };
}

async function refuseSelection(pc: PhotoCraftBackend): Promise<void> {
  if ((await layerState(pc)).hasSelection) {
    throw new PhotoCraftError(
      'Relight lights the whole layer and a selection is current: select op=none first.',
      'bad_input'
    );
  }
}

/**
 * Light the layer: its Relight filter re-tuned when it has one, else a new one added (making the
 * layer a smart object). `newFilter` adds one on top even when there is one.
 */
export async function relightLayer(
  pc: PhotoCraftBackend,
  index: number,
  layerName: string | undefined,
  params: Record<string, unknown>,
  newFilter = false
): Promise<{ layer: string; filterId: number; added: boolean }> {
  const found = await relightFilter(pc, index, layerName);
  await refuseSelection(pc);
  if (found.filterId !== undefined && !newFilter) {
    const r = await retuneEffect(pc, index, found.on, found.filterId, () => params);
    return { layer: r.layer, filterId: found.filterId, added: false };
  }
  await assertOwnMask(pc, found.on, false, 'relight');
  const r = await applyEffect(pc, index, found.on, { command: RELIGHT, params, smart: true });
  return { layer: r.layer, filterId: r.filterId ?? 1, added: true };
}

/** The image as relightLayer would leave it, long side at most `maxSide`; nothing is kept. */
export async function relightPreview(
  pc: PhotoCraftBackend,
  index: number,
  layerName: string | undefined,
  params: Record<string, unknown>,
  maxSide: number,
  newFilter = false
): Promise<DecodedImage> {
  const found = await relightFilter(pc, index, layerName);
  const target = found.on;
  if (target.group) {
    throw new PhotoCraftError(`${target.name} is a group: relight a layer.`, 'bad_input');
  }
  await refuseSelection(pc);
  const at = (await layerState(pc)).all.findIndex((l) => l.id === target.id);
  return inThrowaway(
    pc,
    index,
    () => pc.command('image.duplicate', { name: 'Editmamei relight' }),
    async () => {
      // The duplicate's layers walk in the same order; its ids are its own.
      const id = flatten((await readActive(pc)).layers as RawLayer[] | undefined)[at]?.id;
      if (id === undefined) {
        throw new PhotoCraftError('PhotoCraft’s working copy lost the layer.', 'command_failed');
      }
      const steps =
        found.filterId !== undefined && !newFilter
          ? [sf.setParams(id, found.filterId - 1, params)]
          : [layers.target(id), { id: RELIGHT, params }];
      for (const s of steps) await pc.command(s.id, s.params);
      return downscale(await exactComposite(pc), maxSide);
    }
  );
}
