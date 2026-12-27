/** inspect in PhotoCraft. */
import type { PhotoCraftBackend } from '../../backends/photocraft/backend.js';

/** A document as PhotoCraft's doc_inspect reports it. */
interface Inspected {
  width?: number;
  height?: number;
  mode?: string;
  depth?: number;
  hasSelection?: boolean;
  selectionBounds?: number[] | null;
  history?: string[];
  layers?: RawInspectedLayer[];
  activeLayer?: number | null;
  /** The Channels panel: `alpha` holds the saved selections. */
  channels?: { alpha?: Array<{ name: string; index: number }> };
}

interface RawInspectedLayer {
  id: number;
  name: string;
  kind: string;
  visible: boolean;
  opacity: number;
  blend: string;
  hasMask: boolean;
  adjustment?: { kind: string; params: unknown };
  /** A group's layers, top first. */
  children?: RawInspectedLayer[];
}

export interface LayerInfo {
  id: number;
  name: string;
  kind: string;
  visible: boolean;
  /** 0..100 */
  opacity: number;
  blend: string;
  mask: boolean;
  adjustment?: string;
  settings?: unknown;
  /** The group it is in, by name. */
  group?: string;
}

function walk(list: RawInspectedLayer[] = [], group?: string): LayerInfo[] {
  return list.flatMap((l) => [
    {
      id: l.id,
      name: l.name,
      kind: Array.isArray(l.children) ? 'Group' : l.kind,
      visible: l.visible,
      opacity: Math.round(l.opacity * 100),
      blend: l.blend,
      mask: l.hasMask,
      ...(l.adjustment ? { adjustment: l.adjustment.kind, settings: l.adjustment.params } : {}),
      ...(group !== undefined ? { group } : {}),
    },
    ...walk(l.children, l.name),
  ]);
}

export interface DocumentInfo {
  index: number;
  name: string;
  width: number;
  height: number;
  mode: string;
  depth: number;
  /** Top to bottom; a group's layers follow it. */
  layers: LayerInfo[];
  /** The selected layer, by name. */
  activeLayer?: string;
  hasSelection: boolean;
  selectionBounds: number[] | null;
  history: string[];
}

/** Read the ACTIVE document (callers target it first). */
export async function readActive(pc: PhotoCraftBackend): Promise<Inspected> {
  return (await pc.call<Inspected>('doc_inspect', {})).data ?? {};
}

export async function inspectDocument(pc: PhotoCraftBackend, index: number): Promise<DocumentInfo> {
  const doc = await pc.target(index);
  const d = await readActive(pc);
  const layers = walk(d.layers);
  const active = layers.find((l) => l.id === d.activeLayer)?.name;
  return {
    index: doc.index,
    name: doc.name,
    width: Number(d.width ?? doc.width),
    height: Number(d.height ?? doc.height),
    mode: String(d.mode ?? ''),
    depth: Number(d.depth ?? 0),
    layers,
    ...(active !== undefined ? { activeLayer: active } : {}),
    hasSelection: Boolean(d.hasSelection),
    selectionBounds: d.selectionBounds ?? null,
    history: d.history ?? [],
  };
}
