/**
 * `select mode=named_object`: one thing by label. The object finder (ps_detect) locates it, and
 * Photoshop's Object Selection cuts it inside a slightly padded box. The finder never makes the
 * mask (v2 design, rule 9: the AI looks, Photoshop cuts).
 *
 * Community: everything it uses is (the object finder, Photoshop's Object Selection, feather).
 */
import type { ToolResult } from '../../../core/tool-registry.js';
import { knownObject, labelKey, unknownObject } from '../../../detection/object-labels.js';
import { script } from '../../adapters/photoshop-lib.js';
import { must, ok, sc } from '../../adapters/util.js';
import { VerbError, type BindContext } from '../../types.js';
import { objectSelectionScript } from './photoshop.js';

export type Box = [number, number, number, number];
export interface Found {
  label: string;
  bbox: Box;
  confidence: number;
}
export type Region = { x: number; y: number; width: number; height: number };

export const NAMED_OBJECT_PICKS = [
  'best',
  'leftmost',
  'rightmost',
  'topmost',
  'bottommost',
  'largest',
  'smallest',
] as const;

const area = (b: Box) => (b[2] - b[0]) * (b[3] - b[1]);

/** The one `which` names among the objects found, or undefined when an index is out of range. */
export function pickObject(found: Found[], which: string): Found | undefined {
  if (/^\d+$/.test(which)) {
    return [...found].sort((p, q) => p.bbox[0] - q.bbox[0])[Number(which)];
  }
  const by = (key: (f: Found) => number) => [...found].sort((p, q) => key(p) - key(q))[0];
  switch (which) {
    case 'leftmost':
      return by((f) => f.bbox[0]);
    case 'rightmost':
      return by((f) => -f.bbox[2]);
    case 'topmost':
      return by((f) => f.bbox[1]);
    case 'bottommost':
      return by((f) => -f.bbox[3]);
    case 'largest':
      return by((f) => -area(f.bbox));
    case 'smallest':
      return by((f) => area(f.bbox));
    default:
      return by((f) => -f.confidence);
  }
}

/**
 * The finder's tight box, padded on each side by 4% of its size (at least 8 px), so Object
 * Selection sees the whole edge. Kept inside the image when its size is known.
 */
export function paddedRegion(b: Box, image?: { width?: number; height?: number }): Region {
  const padX = Math.max(8, (b[2] - b[0]) * 0.04);
  const padY = Math.max(8, (b[3] - b[1]) * 0.04);
  const w = image?.width && image.width > 0 ? image.width : Infinity;
  const h = image?.height && image.height > 0 ? image.height : Infinity;
  const left = Math.max(0, Math.round(b[0] - padX));
  const top = Math.max(0, Math.round(b[1] - padY));
  const right = Math.min(w, Math.round(b[2] + padX));
  const bottom = Math.min(h, Math.round(b[3] + padY));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** The object a call names, as the finder saw it, and the padded box Object Selection gets. */
export interface NamedObject {
  label: string;
  which: string;
  chosen: Found;
  /** The objects the call is about: the chosen one, or with which=all every one of that label. */
  picked: Found[];
  /** Every object of that label. */
  found: Found[];
  /** Every object the finder saw, of any label. */
  all: Found[];
  /** The chosen object's box, padded for Object Selection. */
  region: Region;
  /** Each picked object's padded box. */
  regions: Region[];
  image?: { width?: number; height?: number };
}

/** How the finder looks: its confidence floor and the size of the image it looks at. */
export interface FinderOptions {
  min_confidence?: unknown;
  max_px?: unknown;
}

/**
 * Find the object `label` names (and `which` picks), with the finder. `field` names the argument
 * in messages (label for select, object.label where it sits inside an object), and `elsewise`
 * says what to do for a thing the finder doesn't know.
 */
export async function findNamedObject(
  a: { label?: unknown; which?: unknown } & FinderOptions,
  ctx: BindContext,
  field = 'label',
  elsewise = 'look at a preview and give a region around it instead',
  allowAll = false
): Promise<NamedObject> {
  const words = typeof a.label === 'string' ? a.label.trim() : '';
  if (!words) throw new VerbError(`${field} names the object, like "dog".`, 'bad_input');
  const label = knownObject(words);
  if (!label) {
    throw new VerbError(`${unknownObject(words)} Or ${elsewise}.`, 'bad_input', {
      fields: [field],
    });
  }
  const which = a.which === undefined ? 'best' : String(a.which);
  const all_ = allowAll && which === 'all';
  if (!all_ && !(NAMED_OBJECT_PICKS as readonly string[]).includes(which) && !/^\d+$/.test(which)) {
    throw new VerbError(
      `which is ${NAMED_OBJECT_PICKS.join(', ')}${allowAll ? ', all' : ''}, or a left-to-right index like "0"; got "${which}".`,
      'bad_input'
    );
  }
  const r = await must(ctx, 'ps_detect', {
    target: 'objects',
    ...(a.min_confidence !== undefined ? { object_threshold: a.min_confidence } : {}),
    ...(a.max_px !== undefined ? { max_dimension: a.max_px } : {}),
  });
  const all = ((sc(r).objects as Found[] | undefined) ?? []).filter(
    (o) => Array.isArray(o.bbox) && o.bbox.length === 4
  );
  const found = all.filter((o) => labelKey(o.label) === labelKey(label));
  if (!found.length) {
    const seen = [...new Set(all.map((o) => o.label))];
    throw new VerbError(
      `No ${label} found.` +
        (seen.length
          ? ` The finder saw: ${seen.join(', ')}.`
          : ' The finder saw nothing it knows.') +
        ` For something it doesn’t know, ${elsewise}.`,
      'edit_failed'
    );
  }
  const chosen = pickObject(found, all_ ? 'best' : which);
  if (!chosen) {
    throw new VerbError(
      `which="${which}" is past the last ${label}: ${found.length} found, numbered from 0.`,
      'bad_input'
    );
  }
  const image = sc(r).image as { width?: number; height?: number } | undefined;
  const picked = all_ ? found : [chosen];
  return {
    label,
    which,
    chosen,
    picked,
    found,
    all,
    region: paddedRegion(chosen.bbox, image),
    regions: picked.map((f) => paddedRegion(f.bbox, image)),
    image,
  };
}

export async function selectNamedObject(
  a: Record<string, unknown>,
  ctx: BindContext
): Promise<ToolResult> {
  if (typeof a.label !== 'string' || !a.label.trim()) {
    throw new VerbError('mode=named_object needs label, like "dog".', 'bad_input');
  }
  const { label, which, found, region } = await findNamedObject(
    a,
    ctx,
    'label',
    'look at a preview and use mode=object with a region around it'
  );
  const cut = (await script(ctx, objectSelectionScript(region, String(a.combine ?? 'replace')))) as
    { selected?: boolean; bounds?: Region } | undefined;
  if (!cut?.selected) {
    throw new VerbError(
      `Object Selection found no edge in the ${label}’s box. Look at a preview and try mode=object with a region drawn around it.`,
      'edit_failed'
    );
  }
  const px = Number(a.feather_px ?? 0);
  if (px > 0) await must(ctx, 'ps_modify_selection', { op: 'feather', radius_px: px });
  return ok(
    `Selected the ${which === 'best' ? '' : `${which} `}${label} (${found.length} found).`,
    { selected: true, bounds: cut.bounds, label, found: found.length, box: region }
  );
}
