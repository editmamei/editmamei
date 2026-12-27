/**
 * develop in PhotoCraft: a layer's Camera Raw Smart Filter (added, and the layer made a smart
 * object, when it has none; re-tuned when it has one), and a developed raw opened as a document.
 */
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { PhotoCraftError, type PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import {
  applyEffect,
  assertOwnMask,
  filtersOf,
  retuneEffect,
  type SmartFilter,
} from './effects.js';
import { findEditLayer, layerState, type FoundLayer } from './layers.js';
import { openPhoto, type Opened } from './open-photo.js';

export const CAMERA_RAW = 'filter.cameraRaw';

/** The layer's develop filter: its first Camera Raw Smart Filter (1 at the bottom), if any. */
export async function developFilter(
  pc: PhotoCraftBackend,
  index: number,
  layerName: string | undefined
): Promise<{ layer: string; on: FoundLayer; filterId?: number; filter?: SmartFilter }> {
  // Where a new one would go: a layer covered by its retouch copy is developed on the copy.
  const on = await findEditLayer(pc, index, layerName);
  const layer = on.name;
  const filters = await filtersOf(pc, on.id);
  const at = filters.findIndex((f) => f.command === CAMERA_RAW);
  return at < 0 ? { layer, on } : { layer, on, filterId: at + 1, filter: filters[at] };
}

/** Set `params` on the layer's Camera Raw filter, adding one when it has none. */
export async function developLayer(
  pc: PhotoCraftBackend,
  index: number,
  layerName: string | undefined,
  params: (current: Record<string, unknown>) => Record<string, unknown>
): Promise<{ layer: string; filterId: number; added: boolean }> {
  const found = await developFilter(pc, index, layerName);
  if ((await layerState(pc)).hasSelection) {
    throw new PhotoCraftError(
      'develop adjusts the whole layer and a selection is current: select op=none first.',
      'bad_input'
    );
  }
  if (found.filterId === undefined) {
    await assertOwnMask(pc, found.on, false, 'develop');
    const r = await applyEffect(pc, index, found.on, {
      command: CAMERA_RAW,
      params: params({}),
      smart: true,
    });
    return { layer: r.layer, filterId: r.filterId ?? 1, added: true };
  }
  const r = await retuneEffect(pc, index, found.on, found.filterId, (f) => params(f.params));
  return { layer: r.layer, filterId: found.filterId, added: false };
}

/**
 * Open a developed TIFF in PhotoCraft: copied into the write root first, which PhotoCraft may
 * always read, then removed once the document holds it.
 */
export async function openDeveloped(pc: PhotoCraftBackend, tiff: string): Promise<Opened> {
  await pc.connect();
  const copy = pc.writePath('.editmamei', `developed-${randomUUID()}`, basename(tiff));
  mkdirSync(dirname(copy), { recursive: true });
  copyFileSync(tiff, copy);
  try {
    return await openPhoto(pc, copy);
  } finally {
    rmSync(dirname(copy), { recursive: true, force: true });
  }
}
