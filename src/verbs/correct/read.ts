/**
 * What a correction reads from the document, through the verbs that read it, so it works the same
 * in every editor. Nothing is read until it is needed, each thing at most once, and what can't be
 * read is undefined: the call then asks instead.
 */
import type { Args } from './work.js';

/** Runs a reading verb on the call's document: its structured result, or undefined. */
export type Run = (verb: string, op: string, args: Args) => Promise<Args | undefined>;

export interface LayerRead {
  name: string;
  kind: 'pixel' | 'adjustment' | 'group' | 'text' | 'other';
  visible: boolean;
}

/** A text layer that shows. `cut`: it says more than `words`, or what it says can't be told. */
export interface TextRead {
  name: string;
  words?: string;
  cut?: boolean;
  at?: Box;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const num = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined);
const obj = (v: unknown): Args => (typeof v === 'object' && v !== null ? (v as Args) : {});
const list = (v: unknown): Args[] => (Array.isArray(v) ? (v as Args[]) : []);

/** A box as an editor tells it: four numbers, or its corner with a size or with the other corner. */
function boxIn(v: unknown): Box | undefined {
  const b = obj(v);
  const left = num(b.left) ?? num(b.x);
  const top = num(b.top) ?? num(b.y);
  const [x, y, width, height] = Array.isArray(v)
    ? (v as unknown[]).map(num)
    : [
        left,
        top,
        num(b.width) ?? (num(b.right) ?? 0) - (left ?? 0),
        num(b.height) ?? (num(b.bottom) ?? 0) - (top ?? 0),
      ];
  if (x === undefined || y === undefined || !width || !height || width < 0 || height < 0) {
    return undefined;
  }
  return { x, y, width, height };
}

/** The editors' own words for a layer's kind. */
function kindOf(l: Args): LayerRead['kind'] {
  const kind = String(l.kind ?? '').toLowerCase();
  if (l.is_group === true || /group|layerset/.test(kind)) return 'group';
  if (l.is_text_layer === true || /text|^type$/.test(kind)) return 'text';
  if (/normal|pixel|smartobject|smart object/.test(kind) || l.has_alpha !== undefined) {
    return 'pixel';
  }
  if (l.adjustment !== undefined || /adjust|levels|curves|balance|contrast|hue|exposure/.test(kind))
    return 'adjustment';
  if (/vibrance|filter|mixer|gradientmap|posterize|threshold|invers|selective|lookup/.test(kind)) {
    return 'adjustment';
  }
  return 'other';
}

export class DocReader {
  private readonly kept = new Map<string, Promise<Args | undefined>>();

  constructor(
    private readonly run: Run,
    /** Whether the editor can run a call here, so a correction never leads to one it can't. */
    readonly can: (verb: string, op: string) => boolean
  ) {}

  private get(verb: string, op: string, args: Args = {}): Promise<Args | undefined> {
    const key = `${verb} ${op} ${JSON.stringify(args)}`;
    let r = this.kept.get(key);
    if (!r) this.kept.set(key, (r = this.run(verb, op, args)));
    return r;
  }

  async size(): Promise<{ width: number; height: number } | undefined> {
    const r = await this.get('inspect', 'document');
    const d = r && (num(r.width) !== undefined ? r : obj(obj(r.context).document));
    const width = num(d?.width);
    const height = num(d?.height);
    return width && height ? { width, height } : undefined;
  }

  /** Where a layer is, in document pixels. */
  async placeOf(layer: string): Promise<Box | undefined> {
    return boxIn((await this.get('inspect', 'layer', { layer }))?.bounds);
  }

  /**
   * The text layers that show, with what they say and where they are. The layer list tells some of
   * it; a layer is read on its own for the rest while `more` allows it, and only when its name is
   * its own.
   */
  async texts(more: () => boolean): Promise<TextRead[]> {
    const r = await this.get('inspect', 'layers');
    const found: { l: Args; name: string }[] = [];
    const walk = (ls: Args[]) => {
      for (const l of ls) {
        if (l.visible === false) continue;
        const inner = list(l.children);
        if (!inner.length && kindOf(l) === 'text') found.push({ l, name: String(l.name) });
        walk(inner);
      }
    };
    walk(list(Array.isArray(r?.tree) ? r.tree : r?.layers));
    const out: TextRead[] = [];
    for (const { l, name } of found) {
      let words = typeof l.text === 'string' ? l.text : undefined;
      let cut = l.text_truncated === true || l.has_markup === true;
      let at = boxIn(l.bounds) ?? boxIn({ ...obj(l.offsets), width: l.width, height: l.height });
      if (words === undefined || !at) {
        const alone = found.filter((f) => f.name === name).length === 1;
        const one =
          alone && more() ? await this.get('inspect', 'layer', { layer: name }) : undefined;
        const said = obj(one?.text);
        words ??= typeof said.text === 'string' ? said.text : undefined;
        cut ||= said.text_truncated === true || said.has_markup === true;
        at ??= boxIn(one?.bounds);
      }
      out.push({
        name,
        ...(words !== undefined ? { words } : {}),
        ...(cut || words === undefined ? { cut: true } : {}),
        ...(at ? { at } : {}),
      });
    }
    return out;
  }

  /** Whether something is selected, and its box where the editor tells it. */
  async selection(): Promise<{ has: boolean; box?: Box } | undefined> {
    const r = await this.get('inspect', 'selection');
    if (!r) return undefined;
    const info = r.selection_info ? obj(r.selection_info) : r;
    if (typeof info.has_selection !== 'boolean') return undefined;
    const b = obj(info.bounds);
    const told = info.selection_bounds;
    const named = obj(told);
    const [x, y, width, height] = (
      Array.isArray(told) ? told : [named.x, named.y, named.width, named.height]
    ).map(num);
    const box =
      x !== undefined && y !== undefined && width !== undefined && height !== undefined
        ? { x, y, width, height }
        : num(b.left) !== undefined
          ? {
              x: Number(b.left),
              y: Number(b.top),
              width: Number(b.right) - Number(b.left),
              height: Number(b.bottom) - Number(b.top),
            }
          : undefined;
    return { has: info.has_selection, ...(box ? { box } : {}) };
  }

  /** Every layer and group, top to bottom. */
  async layers(): Promise<LayerRead[] | undefined> {
    const r = await this.get('inspect', 'layers');
    const top = r && (Array.isArray(r.tree) ? r.tree : r.layers);
    if (!Array.isArray(top)) return undefined;
    const out: LayerRead[] = [];
    const walk = (ls: Args[], shown: boolean) => {
      for (const l of ls) {
        const visible = shown && l.visible !== false;
        const inner = list(l.children);
        const kind = inner.length ? 'group' : kindOf(l);
        out.push({ name: String(l.name), kind, visible });
        walk(inner, visible);
      }
    };
    walk(top as Args[], true);
    return out;
  }

  /** The layer an editor would act on when a call names none, where the editor tells it. */
  async active(): Promise<string | undefined> {
    const r = await this.get('inspect', 'layers');
    return typeof r?.activeLayer === 'string' ? r.activeLayer : undefined;
  }

  async savedSelections(): Promise<string[] | undefined> {
    const r = await this.get('saved_selection', 'list');
    return r && list(r.saved_selections).map((s) => String(s.name));
  }

  /** Checkpoint ids, oldest first. */
  async checkpoints(): Promise<string[] | undefined> {
    const r = await this.get('inspect', 'history');
    if (!r) return undefined;
    if (Array.isArray(r.checkpoints)) {
      return list(r.checkpoints)
        .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
        .map((c) => String(c.checkpoint_id));
    }
    const kept = list(r.states).filter(
      (s) => s.snapshot === true && /^editmamei-/.test(String(s.name))
    );
    return kept.length ? kept.map((s) => String(s.name)) : undefined;
  }

  async filters(layer: unknown): Promise<number[] | undefined> {
    const r = await this.get('manage_filters', 'list', layer === undefined ? {} : { layer });
    return r && list(r.filters).map((f) => Number(f.filter_id));
  }

  async styles(layer: unknown): Promise<string[] | undefined> {
    const r = await this.get('layer_style', 'list', layer === undefined ? {} : { layer });
    return r && list(r.styles).map((s) => String(s.style));
  }

  async paths(): Promise<string[] | undefined> {
    const r = await this.get('path', 'list');
    return r && list(r.paths).map((p) => (typeof p === 'string' ? p : String(p.name)));
  }

  /** The middle brightness of the photo, 0-255. */
  async median(): Promise<number | undefined> {
    const r = await this.get('get_histogram', 'default', { channels: ['luminance'] });
    return num(obj(obj(r?.channels).luminance).median);
  }

  /** The color around a point, as "#rrggbb". */
  async colorAt([x, y]: readonly [number, number]): Promise<string | undefined> {
    const size = await this.size();
    if (!size || x < 0 || y < 0 || x >= size.width || y >= size.height) return undefined;
    const at = (v: number, max: number) => Math.min(Math.max(Math.round(v) - 1, 0), max - 3);
    if (size.width < 3 || size.height < 3) return undefined;
    const r = await this.get('get_histogram', 'default', {
      channels: ['red', 'green', 'blue'],
      region: { x: at(x, size.width), y: at(y, size.height), width: 3, height: 3 },
    });
    const c = obj(r?.channels);
    const rgb = ['red', 'green', 'blue'].map((k) => num(obj(c[k]).mean));
    if (rgb.includes(undefined)) return undefined;
    return `#${rgb.map((v) => Math.round(v!).toString(16).padStart(2, '0')).join('')}`;
  }
}

/** The picture an adjustment changes: the nearest layer under it with pixels of its own. */
export function pictureUnder(name: unknown, layers: readonly LayerRead[]): string | undefined {
  const at = layers.findIndex((l) => l.name === name);
  if (layers[at]?.kind !== 'adjustment') return undefined;
  return layers.slice(at + 1).find((l) => l.kind === 'pixel' && l.visible)?.name;
}

/** `name`, or the first of "name 2", "name 3" that nothing in `taken` has. */
export function freeName(name: string, taken: readonly string[]): string {
  if (!taken.includes(name)) return name;
  let n = 2;
  while (taken.includes(`${name} ${n}`)) n += 1;
  return `${name} ${n}`;
}
