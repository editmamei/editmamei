/**
 * paint and retouch in PhotoCraft. PhotoCraft's brush commands take the stroke as a list of
 * points, so curves (handles) are sampled into points here and jitter is applied first, with the
 * same math as Photoshop's brush stroke so one call draws the same line in both. Unless in place,
 * paint makes a copy of the layer, and a retouch goes on the layer's retouch copy. Fill, patch and
 * move work on the area (a region cut to the selection, or the selection), and the selection there
 * was is put back afterwards.
 */
import { PhotoCraftError, type PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import { withArticle } from '../../utils/article.js';
import { SMART, sf } from './effects.js';
import { layerState, pick, type FoundLayer } from './layers.js';
import { isRetouchCopy, RETOUCH_COPY, retouchCopyName, shownBy, workLayer } from './stack.js';
import { channels, layers, select, step, type Step } from './steps.js';

export type Pt = [number, number];
export interface Handle {
  in?: Pt;
  out?: Pt;
}

/** A value in [-1, 1] that depends only on its inputs (brush-tools.ts's jitter, unchanged). */
function noise(i: number, seed: number, salt: number): number {
  const v = Math.sin(i * 12.9898 + seed * 78.233 + salt * 37.719) * 43758.5453;
  return (v - Math.floor(v)) * 2 - 1;
}

/**
 * The stroke as the points PhotoCraft paints through: inner points jittered (handles ride along),
 * the path closed if asked, and each curved segment sampled into short straight steps.
 */
export function strokePoints(
  points: Pt[],
  handles: Handle[] | undefined,
  closed = false,
  jitter = 0
): Pt[] {
  let anchors = points.map((p, i) => ({ p, h: handles?.[i] ?? {} }));
  if (jitter > 0 && anchors.length >= 3) {
    anchors = anchors.map((a, i) => {
      if (i === 0 || i === anchors.length - 1) return a;
      const seed = a.p[0] * 0.0173 + a.p[1] * 0.0297;
      const dx = jitter * noise(i, seed, 1);
      const dy = jitter * noise(i, seed, 2);
      const move = (q?: Pt): Pt | undefined => (q ? [q[0] + dx, q[1] + dy] : undefined);
      return { p: [a.p[0] + dx, a.p[1] + dy] as Pt, h: { in: move(a.h.in), out: move(a.h.out) } };
    });
  }
  if (closed && anchors.length > 1) anchors = [...anchors, anchors[0]!];
  const out: Pt[] = [anchors[0]!.p];
  for (let i = 1; i < anchors.length; i++) {
    const a = anchors[i - 1]!;
    const b = anchors[i]!;
    const c1 = a.h.out ?? a.p;
    const c2 = b.h.in ?? b.p;
    if (!a.h.out && !b.h.in) {
      out.push(b.p);
      continue;
    }
    const length =
      Math.hypot(c1[0] - a.p[0], c1[1] - a.p[1]) +
      Math.hypot(c2[0] - c1[0], c2[1] - c1[1]) +
      Math.hypot(b.p[0] - c2[0], b.p[1] - c2[1]);
    const n = Math.min(200, Math.max(4, Math.ceil(length / 6)));
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      const u = 1 - t;
      const w = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
      out.push([
        w[0]! * a.p[0] + w[1]! * c1[0] + w[2]! * c2[0] + w[3]! * b.p[0],
        w[0]! * a.p[1] + w[1]! * c1[1] + w[2]! * c2[1] + w[3]! * b.p[1],
      ]);
    }
  }
  return out.map(([x, y]) => [Math.round(x * 100) / 100, Math.round(y * 100) / 100]);
}

/** The layer a call paints: a pixel layer, refused otherwise with what to do. */
export function paintable(l: FoundLayer, what: string): void {
  if (l.group) {
    throw new PhotoCraftError(`${l.name} is a group: ${what} a layer inside it.`, 'bad_input');
  }
  if (l.kind !== 'Pixel') {
    throw new PhotoCraftError(
      `${l.name} is ${withArticle(l.kind.toLowerCase())} layer, and only a pixel layer can take this: layer op=rasterize it first, or ${what} another layer.`,
      'bad_input'
    );
  }
}

/** Duplicate the layer for a call to work on; its id. */
async function copyOf(pc: PhotoCraftBackend, l: FoundLayer, name: string): Promise<number> {
  const [r] = await pc.run('Duplicate Layer', [layers.duplicate(l.id, name)]);
  const id = (r as { layer?: number } | null)?.layer;
  if (id === undefined) throw new PhotoCraftError('PhotoCraft made no copy.', 'command_failed');
  return id;
}

export interface Painted {
  /** The layer that took the paint. */
  layer: string;
  /** It is a new layer above the one the call was for. */
  copy: boolean;
  /** The smart object a retouch was asked to paint on itself: a copy took the paint instead. */
  smart?: string;
}

/**
 * Run `make(layerId)` on the layer or a copy of it named `copyName`. The copy sits above the
 * layer, so the original stays as it was. It is a copy of the layer's retouch copy when that
 * covers it.
 */
export async function onLayerOrCopy(
  pc: PhotoCraftBackend,
  index: number,
  layerName: string | undefined,
  inPlace: boolean,
  copyName: (l: FoundLayer) => string,
  what: string,
  make: (layer: number) => Step[]
): Promise<Painted> {
  await pc.editing(index);
  const s = await layerState(pc);
  const found = pick(s.all, s.active, layerName);
  const l = inPlace ? found : shownBy(s.all, found);
  paintable(l, what);
  return pc.verbCall(async () => {
    const id = inPlace ? l.id : await copyOf(pc, l, copyName(l));
    await pc.run(what, [layers.target(id), ...make(id)]);
    const name = inPlace ? l.name : copyName(l);
    return { layer: name, copy: !inPlace };
  });
}

/**
 * The pixels a retouch works on. In place, the layer itself. Else its retouch copy, a whole copy
 * right above it: the visible one it has, so that every repair adds to the last, or a new one. A
 * smart object's copy is made of pixels, as it shows; the smart object stays editable underneath,
 * also when in place was asked for, as it has no pixels of its own to paint on.
 */
async function retouchLayer(
  pc: PhotoCraftBackend,
  index: number,
  layerName: string | undefined,
  asked: boolean,
  what: string
): Promise<{ layer: FoundLayer; ready: () => Promise<{ id: number } & Painted> }> {
  await pc.editing(index);
  const s = await layerState(pc);
  const l =
    (layerName === undefined ? workLayer(s.all, s.active, true) : undefined) ??
    pick(s.all, s.active, layerName);
  const inPlace = asked && l.kind !== SMART;
  const smart = asked && !inPlace ? { smart: l.name } : {};
  if (l.kind !== SMART) paintable(l, what);
  const on = inPlace ? l : shownBy(s.all, l);
  if (inPlace || (isRetouchCopy(on) && on.kind === 'Pixel')) {
    return { layer: on, ready: async () => ({ id: on.id, layer: on.name, copy: false, ...smart }) };
  }
  return {
    layer: on,
    ready: async () => {
      const name = retouchCopyName(s.all, on);
      const made = await copyOf(pc, on, name);
      if (on.kind !== SMART) return { id: made, layer: name, copy: true };
      await pc.run('Make pixels', [sf.rasterize(made)]);
      const copy = (await layerState(pc)).all.find((x) => x.name === name);
      if (!copy) throw new PhotoCraftError('PhotoCraft made no copy.', 'command_failed');
      return { id: copy.id, layer: name, copy: true, ...smart };
    },
  };
}

// ── paint ──

export type PaintTool =
  'brush' | 'pencil' | 'eraser' | 'dodge' | 'burn' | 'sponge' | 'blur' | 'sharpen' | 'smudge';

export interface PaintRequest {
  points: Pt[];
  size: number;
  /** 0-100, as the verb gives them. */
  hardness?: number;
  opacity?: number;
  flow?: number;
  color?: string;
  preset?: string;
  inPlace: boolean;
}

/** The command a tool runs and its params: brush, pencil and eraser take 0-1, the rest 0-100. */
export function paintStep(tool: PaintTool, r: PaintRequest, layer: number): Step {
  const frac = (v?: number) => (v === undefined ? undefined : v / 100);
  switch (tool) {
    case 'brush':
    case 'eraser':
      return step('paint.stroke', {
        points: r.points,
        size: r.size,
        hardness: frac(r.hardness),
        opacity: frac(r.opacity),
        flow: frac(r.flow),
        color: r.color,
        preset: r.preset,
        ...(tool === 'eraser' ? { erase: true } : {}),
      });
    case 'pencil':
      return step('paint.pencil', {
        points: r.points,
        size: r.size,
        opacity: frac(r.opacity),
        color: r.color,
        preset: r.preset,
      });
    default:
      return step(`paint.${tool}`, {
        points: r.points,
        size: r.size,
        hardness: r.hardness,
        opacity: r.opacity,
        flow: r.flow,
        layer,
      });
  }
}

export async function paintStroke(
  pc: PhotoCraftBackend,
  index: number,
  layerName: string | undefined,
  tool: PaintTool,
  r: PaintRequest
): Promise<Painted> {
  return onLayerOrCopy(
    pc,
    index,
    layerName,
    r.inPlace,
    (l) => `Brush Stroke (${l.name})`,
    'paint',
    (id) => [paintStep(tool, r, id)]
  );
}

// ── retouch: brush strokes ──

export interface BrushRetouch {
  points: Pt[];
  offset: Pt;
  size: number;
  hardness?: number;
  opacity?: number;
  flow?: number;
  /** clone: sample this layer instead. */
  sourceLayer?: string;
  inPlace: boolean;
}

/** Run `make(layerId)` on the layer a retouch works on. */
async function brushRetouch(
  pc: PhotoCraftBackend,
  index: number,
  layerName: string | undefined,
  inPlace: boolean,
  what: string,
  make: (layer: number) => Step[]
): Promise<Painted> {
  const { ready } = await retouchLayer(pc, index, layerName, inPlace, what);
  return pc.verbCall(async () => {
    const { id, ...painted } = await ready();
    await pc.run(what, [layers.target(id), ...make(id)]);
    return painted;
  });
}

export async function healOrClone(
  pc: PhotoCraftBackend,
  index: number,
  layerName: string | undefined,
  kind: 'heal' | 'clone',
  r: BrushRetouch
): Promise<Painted> {
  let source: number | undefined;
  if (r.sourceLayer !== undefined) {
    await pc.editing(index);
    const s = await layerState(pc);
    const hits = s.all.filter((l) => !l.group && l.name === r.sourceLayer);
    if (hits.length !== 1) {
      throw new PhotoCraftError(
        hits.length
          ? `${hits.length} layers are named "${r.sourceLayer}": rename one so source_layer can say which.`
          : `No layer is named "${r.sourceLayer}". inspect what=layers lists them.`,
        'bad_input'
      );
    }
    source = hits[0]!.id;
  }
  const brush = {
    points: r.points,
    size: r.size,
    hardness: r.hardness,
    opacity: r.opacity,
    flow: r.flow,
    offset: r.offset,
    // One offset all along the stroke, as Photoshop's aligned sampling.
    aligned: true,
  };
  return brushRetouch(pc, index, layerName, r.inPlace, kind, (id) => [
    kind === 'heal'
      ? step('paint.healingBrush', { ...brush, layer: id })
      : step('paint.cloneStamp', {
          ...brush,
          layer: id,
          ...(source !== undefined ? { sourceLayer: source, sampleLayer: 'current' } : {}),
        }),
  ]);
}

export async function spotHeal(
  pc: PhotoCraftBackend,
  index: number,
  layerName: string | undefined,
  spots: Array<{ x: number; y: number; radius: number }>,
  inPlace: boolean
): Promise<Painted> {
  return brushRetouch(pc, index, layerName, inPlace, 'spot heal', (id) =>
    spots.map((s) =>
      step('paint.spotHealing', {
        points: [[s.x, s.y]],
        size: Math.max(1, Math.round(s.radius * 2)),
        layer: id,
        type: 'contentAware',
      })
    )
  );
}

// ── retouch: an area ──

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const KEEP = 'editmamei-retouch-keep';

/**
 * The steps that make the area the selection, and those that put back what was selected. The area
 * is the region cut to the selection, the selection alone, or the region alone.
 */
async function area(
  pc: PhotoCraftBackend,
  region: Box | undefined,
  boxes?: Box[],
  make?: () => Promise<void>
): Promise<Area> {
  const had = (await layerState(pc)).hasSelection;
  if (make) {
    return {
      before: had ? [channels.storeSelection(KEEP), channels.targetComposite()] : [],
      make,
      after: restore(had),
    };
  }
  if (boxes?.length) {
    const before = [
      ...(had ? [channels.storeSelection(KEEP), channels.targetComposite()] : []),
      ...boxes.map((b, i) => select.rect(b, { mode: i === 0 ? 'replace' : 'add' })),
    ];
    return { before, after: restore(had) };
  }
  if (!region) {
    if (!had) {
      throw new PhotoCraftError(
        'Nothing to repair: give region, or select the area first. Nothing was changed.',
        'bad_input'
      );
    }
    return { before: [], after: [] };
  }
  if (!had) return { before: [select.rect(region)], after: [select.deselect()] };
  return {
    before: [
      channels.storeSelection(KEEP),
      channels.targetComposite(),
      select.rect(region, { mode: 'intersect' }),
    ],
    after: restore(true),
  };
}

const restore = (had: boolean): Step[] =>
  had
    ? [channels.loadSelection(KEEP), channels.remove(KEEP), channels.targetComposite()]
    : [select.deselect()];

type Area = { before: Step[]; make?: () => Promise<void>; after: Step[] };

/** Run `steps` on the area, putting the selection back even when they fail. */
async function onArea(
  pc: PhotoCraftBackend,
  label: string,
  a: Area,
  steps: Step[]
): Promise<unknown[]> {
  if (a.before.length || a.make) {
    if (a.before.length) await pc.run('Select area', a.before);
    try {
      await a.make?.();
    } catch (e) {
      // The failure is the news, not a restore that fails after it.
      if (a.after.length) await pc.run('Restore selection', a.after).catch(() => undefined);
      throw e;
    }
    if (!(await layerState(pc)).hasSelection) {
      if (a.after.length) await pc.run('Restore selection', a.after);
      throw new PhotoCraftError(
        'region lies outside the selection, so nothing is left to repair. Clear the selection with select mode=none, or give a region inside it. Nothing was changed.',
        'bad_input'
      );
    }
  }
  let done: unknown[];
  try {
    done = await pc.run(label, steps);
  } catch (e) {
    if (a.after.length) await pc.run('Restore selection', a.after).catch(() => undefined);
    throw e;
  }
  if (a.after.length) await pc.run('Restore selection', a.after);
  return done;
}

export interface FillRequest {
  region?: Box;
  /** Boxes to replace instead of region (an object by name). */
  boxes?: Box[];
  /** Selects the area itself instead (an object's outline). */
  select?: () => Promise<void>;
  colorAdaptation: boolean;
  rotate: boolean;
  scale: boolean;
  mirror: boolean;
  /** 0..1, for the fill layer (not in place). */
  opacity?: number;
  /** PhotoCraft's blend name, for the fill layer (not in place). */
  blend?: string;
  inPlace: boolean;
}

/**
 * Content-Aware Fill, in place or on the layer's retouch copy. One given an opacity or a blend goes
 * on a new layer of its own above that (PhotoCraft's "New Layer" output), or above the layer itself
 * when it is plain pixels and has no copy; the layer it was made from stays the active one, so the
 * next repair is of the photo and not of the patch.
 */
export async function contentAwareFill(
  pc: PhotoCraftBackend,
  index: number,
  layerName: string | undefined,
  r: FillRequest
): Promise<Painted> {
  const { layer: l, ready } = await retouchLayer(pc, index, layerName, r.inPlace, 'fill');
  const at = await area(pc, r.region, r.boxes, r.select);
  const fresh = r.opacity !== undefined || r.blend !== undefined;
  return pc.verbCall(async () => {
    const { id, ...on }: { id: number } & Painted =
      fresh && l.kind !== SMART ? { id: l.id, layer: l.name, copy: false } : await ready();
    const before = (await layerState(pc)).all.map((x) => x.id);
    await onArea(pc, 'Content-Aware Fill', at, [
      layers.target(id),
      step('edit.contentAwareFill', {
        layer: id,
        colorAdaptation: r.colorAdaptation ? 'default' : 'none',
        rotationAdaptation: r.rotate ? 'medium' : 'none',
        scale: r.scale,
        mirror: r.mirror,
        output: fresh ? 'new' : 'current',
      }),
    ]);
    if (!fresh) return on;
    const made = (await layerState(pc)).all.find((x) => !before.includes(x.id));
    if (!made) throw new PhotoCraftError('PhotoCraft made no fill layer.', 'command_failed');
    const name = `Retouch (${l.name.replace(RETOUCH_COPY, '')})`;
    await pc.run('Fill layer', [
      step('layer.setProps', { layer: made.id, name, opacity: r.opacity, blend: r.blend }),
      layers.target(id),
    ]);
    return { ...on, layer: name, copy: true };
  });
}

export interface PatchRequest {
  region?: Box;
  offset: Pt;
  structure: number;
  color: number;
  sampleAllLayers?: boolean;
  /** false: destination mode (the area is the clean source, patched onto offset). */
  useSource: boolean;
  inPlace: boolean;
}

/** A content-aware patch: the area rebuilt from the pixels `offset` away. */
export async function patch(
  pc: PhotoCraftBackend,
  index: number,
  layerName: string | undefined,
  r: PatchRequest
): Promise<Painted> {
  return areaRetouch(pc, index, layerName, r.inPlace, r.region, 'Patch', (id) =>
    step('paint.patch', {
      offset: r.offset,
      mode: r.useSource ? 'source' : 'destination',
      contentAware: true,
      structure: r.structure,
      color: r.color,
      sampleAllLayers: r.sampleAllLayers,
      layer: id,
    })
  );
}

export interface MoveRequest {
  region?: Box;
  offset: Pt;
  structure: number;
  color: number;
  sampleAllLayers?: boolean;
  inPlace: boolean;
}

/** Content-Aware Move: what is in the area goes `offset` away and its hole is filled. */
export async function contentAwareMove(
  pc: PhotoCraftBackend,
  index: number,
  layerName: string | undefined,
  r: MoveRequest
): Promise<Painted> {
  return areaRetouch(pc, index, layerName, r.inPlace, r.region, 'Content-Aware Move', (id) =>
    step('paint.contentAwareMove', {
      offset: r.offset,
      mode: 'move',
      structure: r.structure,
      color: r.color,
      sampleAllLayers: r.sampleAllLayers,
      layer: id,
    })
  );
}

async function areaRetouch(
  pc: PhotoCraftBackend,
  index: number,
  layerName: string | undefined,
  inPlace: boolean,
  region: Box | undefined,
  label: string,
  make: (layer: number) => Step
): Promise<Painted> {
  const { ready } = await retouchLayer(pc, index, layerName, inPlace, 'retouch');
  const at = await area(pc, region);
  return pc.verbCall(async () => {
    const { id, ...painted } = await ready();
    await onArea(pc, label, at, [layers.target(id), make(id)]);
    return painted;
  });
}
