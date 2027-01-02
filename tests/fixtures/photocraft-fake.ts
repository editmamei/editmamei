/**
 * A fake PhotoCraft behind the real backend: answers PhotoCraft's MCP tools from a small document
 * state (a layer tree, the active layer, a selection, a History list), lists the commands of the
 * saved catalogue (tests/fixtures/photocraft/commands.json), and records every engine command the
 * engine sends, alone or in a batch.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { encode as encodeJpeg } from 'jpeg-js';
import { afterAll } from 'vitest';
import {
  PhotoCraftBackend,
  PhotoCraftError,
  type PhotoCraftConfig,
  type PhotoCraftLink,
} from '@editmamei/backends/photocraft/backend.ts';
import { decodePng, downscale, encodeGrayPng } from '@editmamei/editors/photocraft/image.ts';

/** Holds every fake's output folder, and is removed when the test file ends. */
const OUTPUT = mkdtempSync(join(tmpdir(), 'pc-test-'));
afterAll(() => rmSync(OUTPUT, { recursive: true, force: true, maxRetries: 3 }));

/** An 8-bit RGBA PNG. */
function encodePng(rgba: Uint8Array, w: number, h: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++)
    raw.set(rgba.subarray(y * w * 4, (y + 1) * w * 4), y * (w * 4 + 1) + 1);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * The composite the fake exports: 100 by 80, dark on the left to light on the right. With the
 * bottom layer hidden (a layer measured on its own), the left half is transparent.
 */
function writeComposite(path: string, leftClear = false, view = [0, 0, 100, 80]): void {
  const [left, , w, h] = view as [number, number, number, number];
  const gray = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) gray[y * w + x] = Math.round((left + x) * 2.5);
  }
  mkdirSync(dirname(path), { recursive: true });
  if (/\.png$/i.test(path)) {
    if (!leftClear) return writeFileSync(path, encodeGrayPng(gray, w, h));
    const rgba = new Uint8Array(w * h * 4);
    gray.forEach((v, i) => rgba.set([v, v, v, left + (i % w) < 50 ? 0 : 255], i * 4));
    return writeFileSync(path, encodePng(rgba, w, h));
  }
  const rgba = new Uint8Array(w * h * 4);
  gray.forEach((v, i) => rgba.set([v, v, v, 255], i * 4));
  writeFileSync(path, encodeJpeg({ width: w, height: h, data: rgba }, 90).data);
}

export interface Catalogue {
  photocraft: string;
  /** Command id → the parameter names its documentation declares. */
  commands: Record<string, string[]>;
}

export const CATALOGUE: Catalogue = JSON.parse(
  readFileSync(join(import.meta.dirname, 'photocraft', 'commands.json'), 'utf8')
);

/** A layer to start with: a group when it has children. */
export interface FakeLayerSeed {
  name: string;
  hasMask?: boolean;
  visible?: boolean;
  /** Clipped to the layer below. */
  clipped?: boolean;
  /** An adjustment layer of this PhotoCraft kind (e.g. curves). */
  adjustment?: string;
  /** A smart object (with no Smart Filters yet). */
  smart?: boolean;
  /** Another kind of layer, such as Type. */
  kind?: string;
  /** [x, y, width, height] of its pixels. Default the whole 100 x 80 document. */
  bounds?: number[];
  /** A shape layer's fill: a color, or a gradient as PhotoCraft describes it. */
  fill?: unknown;
  children?: FakeLayerSeed[];
}

export interface FakeOptions {
  /** Command ids this PhotoCraft lacks. */
  missing?: string[];
  /** Dialogs open in the window (bridge). */
  dialogs?: unknown[];
  hasSelection?: boolean;
  /** A batch step that fails (0-based). */
  batchFailsAt?: number;
  /** doc_open of a file that is already open shows that document instead of a new one. */
  reopenShowsOpen?: boolean;
  /** What PhotoCraft's own subject/sky selection reports. */
  classical?: { selected: boolean; coverage: number };
  /** The command that leaves nothing selected, or a test of each command for it. */
  empties?: string | ((id: string, params: Record<string, unknown>) => boolean);
  /** The box around whatever is selected. */
  selected?: number[];
  /** The folders the engine is told PhotoCraft may read. Default: the temp folder. */
  readRoots?: string[];
  mode?: 'auto' | 'bridge' | 'headless';
  /** What agent_folders reports, read at each call (auto mode asks). Default: nothing. */
  agentFolders?: () => unknown;
  /** Layers above the Background, top first. */
  layers?: FakeLayerSeed[];
  /** false: the bottom layer is a normal layer, not a Background. */
  background?: boolean;
  /** Saved selections (alpha channels) the document starts with. */
  savedSelections?: string[];
  /** Saved paths the document starts with. */
  paths?: string[];
  /** Font families installed besides Arial, Georgia and Impact. */
  fonts?: string[];
  /** Recorded actions: each command a step plays. Default: one harmless action. */
  actions?: FakeAction[];
  /** The part of a placed 64 x 48 file that shows, as [x, y, width, height] in it. Default: all of it. */
  placedBox?: [number, number, number, number];
  /** The documents' resolution. Default 72. */
  ppi?: number;
  /** The most pixels a document may have for render_preview. Default: no limit. */
  previewPixels?: number;
}

export interface FakeAction {
  name: string;
  set: string | null;
  steps: [string, Record<string, unknown>][];
}

export interface SentCommand {
  id: string;
  params: Record<string, unknown>;
}

export interface FakeLayer {
  id: number;
  name: string;
  kind: string;
  visible: boolean;
  opacity: number;
  blend: string;
  hasMask: boolean;
  adjustment?: { kind: string; params: Record<string, unknown> };
  /** [x, y, width, height] of its pixels. */
  bounds?: number[] | null;
  clipped?: boolean;
  smartFilters?: Array<{
    command: string;
    params: Record<string, unknown>;
    visible: boolean;
    opacity: number;
    blend: string;
  }>;
  /** Its Smart Filters are held to a selection: one mask for all, which doc_inspect leaves out. */
  filterMask?: boolean;
  /** Its layer styles, in PhotoCraft's effects order. */
  effects?: { enabled: boolean; items: Array<{ enabled: boolean; kind: string }> };
  hasXmp?: boolean;
  /** Its XMP packet (layer.xmpMetadata). */
  xmp?: string;
  children?: FakeLayer[];
  /** A type layer's words, size in points and box, laid out by `layOut`. */
  type?: { text: string; size: number; box?: number[]; align?: string };
  /** A shape layer's fill. */
  shapeFill?: unknown;
}

/**
 * Lines as PhotoCraft's type.info lists them, for a font where every character is half its size
 * wide and a line is 1.2 times its size tall. A word too long for a line is split, and a line past
 * the bottom of the box is left out.
 */
function layOut(t: { text: string; size: number; box?: number[] }, pxPerPt: number) {
  const px = t.size * pxPerPt;
  const [, , width, height] = t.box ?? [0, 0, Infinity, Infinity];
  const room = Math.max(1, Math.floor(width! / (px / 2)));
  const chars = [...t.text];
  const lines: Array<Record<string, number>> = [];
  for (let start = 0; start < chars.length;) {
    let end = Math.min(chars.length, start + room);
    if (end < chars.length && chars[end] !== ' ') {
      const space = chars.lastIndexOf(' ', end - 1);
      if (space > start) end = space + 1;
    } else if (chars[end] === ' ') end++;
    const top = lines.length * px * 1.2;
    if (top + px > height!) break;
    const drawn = chars.slice(start, end).join('').trimEnd().length;
    lines.push({
      start,
      end,
      baseline: top + px * 0.8,
      descent: px * 0.2,
      ascent: px * 0.8,
      x0: 0,
      x1: (drawn * px) / 2,
    });
    start = end;
  }
  return lines;
}

/** layer.layerStyle.<command> and the name doc_inspect lists the style by. */
const STYLE_KINDS: Record<string, string> = {
  dropShadow: 'Drop Shadow',
  innerShadow: 'Inner Shadow',
  outerGlow: 'Outer Glow',
  innerGlow: 'Inner Glow',
  stroke: 'Stroke',
  colorOverlay: 'Color Overlay',
};

/** The layer list as doc_inspect gives it. */
const withoutFilterMasks = (list: FakeLayer[]): FakeLayer[] =>
  list.map(({ filterMask: _, ...l }) => ({
    ...structuredClone(l),
    ...(l.children ? { children: withoutFilterMasks(l.children) } : {}),
  }));

/** The list with each shape's box cut off at the canvas edge, as doc_inspect gives it. */
const cutShapes = (list: FakeLayer[], [, , width, height]: number[]): FakeLayer[] =>
  list.map((l) => {
    if (l.children) return { ...l, children: cutShapes(l.children, [0, 0, width!, height!]) };
    if (l.kind !== 'Shape' || !l.bounds) return l;
    const [x, y, w, h] = l.bounds as [number, number, number, number];
    const [x0, y0] = [Math.max(0, x), Math.max(0, y)];
    const size = [Math.min(width!, x + w) - x0, Math.min(height!, y + h) - y0];
    return { ...l, bounds: size.every((v) => v > 0) ? [x0, y0, ...size] : [0, 0, 0, 0] };
  });

/** Commands that read, or change no History row. */
const NO_HISTORY =
  /^(history\.(newSnapshot|deleteSnapshot|selectState)|channel\.target|type\.(info|fonts)|shape\.info)/;
/** Commands that leave PhotoCraft's change counter alone. */
const NO_REVISION = /^(history\.(newSnapshot|deleteSnapshot)|type\.(info|fonts)|shape\.info)$/;
/** PhotoCraft's History: the 50 states it keeps, and the row before them. */
const HISTORY_ROWS = 51;

export function fakePhotoCraft(opts: FakeOptions = {}) {
  const log: Array<{ tool: string; args: Record<string, unknown> }> = [];
  const sent: SentCommand[] = [];
  /** The active document when each command ran, in order. */
  const ranOn: Array<{ id: string; document: number }> = [];
  let nextId = 2;
  const make = (s: FakeLayerSeed): FakeLayer => ({
    id: nextId++,
    name: s.name,
    kind:
      s.kind ??
      (s.children ? 'Group' : s.adjustment ? 'Adjustment' : s.smart ? 'Smart Object' : 'Pixel'),
    ...(s.smart ? { smartFilters: [] } : {}),
    visible: s.visible ?? true,
    opacity: 1,
    blend: s.children ? 'Pass Through' : 'Normal',
    hasMask: s.hasMask ?? false,
    ...(s.clipped ? { clipped: true } : {}),
    ...(s.adjustment ? { adjustment: { kind: s.adjustment, params: {} } } : {}),
    ...(s.fill !== undefined ? { shapeFill: s.fill } : {}),
    ...(s.children ? { children: s.children.map(make) } : { bounds: s.bounds ?? [0, 0, 100, 80] }),
  });
  const background: FakeLayer = {
    id: 1,
    name: opts.background === false ? 'Layer 0' : 'Background',
    kind: 'Pixel',
    visible: true,
    opacity: 1,
    blend: 'Normal',
    hasMask: false,
    bounds: [0, 0, 100, 80],
  };
  const state = {
    active: 0,
    hasSelection: opts.hasSelection ?? false,
    documents: [
      { index: 0, name: 'photo.jpg', width: 100, height: 80, dirty: false, path: null },
      { index: 1, name: 'other.jpg', width: 120, height: 90, dirty: false, path: null },
    ] as Array<{
      index: number;
      name: string;
      width: number;
      height: number;
      dirty: boolean;
      path: string | null;
    }>,
    layers: [...(opts.layers ?? []).map(make), background] as FakeLayer[],
    activeLayer: 1,
    selectedLayers: [1] as number[],
    /** The part of the 100 x 80 picture this document shows: a crop on a duplicate narrows it. */
    view: [0, 0, 100, 80] as number[],
    /** Every History row, redo rows included; `current` is the row the document is at. */
    history: ['Open'] as string[],
    current: 0,
    revision: 1,
    nextSnapshot: 7,
    /** The alpha channels, oldest first. */
    alpha: [...(opts.savedSelections ?? [])] as string[],
    actions: structuredClone(
      opts.actions ?? [
        {
          name: 'Vignette (selection)',
          set: 'Default Actions',
          steps: [['select.modify.feather', { radius: 5 }]],
        },
      ]
    ) as FakeAction[],
    paths: [...(opts.paths ?? [])] as string[],
    workPath: false,
  };
  if (state.layers.length > 1) state.activeLayer = state.layers[0].id;
  /**
   * What a duplicate holds of its own while another document is active, by document index; the
   * documents the fake starts with, or opens, share one set of layers. `null` holds that set.
   */
  const CONTENT = [
    'layers',
    'activeLayer',
    'selectedLayers',
    'history',
    'current',
    'view',
  ] as const;
  type Content = Pick<typeof state, (typeof CONTENT)[number]> & { revision: number };
  const kept = new Map<number | null, Content>();
  const duplicates = new Set<number>();
  const contentNow = (): Content => ({
    layers: state.layers,
    activeLayer: state.activeLayer,
    selectedLayers: state.selectedLayers,
    history: state.history,
    current: state.current,
    view: state.view,
    revision: state.revision,
  });
  /** Make document `index` active, with its own layers and History when it is a duplicate. */
  function activate(index: number): void {
    const slot = (i: number) => (duplicates.has(i) ? i : null);
    const [from, to] = [slot(state.active), slot(index)];
    if (from !== to) {
      kept.set(from, contentNow());
      Object.assign(state, kept.get(to));
    }
    state.active = index;
  }
  /** Copies of layers under ids of their own. */
  const copyLayers = (list: FakeLayer[]): FakeLayer[] =>
    list.map((l) => ({
      ...structuredClone(l),
      id: nextId++,
      ...(l.children ? { children: copyLayers(l.children) } : {}),
    }));
  const ids = Object.keys(CATALOGUE.commands).filter((id) => !(opts.missing ?? []).includes(id));
  const session = () => ({ active: state.active, documents: state.documents });

  /** The list holding the layer `id`, and its place there. */
  function where(id: number, list = state.layers): { list: FakeLayer[]; at: number } | null {
    for (const [at, l] of list.entries()) {
      if (l.id === id) return { list, at };
      if (l.children) {
        const r = where(id, l.children);
        if (r) return r;
      }
    }
    return null;
  }
  const flat = (list: FakeLayer[]): FakeLayer[] =>
    list.flatMap((l) => [l, ...flat(l.children ?? [])]);
  const layerOf = (id: number) => {
    const w = where(id);
    return w ? w.list[w.at] : undefined;
  };
  const targetOf = (p: Record<string, unknown>) =>
    typeof p.layer === 'number' ? p.layer : state.activeLayer;
  function insertAbove(layer: FakeLayer, anchor = state.activeLayer): void {
    const w = where(anchor);
    // With a group selected, the new layer goes inside it, at the top.
    const group = w?.list[w.at];
    if (group?.children) {
      group.children.unshift(layer);
      state.activeLayer = layer.id;
      state.selectedLayers = [layer.id];
      return;
    }
    // Between a layer and one clipped to it, PhotoCraft clips the new layer too.
    if (w && w.list[w.at - 1]?.clipped) layer.clipped = true;
    if (w) w.list.splice(w.at, 0, layer);
    else state.layers.unshift(layer);
    state.activeLayer = layer.id;
    state.selectedLayers = [layer.id];
  }
  const pixel = (name: string): FakeLayer => ({
    id: nextId++,
    name,
    kind: 'Pixel',
    visible: true,
    opacity: 1,
    blend: 'Normal',
    hasMask: false,
    bounds: [0, 0, 100, 80],
  });
  function addRow(label: string): void {
    state.history = [...state.history.slice(0, state.current + 1), label].slice(-HISTORY_ROWS);
    state.current = state.history.length - 1;
  }

  /** One engine command against the state; its result. */
  function run(id: string, params: Record<string, unknown>): unknown {
    sent.push({ id, params });
    ranOn.push({ id, document: state.active });
    // Reads: fonts, File Info with nothing to set, a layer's XMP with no rawData.
    const read =
      id === 'type.fonts' ||
      id === 'path.list' ||
      id === 'actions.list' ||
      id === 'actions.get' ||
      (id === 'file.fileInfo' && !Object.keys(params).length) ||
      (id === 'layer.xmpMetadata' && params.rawData === undefined);
    if (!NO_REVISION.test(id) && !read) state.revision++;
    if (!NO_HISTORY.test(id) && !read) addRow(id);
    if (id === 'select.deselect') state.hasSelection = false;
    else if (id === 'select.subject' || id === 'select.sky') {
      const r = opts.classical ?? { selected: true, coverage: 0.25 };
      state.hasSelection = r.selected;
      return r;
    } else if (typeof opts.empties === 'function' ? opts.empties(id, params) : id === opts.empties)
      state.hasSelection = false;
    else if (id.startsWith('select.') && id !== 'select.inverse') state.hasSelection = true;
    switch (id) {
      case 'history.newSnapshot':
        return { snapshot: state.nextSnapshot++ };
      case 'history.selectState':
        state.current = Number(params.state);
        return { changed: true, current: state.history[state.current], state: state.current };
      case 'file.close':
        // PhotoCraft numbers its documents by position: the ones after this take the number before.
        state.documents = state.documents
          .filter((d) => d.index !== params.document)
          .map((d, index) => ({ ...d, index }));
        // A closed duplicate leaves the shared set showing; its number is free for another document.
        if (state.active === params.document) activate(state.documents[0]?.index ?? 0);
        duplicates.delete(Number(params.document));
        kept.delete(Number(params.document));
        return null;
      case 'actions.list':
        return {
          actions: state.actions.map((a) => ({ name: a.name, steps: a.steps.length, set: a.set })),
          sets: [...new Set(state.actions.map((a) => a.set).filter((x) => x !== null))],
          recording: null,
          toolRecording: false,
        };
      case 'actions.get':
      case 'actions.play': {
        const a =
          typeof params.action === 'number'
            ? state.actions[params.action]
            : state.actions.find((x) => x.name === params.action);
        if (!a) throw new Error('no such action');
        if (id === 'actions.get') return { name: a.name, steps: a.steps, set: a.set };
        return { action: a.name, ran: a.steps.length };
      }
      case 'image.crop':
        if (duplicates.has(state.active)) {
          const [x, y] = state.view as [number, number];
          state.view = [
            x + Number(params.x),
            y + Number(params.y),
            Number(params.width),
            Number(params.height),
          ];
        }
        return { documentWidth: params.width, documentHeight: params.height };
      case 'image.duplicate':
      case 'image.calculations': {
        const from = state.documents.find((d) => d.index === state.active) ?? state.documents[0];
        const index = Math.max(-1, ...state.documents.map((d) => d.index)) + 1;
        state.documents.push({ ...from, index, name: 'Untitled', dirty: false, path: null });
        if (id === 'image.duplicate') {
          const at = flat(state.layers).findIndex((l) => l.id === state.activeLayer);
          const layers = copyLayers(state.layers);
          const activeLayer = flat(layers)[at]?.id ?? layers[0]!.id;
          duplicates.add(index);
          kept.set(index, {
            layers,
            activeLayer,
            selectedLayers: [activeLayer],
            history: ['Duplicate Image'],
            current: 0,
            view: state.view,
            revision: 1,
          });
        }
        activate(index);
        return { document: index };
      }
      case 'file.new': {
        const index = Math.max(-1, ...state.documents.map((d) => d.index)) + 1;
        state.documents.push({
          index,
          name: String(params.name ?? 'Untitled'),
          width: Number(params.width),
          height: Number(params.height),
          dirty: false,
          path: null,
        });
        state.active = index;
        return { document: index };
      }
      case 'layer.new.layer': {
        const l = pixel(String(params.name ?? `Layer ${nextId}`));
        if (typeof params.opacity === 'number') l.opacity = params.opacity;
        if (typeof params.mode === 'string') l.blend = params.mode;
        insertAbove(l);
        return { layer: l.id };
      }
      case 'layer.new.layerViaCopy': {
        const l = pixel('Layer via copy');
        insertAbove(l);
        return { layer: l.id };
      }
      case 'layer.stampVisible': {
        const l = pixel('Layer stamp');
        insertAbove(l);
        return { layer: l.id };
      }
      case 'select.refineEdge': {
        const src = layerOf(state.activeLayer);
        if (params.decontaminate !== true || !src) return null;
        // The clean colors come as a masked copy; the original is hidden, the selection gone.
        const l: FakeLayer = { ...structuredClone(src), id: nextId++, hasMask: true };
        l.name = `${src.name} copy`;
        insertAbove(l, src.id);
        src.visible = false;
        state.activeLayer = l.id;
        state.hasSelection = false;
        return { layer: l.id, output: 'newLayerWithMask' };
      }
      case 'filter.convertForSmartFilters': {
        const l = layerOf(targetOf(params));
        if (l && l.kind !== 'Smart Object') {
          l.kind = 'Smart Object';
          l.smartFilters = [];
        }
        return null;
      }
      case 'layer.rasterize.smartObject': {
        const l = layerOf(targetOf(params));
        if (l?.kind !== 'Smart Object') throw new Error('not a smart object');
        l.kind = 'Pixel';
        delete l.smartFilters;
        delete l.filterMask;
        return null;
      }
      case 'layer.smartFilter.setParams':
      case 'layer.smartFilter.setVisible':
      case 'layer.smartFilter.blendingOptions':
      case 'layer.smartFilter.delete': {
        const list = layerOf(targetOf(params))?.smartFilters ?? [];
        const i = typeof params.index === 'number' ? params.index : list.length - 1;
        const f = list[i];
        if (!f) throw new Error('no such smart filter');
        if (id.endsWith('setParams')) f.params = { ...f.params, ...(params.params as object) };
        if (id.endsWith('setVisible')) f.visible = params.visible === true;
        if (id.endsWith('blendingOptions')) {
          if (typeof params.blend === 'string') f.blend = params.blend;
          if (typeof params.opacity === 'number') f.opacity = params.opacity;
        }
        if (id.endsWith('delete')) {
          list.splice(i, 1);
          if (!list.length) delete layerOf(targetOf(params))!.filterMask;
        }
        return null;
      }
      case 'layer.smartFilter.disableFilterMask':
        if (!layerOf(targetOf(params))?.filterMask) {
          throw new PhotoCraftError(
            'PhotoCraft refused command_run: the smart object has no filter mask',
            'command_failed'
          );
        }
        return null;
      case 'layer.releaseClippingMask': {
        const l = layerOf(targetOf(params));
        if (l) l.clipped = false;
        return null;
      }
      case 'layer.duplicate': {
        const src = layerOf(targetOf(params));
        if (!src) throw new Error('no such layer');
        const copy = {
          ...structuredClone(src),
          id: nextId++,
          name: String(params.name ?? `${src.name} copy`),
        };
        insertAbove(copy, src.id);
        return { layer: copy.id };
      }
      case 'layer.delete': {
        const w = where(targetOf(params));
        if (w) w.list.splice(w.at, 1);
        return null;
      }
      case 'layer.select':
        if (Array.isArray(params.layers)) {
          state.selectedLayers = params.layers as number[];
          state.activeLayer = state.selectedLayers[state.selectedLayers.length - 1];
        } else if (typeof params.layer === 'number') {
          state.activeLayer = params.layer;
          state.selectedLayers = [params.layer];
        }
        return { selected: state.selectedLayers };
      case 'layer.setProps': {
        if (Array.isArray(params.layers)) {
          for (const id of params.layers) {
            const m = layerOf(Number(id));
            if (m && typeof params.visible === 'boolean') m.visible = params.visible;
          }
          return null;
        }
        const l = layerOf(targetOf(params));
        if (!l) throw new Error('no such layer');
        if (typeof params.name === 'string') l.name = params.name;
        if (typeof params.visible === 'boolean') l.visible = params.visible;
        if (typeof params.opacity === 'number') l.opacity = params.opacity;
        if (typeof params.blend === 'string') l.blend = params.blend;
        if (typeof params.clipped === 'boolean') l.clipped = params.clipped;
        return null;
      }
      case 'layer.groupLayers': {
        const members = state.selectedLayers.map((m) => layerOf(m)).filter(Boolean) as FakeLayer[];
        const first = where(members[0]?.id ?? state.activeLayer);
        const group: FakeLayer = {
          id: nextId++,
          name: String(params.name ?? 'Group 1'),
          kind: 'Group',
          visible: true,
          opacity: 1,
          blend: 'Pass Through',
          hasMask: false,
          children: [],
        };
        const list = first?.list ?? state.layers;
        const at = first?.at ?? 0;
        for (const m of members) {
          const w = where(m.id);
          if (w) w.list.splice(w.at, 1);
          group.children!.push(m);
        }
        list.splice(Math.min(at, list.length), 0, group);
        state.activeLayer = group.id;
        return { layer: group.id };
      }
      case 'layer.ungroupLayers': {
        const w = where(targetOf(params));
        if (w) w.list.splice(w.at, 1, ...(w.list[w.at].children ?? []));
        return null;
      }
      case 'layer.moveTo': {
        const from = where(targetOf(params));
        if (!from) throw new Error('no such layer');
        const [moved] = from.list.splice(from.at, 1);
        const to = where(Number(params.target));
        if (!to) throw new Error('no such target');
        if (params.position === 'into') (to.list[to.at].children ??= []).unshift(moved);
        else to.list.splice(params.position === 'below' ? to.at + 1 : to.at, 0, moved);
        return null;
      }
      case 'layer.mergeDown': {
        const w = where(targetOf(params));
        if (w) w.list.splice(w.at, 1);
        state.activeLayer = w?.list[w.at]?.id ?? 1;
        return null;
      }
      case 'layer.mergeVisible':
      case 'layer.flattenImage':
        state.layers = [background];
        state.activeLayer = 1;
        return null;
      case 'layer.layerMask.revealAll':
      case 'layer.layerMask.hideAll':
      case 'layer.layerMask.revealSelection':
      case 'layer.layerMask.delete':
      case 'layer.layerMask.apply': {
        const l = layerOf(targetOf(params));
        if (l) l.hasMask = !/delete|apply/.test(id);
        return null;
      }
      case 'edit.transform': {
        const l = layerOf(targetOf(params));
        const quad = params.quad as number[][] | undefined;
        if (l && quad) {
          const xs = quad.map((p) => p[0]);
          const ys = quad.map((p) => p[1]);
          const x = Math.round(Math.min(...xs));
          const y = Math.round(Math.min(...ys));
          l.bounds = [x, y, Math.round(Math.max(...xs)) - x, Math.round(Math.max(...ys)) - y];
        }
        return { layers: [targetOf(params)] };
      }
      case 'layer.translate': {
        const l = layerOf(targetOf(params));
        if (l?.bounds) {
          l.bounds = [
            l.bounds[0] + Number(params.dx),
            l.bounds[1] + Number(params.dy),
            l.bounds[2],
            l.bounds[3],
          ];
        }
        return null;
      }
      case 'select.allLayers':
        if (state.layers.length < 2) throw new Error('there are no layers to select');
        return null;
      case 'layer.smartObjects.convertToSmartObject': {
        const l = layerOf(targetOf(params));
        if (l && l.kind !== 'Smart Object') {
          l.kind = 'Smart Object';
          l.smartFilters = [];
        }
        return { layer: l?.id ?? state.activeLayer };
      }
      case 'layer.layerStyle.dropShadow':
      case 'layer.layerStyle.innerShadow':
      case 'layer.layerStyle.outerGlow':
      case 'layer.layerStyle.innerGlow':
      case 'layer.layerStyle.stroke':
      case 'layer.layerStyle.colorOverlay': {
        const l = layerOf(targetOf(params))!;
        const kind = STYLE_KINDS[id.slice('layer.layerStyle.'.length)]!;
        l.effects ??= { enabled: true, items: [] };
        if (params.add === true || !l.effects.items.some((x) => x.kind === kind)) {
          l.effects.items.push({ enabled: true, kind });
        }
        return { layer: l.id };
      }
      case 'layer.layerStyle.clear': {
        const l = layerOf(targetOf(params))!;
        if (typeof params.effect === 'number') l.effects?.items.splice(params.effect, 1);
        if (params.effect === undefined || !l.effects?.items.length) delete l.effects;
        return null;
      }
      case 'layer.xmpMetadata': {
        const l = layerOf(targetOf(params))!;
        if (typeof params.rawData === 'string') {
          l.xmp = params.rawData;
          l.hasXmp = true;
          return { layer: l.id, rawData: l.xmp, changed: true };
        }
        return { layer: l.id, rawData: l.xmp ?? null, changed: false };
      }
      case 'edit.contentAwareFill': {
        if (params.output !== 'new') return null;
        const l = pixel('Content-Aware Fill');
        insertAbove(l, targetOf(params));
        return { layer: l.id };
      }
      case 'file.fileInfo':
        return {
          title: 'Falls',
          author: '',
          description: '',
          keywords: ['water'],
          copyright: '',
          copyrightStatus: 'unknown',
          camera: { make: 'Canon', model: 'EOS R6' },
        };
      case 'layer.copyToDocument': {
        const [dx, dy] = (params.offset as number[] | undefined) ?? [0, 0];
        const box = opts.placedBox ?? [0, 0, 64, 48];
        const l: FakeLayer = {
          ...pixel(String(params.name ?? 'Layer 1')),
          kind: 'Smart Object',
          bounds: [dx + box[0], dy + box[1], box[2], box[3]],
        };
        insertAbove(l);
        return { document: params.document, layers: [l.id] };
      }
      case 'type.fonts':
        if (params.family === 'Montserrat') {
          // A variable font: one listed face for each slant, every weight on its axis.
          return {
            faces: [
              { style: 'Thin Italic', italic: true, axes: [['wght', 100, 100, 900]] },
              { style: 'Thin', italic: false, axes: [['wght', 100, 100, 900]] },
            ],
          };
        }
        if (params.family === 'Inter') {
          // Fixed upright faces beside a variable font: PhotoCraft draws uprights from the fixed ones.
          return {
            faces: [
              { style: 'Regular', italic: false, axes: [] },
              { style: 'SemiBold', italic: false, axes: [] },
              { style: 'Italic', italic: true, axes: [['wght', 100, 400, 900]] },
              { style: 'Regular', italic: false, axes: [['wght', 100, 400, 900]] },
            ],
          };
        }
        if (params.family === 'Mixed') {
          // A variable font listed by its lightest weight, beside two fixed ones.
          return {
            faces: [
              { style: 'Bold', italic: false, postscriptName: 'Mixed-Bold', axes: [] },
              { style: 'Regular', italic: false, postscriptName: 'Mixed-Regular', axes: [] },
              {
                style: 'Thin',
                italic: false,
                postscriptName: 'Mixed-Thin',
                axes: [['wght', 100, 100, 900]],
              },
            ],
          };
        }
        if (params.family === 'Odd Axes') {
          return {
            faces: [
              { style: 'Regular', italic: false, axes: [['wght']] },
              { style: 'Semi Bold', italic: false, axes: [['wdth', 75, 100, 125]] },
              { style: 'Italic', italic: true, axes: 'wght' },
            ],
          };
        }
        if (params.family === 'Narrow Range') {
          return {
            faces: [{ style: 'Demi Bold', italic: false, axes: [['wght', 300, 600, 700]] }],
          };
        }
        if (params.family === 'Twin Sans') {
          // Two faces whose names are two words for one weight.
          return {
            faces: ['Black', 'Heavy', 'Black Italic', 'Heavy Italic'].map((style) => ({
              style,
              italic: style.endsWith('Italic'),
              postscriptName: `TwinSans-${style.replace(' ', '')}`,
              axes: [],
            })),
          };
        }
        if (params.family === 'Playfair Display Black') {
          return {
            faces: [{ style: 'Regular', italic: false, postscriptName: 'PlayfairDisplay-Black' }],
          };
        }
        if (params.family === 'Playfair Display') {
          return { faces: [{ style: 'Regular', italic: false, axes: [['wght', 400, 400, 900]] }] };
        }
        if (typeof params.family === 'string') {
          return params.family === 'Arial'
            ? {
                faces: [
                  { style: 'Regular', postscriptName: 'ArialMT' },
                  { style: 'Bold', postscriptName: 'Arial-BoldMT' },
                ],
              }
            : { faces: [{ style: 'Regular' }] };
        }
        return { families: ['Arial', 'Georgia', 'Impact', ...(opts.fonts ?? [])] };
      case 'type.edit':
      case 'type.setStyle': {
        const l = layerOf(Number(params.layer));
        if (!l) throw new Error('no such layer');
        l.type ??= { text: l.name, size: 12 };
        if (params.text !== undefined) l.type.text = String(params.text);
        if (params.box !== undefined) l.type.box = params.box as number[];
        if (params.size !== undefined) l.type.size = Number(params.size);
        if (params.align !== undefined) {
          const align = String(params.align);
          l.type.align = align[0]!.toUpperCase() + align.slice(1);
        }
        return null;
      }
      case 'type.info': {
        const l = layerOf(Number(params.layer));
        if (l?.kind === 'Type') l.type ??= { text: l.name, size: 12 };
        const t = l?.type;
        if (!t) throw new Error('not a type layer');
        return {
          text: t.text,
          orientation: 'Horizontal',
          pxPerPt: (opts.ppi ?? 72) / 72,
          transform: [1, 0, 0, 1, t.box?.[0] ?? 0, t.box?.[1] ?? 0],
          runs: [{ start: 0, end: t.text.length, style: { size_pt: t.size } }],
          paragraphs: [{ style: { align: t.align ?? 'Left' } }],
          shape: t.box ? { Box: { x: 0, y: 0, width: t.box[2], height: t.box[3] } } : 'Point',
          lines: layOut(t, (opts.ppi ?? 72) / 72),
        };
      }
      case 'type.create':
      case 'shape.create': {
        const l: FakeLayer = {
          ...pixel(String(params.name ?? params.text ?? 'Shape 1').slice(0, 40)),
          kind: id === 'type.create' ? 'Type' : 'Shape',
          bounds: [10, 10, 50, 20],
          ...(id === 'type.create'
            ? {
                type: {
                  text: String(params.text),
                  size: Number(params.size ?? 12),
                  ...(params.box ? { box: params.box as number[] } : {}),
                },
              }
            : {}),
        };
        insertAbove(l);
        return { layer: l.id, bounds: [10, 10, 60, 30] };
      }
      case 'path.set':
        if (params.name !== 'work' && !state.paths.includes(String(params.name))) {
          state.paths.push(String(params.name));
        }
        return null;
      case 'select.toWorkPath':
        state.workPath = true;
        return null;
      case 'path.rename':
        if (params.name === 'work') state.workPath = false;
        else state.paths = state.paths.filter((n) => n !== params.name);
        state.paths.push(String(params.to));
        return null;
      case 'path.delete':
        if (params.name === 'work') state.workPath = false;
        state.paths = state.paths.filter((n) => n !== params.name);
        return null;
      case 'path.list':
        return {
          paths: state.paths.map((name) => ({ name, knots: 2, subpaths: 1 })),
          workPath: state.workPath ? { knots: 2 } : null,
          clippingPath: null,
        };
      case 'select.saveSelection':
        if (params.channel === 'new') state.alpha.push(String(params.name));
        return null;
      case 'channel.new':
        state.alpha.push(String(params.name));
        return null;
      case 'channel.duplicate':
        if (!state.alpha.includes(String(params.channel))) throw new Error('no such channel');
        state.alpha.push(String(params.name));
        return null;
      case 'channel.delete':
        state.alpha = state.alpha.filter((n) => n !== params.channel);
        return null;
      case 'layer.newFillLayer.solidColor':
      case 'layer.newFillLayer.gradient':
      case 'gradient.fill.create': {
        // Masked to the selection, which it uses up; with none it gets a mask that hides nothing.
        const l: FakeLayer = {
          id: nextId++,
          name: id.endsWith('solidColor') ? 'Color Fill 1' : 'Gradient Fill 1',
          kind: 'Fill',
          visible: true,
          opacity: 1,
          blend: 'Normal',
          hasMask: true,
        };
        insertAbove(l);
        state.hasSelection = false;
        return { layer: l.id };
      }
      case 'shape.info': {
        const l = layerOf(Number(params.layer));
        if (l?.kind !== 'Shape') throw new Error('the target must be a shape layer');
        const [x, y, w, h] = l.bounds as [number, number, number, number];
        const corners = [
          [x, y],
          [x + w, y],
          [x + w, y + h],
          [x, y + h],
        ];
        const knots = corners.map((p) => ({ anchor: p, in: p, out: p }));
        return { fill: l.shapeFill ?? '#000000', stroke: null, path: { subpaths: [{ knots }] } };
      }
      case 'shape.edit': {
        const l = layerOf(Number(params.layer));
        if (l?.kind !== 'Shape') throw new Error('the target must be a shape layer');
        if (params.fill !== undefined) l.shapeFill = params.fill;
        return null;
      }
      case 'layer.fill.solidColor.set': {
        const l = layerOf(targetOf(params));
        if (l?.kind !== 'Fill' || l.name.startsWith('Gradient')) {
          throw new Error('not a solid color fill layer');
        }
        return null;
      }
      case 'layer.setAdjustment': {
        const l = layerOf(targetOf(params));
        if (l?.adjustment) {
          const { layer: _layer, ...rest } = params;
          const now = l.adjustment.params;
          // A setting that is an object, such as one color's levels, is merged too.
          for (const [k, v] of Object.entries(rest)) {
            const nested = v !== null && typeof v === 'object' && !Array.isArray(v);
            now[k] = nested ? { ...(now[k] as object | undefined), ...v } : v;
          }
        }
        return null;
      }
    }
    // A filter on a smart object stays on it as a Smart Filter.
    if (
      /^filter\.|^image\.adjustments\.(shadowsHighlights|colorLookup)$/.test(id) &&
      layerOf(state.activeLayer)?.kind === 'Smart Object'
    ) {
      const l = layerOf(state.activeLayer)!;
      if (!l.smartFilters!.length && state.hasSelection) l.filterMask = true;
      l.smartFilters!.push({
        command: id,
        params,
        visible: true,
        opacity: 1,
        blend: 'Normal',
      });
      return null;
    }
    if (id.startsWith('layer.newAdjustmentLayer.')) {
      const kind = id.split('.').pop()!;
      const l: FakeLayer = {
        id: nextId++,
        name: (params.name as string | undefined) ?? kind,
        kind: 'Adjustment',
        visible: true,
        opacity: 1,
        blend: 'Normal',
        hasMask: true,
        adjustment: { kind, params },
        ...(params.clipToPrevious === true ? { clipped: true } : {}),
      };
      insertAbove(l);
      // Masked to the selection, which it uses up; with none it gets a mask that hides nothing.
      state.hasSelection = false;
      return { layer: l.id };
    }
    return null;
  }

  const link: PhotoCraftLink = {
    serverVersion: () => 'photocraft test',
    close: async () => undefined,
    async callTool(tool, args) {
      log.push({ tool, args });
      switch (tool) {
        case 'command_list':
          if (typeof args.id === 'string') {
            return {
              data: ids.includes(args.id) ? [{ id: args.id, label: args.id, params: '{}' }] : [],
              images: [],
            };
          }
          return { data: ids.map((id) => ({ id, label: id, enabled: true })), images: [] };
        case 'control_call':
          return { data: { session: session(), dialogs: opts.dialogs ?? [] }, images: [] };
        case 'agent_folders':
          return { data: opts.agentFolders?.() ?? {}, images: [] };
        case 'session_list':
          return { data: session(), images: [] };
        case 'doc_select':
        case 'ui_menu_invoke': {
          const i =
            typeof args.index === 'number' ? args.index : Number(String(args.id).split('.').pop());
          activate(i);
          return { data: {}, images: [] };
        }
        case 'doc_open': {
          const open = state.documents.find((d) => d.path === String(args.path));
          if (opts.reopenShowsOpen && open) {
            state.active = open.index;
            return { data: { warnings: [] }, images: [] };
          }
          const index = Math.max(-1, ...state.documents.map((d) => d.index)) + 1;
          state.documents.push({
            index,
            name: String(args.path).split(/[\\/]/).pop() ?? 'opened',
            width: 64,
            height: 48,
            dirty: false,
            path: String(args.path),
          });
          state.active = index;
          return { data: { warnings: [] }, images: [] };
        }
        case 'doc_inspect':
          return {
            data: {
              width: state.view[2],
              height: state.view[3],
              mode: 'RGB',
              depth: 8,
              resolution: opts.ppi ?? 72,
              hasSelection: state.hasSelection,
              selectionBounds: state.hasSelection ? (opts.selected ?? [0, 0, 10, 10]) : null,
              history: state.history.slice(0, state.current + 1),
              revision: state.revision,
              layers: cutShapes(withoutFilterMasks(state.layers), state.view),
              activeLayer: state.activeLayer,
              selectedLayers: state.selectedLayers,
              channels: { alpha: state.alpha.map((name, i) => ({ name, index: 3 + i })) },
            },
            images: [],
          };
        case 'doc_export':
          writeComposite(String(args.path), state.layers.at(-1)?.visible === false, state.view);
          return { data: { path: args.path, warnings: [] }, images: [] };
        case 'render_preview': {
          const limit = opts.previewPixels ?? Infinity;
          if (state.view[2]! * state.view[3]! > limit) {
            throw new PhotoCraftError(
              `PhotoCraft refused render_preview: automation preview source exceeds ${limit} pixels`,
              'command_failed'
            );
          }
          // Headless only. A picture it need not shrink keeps its transparency.
          const file = join(mkdtempSync(join(tmpdir(), 'pc-fake-')), 'picture.png');
          writeComposite(file, state.layers.at(-1)?.visible === false, state.view);
          const full = decodePng(readFileSync(file));
          rmSync(dirname(file), { recursive: true });
          const small = downscale(full, Number(args.max_side ?? 1024));
          return {
            data: null,
            images: [
              {
                data: encodePng(small.data, small.width, small.height).toString('base64'),
                mimeType: 'image/png',
              },
            ],
          };
        }
        case 'doc_save':
          return { data: { path: args.path, warnings: [] }, images: [] };
        case 'command_run':
          return {
            data: run(String(args.id), (args.params ?? {}) as Record<string, unknown>),
            images: [],
          };
        case 'command_batch': {
          const steps = args.steps as Array<{ id: string; params: Record<string, unknown> }>;
          const at = opts.batchFailsAt ?? -1;
          const results: Array<{ ok: boolean; error?: string; result?: unknown }> = [];
          for (const [i, s] of steps.entries()) {
            if (i === at) {
              results.push({ ok: false, error: 'boom' });
              break;
            }
            results.push({ ok: true, result: run(s.id, s.params) });
          }
          return {
            data: {
              completed: at < 0 ? steps.length : at,
              failed: at < 0 ? 0 : 1,
              results,
            },
            images: [],
          };
        }
        default:
          return { data: {}, images: [] };
      }
    },
  };
  const config: PhotoCraftConfig = {
    cli: 'photocraft-cli',
    mode: opts.mode ?? 'bridge',
    port: 1,
    writeRoot: mkdtempSync(join(OUTPUT, 'out-')),
    readRoots: opts.readRoots ?? [tmpdir()],
  };
  const backend = new PhotoCraftBackend(config, { openLink: async () => link });
  /** The engine commands sent, in order (command_run and batch steps alike). */
  const commands = () => sent.map((s) => s.id);
  return { backend, log, sent, commands, state, ranOn };
}
