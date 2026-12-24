/**
 * Which layer a call works on, read off the layer tree: the edits a layer already has, the copy a
 * retouch made of it, and the layer to use when the active one can't take the edit. Lists are in
 * walk order, top first, as `layerState` gives them.
 */
import type { FoundLayer } from './layers.js';

const siblingsOf = (all: readonly FoundLayer[], l: FoundLayer): FoundLayer[] =>
  all.filter((x) => x.parent === l.parent);

/** Whether nothing lies below the layer, so an adjustment above it changes it and nothing else. */
export function isBottom(all: readonly FoundLayer[], l: FoundLayer): boolean {
  return l.parent === null && siblingsOf(all, l).at(-1)?.id === l.id;
}

/**
 * The layer a new edit of `target` goes above: the topmost of the edits it already has, so edits
 * apply in the order they were made. Those are the layers clipped to it or, for the bottom layer,
 * the adjustments right above it. A layer that is clipped itself has only the adjustments right
 * above it: another picture there is clipped to the same base, not to it.
 */
export function editsOn(all: readonly FoundLayer[], target: FoundLayer): FoundLayer {
  const siblings = siblingsOf(all, target);
  const bottom = isBottom(all, target);
  let top = target;
  for (let i = siblings.findIndex((l) => l.id === target.id) - 1; i >= 0; i--) {
    const l = siblings[i]!;
    const own = target.clipped
      ? l.clipped && l.adjustment !== undefined
      : l.clipped || (bottom && l.adjustment !== undefined);
    if (!own) break;
    top = l;
  }
  return top;
}

/**
 * The layer an adjustment that is to change `target` alone goes above: the topmost of the
 * adjustments it has already. A picture clipped to `target` stays above it, or the adjustment
 * would change that one too. One that is itself to be clipped passes no adjustment that isn't,
 * which it would be clipped to instead.
 */
export function adjustmentsOn(
  all: readonly FoundLayer[],
  target: FoundLayer,
  clip: boolean
): FoundLayer {
  const siblings = siblingsOf(all, target);
  const free = !clip && isBottom(all, target);
  let top = target;
  for (let i = siblings.findIndex((l) => l.id === target.id) - 1; i >= 0; i--) {
    const l = siblings[i]!;
    if (l.adjustment === undefined || !(l.clipped || free)) break;
    top = l;
  }
  return top;
}

/** What an adjustment clipped right above `l`, itself a clipped layer, changes beside it. */
export function clippedWith(all: readonly FoundLayer[], l: FoundLayer): FoundLayer[] {
  if (!l.clipped) return [];
  const siblings = siblingsOf(all, l);
  const under = siblings.slice(siblings.findIndex((x) => x.id === l.id) + 1);
  const base = under.findIndex((x) => !x.clipped);
  return under
    .slice(0, base < 0 ? under.length : base + 1)
    .filter((x) => x.adjustment === undefined);
}

/**
 * The layer a new one that is not clipped goes above to sit over `l`: the top of the clipping
 * group `l` is in. Any lower, PhotoCraft would clip the new layer too.
 */
export function overClipped(all: readonly FoundLayer[], l: FoundLayer): FoundLayer {
  const siblings = siblingsOf(all, l);
  let at = siblings.findIndex((x) => x.id === l.id);
  while (at > 0 && siblings[at - 1]!.clipped) at--;
  return siblings[at]!;
}

/** The layer an adjustment is clipped to, or the only layer under it; undefined when it has several. */
export function adjustedBy(
  all: readonly FoundLayer[],
  adjustment: FoundLayer
): FoundLayer | undefined {
  const siblings = siblingsOf(all, adjustment);
  const under = siblings.slice(siblings.findIndex((l) => l.id === adjustment.id) + 1);
  if (adjustment.clipped) {
    const base = under.find((l) => !l.clipped);
    return base?.adjustment === undefined ? base : undefined;
  }
  if (adjustment.parent !== null) return undefined;
  const pictures = under.filter((l) => l.adjustment === undefined);
  return pictures.length === 1 && !pictures[0]!.group ? pictures[0] : undefined;
}

// ── retouch copies ──

/** The end of a retouch copy's name. */
export const RETOUCH_COPY = / \(retouch(?: \d+)?\)$/;

/** Whether a retouch made this layer: a whole copy of a layer, to paint on. */
export const isRetouchCopy = (l: FoundLayer): boolean => RETOUCH_COPY.test(l.name);

/** A name for a new retouch copy of `l` that no layer has. */
export function retouchCopyName(all: readonly FoundLayer[], l: FoundLayer): string {
  const base = l.name.replace(RETOUCH_COPY, '');
  const taken = new Set(all.map((x) => x.name));
  let name = `${base} (retouch)`;
  for (let n = 2; taken.has(name); n++) name = `${base} (retouch ${n})`;
  return name;
}

/** The nearest retouch copy of a layer: right above it and its edits, or among those when clipped. */
function copyAbove(all: readonly FoundLayer[], l: FoundLayer): FoundLayer | undefined {
  const siblings = siblingsOf(all, l);
  const at = siblings.findIndex((x) => x.id === l.id);
  const top = siblings.findIndex((x) => x.id === editsOn(all, l).id);
  const base = l.name.replace(RETOUCH_COPY, '');
  return siblings
    .slice(Math.max(0, top - 1), at)
    .reverse()
    .find((x) => isRetouchCopy(x) && x.name.replace(RETOUCH_COPY, '') === base);
}

/** A layer and its retouch copies, each of the one before it, hidden ones too. */
export function withCopies(all: readonly FoundLayer[], l: FoundLayer): FoundLayer[] {
  const out = [l];
  for (let next = copyAbove(all, l); next; next = copyAbove(all, next)) out.push(next);
  return out;
}

/**
 * The layer an edit of `l` shows on: its newest visible retouch copy, which covers whatever is done
 * to the layer underneath, or the layer itself.
 */
export function shownBy(all: readonly FoundLayer[], l: FoundLayer): FoundLayer {
  const [own, ...copies] = withCopies(all, l);
  return copies.reverse().find((x) => x.visible) ?? own!;
}

// ── the default layer ──

/**
 * The layer a call that needs pixels works on when it names none: the active layer, or when that is
 * an adjustment, the nearest layer below it that is not one. With `paint`, text and fill layers are
 * passed over too. Undefined when no layer will do.
 */
export function workLayer(
  all: readonly FoundLayer[],
  active: number | null,
  paint = false
): FoundLayer | undefined {
  const at = all.findIndex((l) => l.id === active);
  if (at >= 0 && all[at]!.adjustment === undefined && !(paint && !paints(all[at]!))) return all[at];
  const has = (l: FoundLayer) => !l.group && l.adjustment === undefined && (!paint || paints(l));
  return all.slice(Math.max(0, at)).find(has) ?? all.find(has);
}

const paints = (l: FoundLayer): boolean =>
  l.group || l.kind === 'Pixel' || l.kind === 'Smart Object';
