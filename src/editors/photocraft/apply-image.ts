/**
 * Apply Image and Calculations in PhotoCraft: one channel of a layer (or of everything visible)
 * blended into a layer, or two channels blended into a new saved selection.
 */
import { PhotoCraftError, type PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import { readActive } from './inspect.js';
import { layerState, pick, type FoundLayer } from './layers.js';
import { onLayerOrCopy, type Painted } from './paint.js';
import { listSelections } from './selection.js';
import { step } from './steps.js';

export type ChannelName = 'rgb' | 'red' | 'green' | 'blue' | 'saved';

/** Each shared channel blend as PhotoCraft names it; linear_dodge is Add at scale 1, offset 0. */
const BLENDS: Record<string, string> = {
  normal: 'normal',
  multiply: 'multiply',
  screen: 'screen',
  overlay: 'overlay',
  darken: 'darken',
  lighten: 'lighten',
  soft_light: 'softLight',
  hard_light: 'hardLight',
  difference: 'difference',
  exclusion: 'exclusion',
  subtract: 'subtract',
  linear_dodge: 'add',
};

export function channelBlend(mode: string): string {
  const b = BLENDS[mode];
  if (!b) throw new PhotoCraftError(`No channel blend "${mode}".`, 'bad_input');
  return b;
}

export interface ChannelSource {
  /** A layer by name, or "merged" (the default) for everything visible. */
  layer?: string;
  channel: ChannelName;
  /** The saved selection, for channel saved. */
  saved?: string;
}

/** A source in PhotoCraft's terms: {layer, channel}, checked against the document. */
async function sourceOf(
  pc: PhotoCraftBackend,
  index: number,
  s: ChannelSource,
  all: FoundLayer[]
): Promise<Record<string, unknown>> {
  const layer = s.layer === undefined || s.layer === 'merged' ? 'merged' : pick(all, null, s.layer);
  if (typeof layer !== 'string' && layer.group) {
    throw new PhotoCraftError(`${layer.name} is a group: read a layer inside it.`, 'bad_input');
  }
  let channel: unknown = s.channel === 'rgb' ? 'composite' : s.channel;
  if (s.channel === 'saved') {
    const saved = await listSelections(pc, index);
    if (s.saved === undefined || !saved.includes(s.saved)) {
      throw new PhotoCraftError(
        `No saved selection named "${s.saved ?? ''}". Saved: ${saved.join(', ') || 'none'}.`,
        'bad_input'
      );
    }
    channel = { name: s.saved };
  }
  return { layer: typeof layer === 'string' ? layer : layer.id, channel };
}

export interface ApplyRequest {
  layer?: string;
  source: ChannelSource;
  blend: string;
  /** 0-100. */
  opacity?: number;
  inPlace: boolean;
}

/**
 * Blend the source into the layer (or a copy of it, "Apply Image (<layer>)"), confined to the
 * selection when there is one, as Photoshop's Apply Image is.
 */
export async function applyImage(
  pc: PhotoCraftBackend,
  index: number,
  r: ApplyRequest
): Promise<Painted> {
  await pc.editing(index);
  const { all } = await layerState(pc);
  const source = await sourceOf(pc, index, r.source, all);
  return onLayerOrCopy(
    pc,
    index,
    r.layer,
    r.inPlace,
    (l) => `Apply Image (${l.name})`,
    'apply the image to',
    () => [
      step('image.applyImage', {
        source,
        blending: channelBlend(r.blend),
        ...(r.opacity !== undefined ? { opacity: r.opacity } : {}),
      }),
    ]
  );
}

export interface CalculationsRequest {
  one: ChannelSource;
  two: ChannelSource;
  blend: string;
  opacity?: number;
  name?: string;
}

/** Blend two channels into a new saved selection; its name. */
export async function calculations(
  pc: PhotoCraftBackend,
  index: number,
  r: CalculationsRequest
): Promise<string> {
  await pc.editing(index);
  const { all } = await layerState(pc);
  const source1 = await sourceOf(pc, index, r.one, all);
  const source2 = await sourceOf(pc, index, r.two, all);
  const [made] = await pc.run('Calculations', [
    step('image.calculations', {
      source1,
      source2,
      blending: channelBlend(r.blend),
      ...(r.opacity !== undefined ? { opacity: r.opacity } : {}),
      result: 'newChannel',
      ...(r.name !== undefined ? { name: r.name } : {}),
    }),
  ]);
  const at = (made as { channel?: number } | null)?.channel;
  const alpha = (await readActive(pc)).channels?.alpha;
  const name = alpha?.find((c) => c.index === at)?.name ?? r.name;
  if (!name) throw new PhotoCraftError('PhotoCraft made no saved selection.', 'command_failed');
  return name;
}
