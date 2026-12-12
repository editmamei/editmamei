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
  layers?: Array<{
    id: number;
    name: string;
    kind: string;
    visible: boolean;
    opacity: number;
    blend: string;
    hasMask: boolean;
    adjustment?: { kind: string; params: unknown };
  }>;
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
}

export interface DocumentInfo {
  index: number;
  name: string;
  width: number;
  height: number;
  mode: string;
  depth: number;
  /** Top to bottom. */
  layers: LayerInfo[];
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
  return {
    index: doc.index,
    name: doc.name,
    width: Number(d.width ?? doc.width),
    height: Number(d.height ?? doc.height),
    mode: String(d.mode ?? ''),
    depth: Number(d.depth ?? 0),
    layers: (d.layers ?? []).map((l) => ({
      id: l.id,
      name: l.name,
      kind: l.kind,
      visible: l.visible,
      opacity: Math.round(l.opacity * 100),
      blend: l.blend,
      mask: l.hasMask,
      ...(l.adjustment ? { adjustment: l.adjustment.kind, settings: l.adjustment.params } : {}),
    })),
    hasSelection: Boolean(d.hasSelection),
    selectionBounds: d.selectionBounds ?? null,
    history: d.history ?? [],
  };
}
