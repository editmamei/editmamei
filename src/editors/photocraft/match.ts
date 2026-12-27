/**
 * match_layer in PhotoCraft: a pasted layer's color and tone pulled toward the pixels around or
 * below it, as one Curves adjustment layer clipped to it ("Match (<layer>)"), by the arithmetic in
 * ../match-math.ts. Measured on a throwaway duplicate: once with only the layer showing, once with
 * it and what is above hidden.
 */
import { PhotoCraftError, type PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import type { DecodedImage } from '../../detection/runtime.js';
import {
  computeMatch,
  defaultSurround,
  matchName,
  type Matched,
  type MatchRequest,
} from '../match-math.js';
import { exactComposite } from './image.js';
import { readActive } from './inspect.js';
import { findWorkLayer, flatten, layerState, type FoundLayer, type RawLayer } from './layers.js';
import { inThrowaway } from './look.js';
import { layer as adjustment, layers, masks, select, step, type Step } from './steps.js';

/** The layer's own pixels and what it is matched to, from a throwaway duplicate. */
async function measure(
  pc: PhotoCraftBackend,
  index: number,
  target: FoundLayer,
  all: FoundLayer[]
): Promise<{ source: DecodedImage; reference: DecodedImage }> {
  const pos = all.findIndex((l) => l.id === target.id);
  return inThrowaway(
    pc,
    index,
    () => pc.command('image.duplicate', { name: 'Editmamei match' }),
    async () => {
      // The duplicate's layers walk in the same order; its ids are its own.
      const copy = flatten((await readActive(pc)).layers as RawLayer[] | undefined);
      const t = copy[pos];
      if (!t || t.name !== target.name) {
        throw new PhotoCraftError('The working copy did not match the layers.', 'command_failed');
      }
      const ancestors = new Set<number>();
      for (let p = t.parent; p !== null; p = copy.find((l) => l.id === p)?.parent ?? null) {
        ancestors.add(p);
      }
      const others = copy.filter((l) => l.id !== t.id && !ancestors.has(l.id) && l.visible);
      const ids = (ls: FoundLayer[]) => ls.map((l) => l.id);
      if (others.length) {
        await pc.command('layer.setProps', { layers: ids(others), visible: false });
      }
      for (const a of ancestors) await pc.command('layer.setProps', { layer: a, visible: true });
      await pc.command('layer.setProps', {
        layer: t.id,
        visible: true,
        opacity: 1,
        blend: 'Normal',
      });
      const source = await exactComposite(pc);
      // The reference: everything below the layer, as it shows.
      const below = others.filter((l) => copy.indexOf(l) > pos);
      if (!below.some((l) => !l.group)) {
        throw new PhotoCraftError(
          'There are no visible layers below this layer to match against.',
          'bad_input'
        );
      }
      await pc.command('layer.setProps', { layer: t.id, visible: false });
      await pc.command('layer.setProps', { layers: ids(below), visible: true });
      return { source, reference: await exactComposite(pc) };
    }
  );
}

export async function matchLayer(
  pc: PhotoCraftBackend,
  index: number,
  r: MatchRequest
): Promise<Matched> {
  const target = await findWorkLayer(pc, index, r.layer);
  if (target.group) {
    throw new PhotoCraftError(
      `${target.name} is a group: it has no pixels of its own; match a layer inside it.`,
      'bad_input'
    );
  }
  if (target.kind === 'Type') {
    throw new PhotoCraftError(
      `${target.name} is a text layer: layer op=rasterize it first.`,
      'bad_input'
    );
  }
  const state = await layerState(pc);
  if (state.hasSelection) {
    throw new PhotoCraftError(
      'match_layer changes the whole layer and a selection is current: select op=none first.',
      'bad_input'
    );
  }
  const b = target.bounds;
  if (!b || b[2] <= 0 || b[3] <= 0) {
    throw new PhotoCraftError(`${target.name} has no pixels to match.`, 'bad_input');
  }
  const surround = r.surroundPx ?? defaultSurround(b[2], b[3]);
  const { source, reference } = await measure(pc, index, target, state.all);
  const c = computeMatch(source, reference, r, b, surround);
  if (c.problem) throw new PhotoCraftError(c.problem, 'bad_input');
  const { value, ...rgb } = c.curves;
  const curves = value ? { points: value } : rgb;
  const name = matchName(target.name);
  const previous = state.all.find((l) => l.name === name && l.adjustment !== undefined);
  const edge = r.edgeContractPx > 0 || r.edgeFeatherPx > 0;
  const steps: Step[] = [
    ...(previous ? [layers.remove(previous.id)] : []),
    layers.target(target.id),
    adjustment.newAdjustment('curves', curves, { name, clipToPrevious: true }),
  ];
  if (edge) {
    steps.push(
      select.layerPixels(target.id),
      ...(target.hasMask
        ? [
            step('select.loadSelection', {
              layer: target.id,
              channel: 'mask',
              operation: 'intersect',
            }),
          ]
        : []),
      ...(r.edgeContractPx > 0 ? [select.modify('contract', r.edgeContractPx, false)] : []),
      ...(r.edgeFeatherPx > 0 ? [select.featherAt(r.edgeFeatherPx, false)] : []),
      ...(target.hasMask ? [masks.remove(target.id)] : []),
      // Making the mask uses the selection up, as Photoshop's does.
      masks.create(target.id, 'revealSelection')
    );
  }
  await pc.run('Match layer', steps);
  return {
    layer: target.name,
    curves: name,
    replaced: previous !== undefined,
    surroundPx: r.reference === 'surround' ? surround : null,
    measured: c.measured,
    channels: c.channels,
    edge: edge ? { contract_px: r.edgeContractPx, feather_px: r.edgeFeatherPx } : null,
  };
}
