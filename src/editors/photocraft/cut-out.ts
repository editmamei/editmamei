/**
 * place_image op=cut_out in PhotoCraft: a part of a temporary document, masked by what is selected
 * there, copied into another document as a smart object.
 */
import { PhotoCraftError, type PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import { readActive } from './inspect.js';
import { layerState, pick } from './layers.js';
import { channels, file, image, layers, masks, placing, select, transform } from './steps.js';
import { corners, type Box } from './transform.js';

/**
 * Document `index` as it looks, merged into a new document, which becomes the active one. With
 * `selected`, what is selected there is selected in the new one too.
 */
export async function mergedCopy(
  pc: PhotoCraftBackend,
  index: number,
  selected = false
): Promise<number> {
  await pc.editing(index);
  const before = (await pc.session()).documents.length;
  const copy = image.mergedCopy('Editmamei cut-out');
  await pc.command(copy.id, copy.params);
  const s = await pc.session();
  if (s.documents.length !== before + 1 || s.active === null || s.active === index) {
    throw new PhotoCraftError('PhotoCraft made no copy of the photo.', 'command_failed');
  }
  if (selected) {
    const same = select.sameAs(index);
    try {
      await pc.command(same.id, same.params);
    } catch (e) {
      await closeTemporary(pc, s.active).catch(() => undefined);
      throw e;
    }
  }
  return s.active;
}

/** The size of document `index` and the box around its selection, or the part of that in `strip`. */
export async function measureSelected(
  pc: PhotoCraftBackend,
  index: number,
  strip?: Box
): Promise<{ width: number; height: number; box?: Box }> {
  await pc.editing(index);
  const kept = 'editmamei-whole';
  const inTemp = async (steps: readonly { id: string; params: Record<string, unknown> }[]) => {
    for (const s of steps) await pc.command(s.id, s.params);
  };
  if (strip) {
    await inTemp([
      channels.storeSelection(kept),
      channels.targetComposite(),
      select.rect(strip, { mode: 'intersect', antiAlias: false }),
    ]);
  }
  const d = await readActive(pc);
  if (strip) {
    await inTemp([channels.loadSelection(kept), channels.remove(kept), channels.targetComposite()]);
  }
  const b = d.hasSelection ? d.selectionBounds : null;
  return {
    width: Number(d.width),
    height: Number(d.height),
    ...(b && b[2]! > 0 && b[3]! > 0
      ? { box: { x: b[0]!, y: b[1]!, width: b[2]!, height: b[3]! } }
      : {}),
  };
}

/** The `keep` part of temporary document `from`, masked by its selection, at `to` in `index`. */
export async function putCutOut(
  pc: PhotoCraftBackend,
  index: number,
  from: number,
  how: { keep: Box; to: Box; name: string; group?: string }
): Promise<{ layer: string }> {
  const { keep, to } = how;
  await pc.editing(index);
  const there = await layerState(pc);
  const group = how.group === undefined ? undefined : pick(there.all, there.active, how.group);
  if (group && !group.group) {
    throw new PhotoCraftError(`${group.name} is not a group. Nothing was changed.`, 'bad_input');
  }
  await pc.activate(from);
  // Outside a run: these are the temporary document's, and undo is about the photo's own steps.
  const inTemp = async (steps: readonly { id: string; params: Record<string, unknown> }[]) => {
    for (const s of steps) await pc.command(s.id, s.params);
  };
  const cut = 'editmamei-cut';
  await inTemp([
    channels.storeSelection(cut),
    channels.targetComposite(),
    select.deselect(),
    image.crop(keep),
    ...((await layerState(pc)).top.length > 1 ? [placing.allLayers()] : []),
    placing.toSmartObject(),
    channels.loadSelection(cut),
  ]);
  const layer = (await layerState(pc)).top[0];
  if (!layer) throw new PhotoCraftError('PhotoCraft made no layer to place.', 'command_failed');
  await inTemp([masks.create(layer.id, 'revealSelection'), channels.targetComposite()]);
  await pc.activate(index);
  const [r] = await pc.run('Place cut-out', [
    placing.copyInto(index, from, [to.x, to.y], how.name),
  ]);
  const id = (r as { layers?: number[] } | null)?.layers?.[0];
  if (id === undefined) throw new PhotoCraftError('PhotoCraft placed no layer.', 'command_failed');
  await pc.run('Fit cut-out', [
    transform.toQuad(
      id,
      [to.x, to.y, to.x + keep.width, to.y + keep.height],
      corners(to),
      'bicubic'
    ),
    ...(group ? [layers.moveTo(id, group.id, 'into')] : []),
  ]);
  const placed = (await layerState(pc)).all.find((l) => l.id === id);
  return { layer: placed?.name ?? how.name };
}

/** Close the temporary document. It is the newest, so no other document is renumbered. */
export async function closeTemporary(pc: PhotoCraftBackend, index: number): Promise<void> {
  const close = file.close(index);
  await pc.command(close.id, close.params);
}
