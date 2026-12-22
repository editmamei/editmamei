/**
 * Names spelled the way the document spells them. An accented letter is stored as one character
 * (NFC) or as a letter and its mark (NFD, as in many macOS file names); the two look the same, and
 * every editor finds a layer by the exact characters. A model writes NFC, so without this it can't
 * name a layer stored the other way, even by copying the name from a result.
 */
import type { DocumentNames } from './types.js';

/** What a name points at in the document. */
export type NameKind = keyof DocumentNames;

/** Fields that name something already in the document, or that replace it. */
const FIELD_KINDS: Readonly<Record<string, NameKind>> = {
  edit: 'layers',
  group: 'layers',
  layer: 'layers',
  layers: 'layers',
  relative_to: 'layers',
  source: 'layers',
  source2: 'layers',
  source_layer: 'layers',
  selection_name: 'selections',
  selection_name2: 'selections',
  save_as: 'selections',
  path: 'paths',
};

/** Ops whose `name` is a saved selection the document has, or one the op replaces if it does. */
const NAMES_A_SELECTION = new Set([
  'saved_selection save',
  'saved_selection import',
  'saved_selection load',
  'saved_selection duplicate',
  'saved_selection delete',
  'selection_preview default',
]);

/** What `field` of a verb's op names in the document, or undefined when it names nothing there. */
export function kindNamed(verb: string, op: string, field: string): NameKind | undefined {
  if (field === 'name') return NAMES_A_SELECTION.has(`${verb} ${op}`) ? 'selections' : undefined;
  return Object.hasOwn(FIELD_KINDS, field) ? FIELD_KINDS[field] : undefined;
}

const hasTwoSpellings = (s: string): boolean => s.normalize('NFC') !== s.normalize('NFD');

/** Whether any name in these arguments can be stored in two ways. */
function doubtful(verb: string, op: string, args: Record<string, unknown>): boolean {
  let found = false;
  mapNames(verb, op, args, (name) => {
    found ||= hasTwoSpellings(name);
    return name;
  });
  return found;
}

/** A copy of `args` with `change` applied to each name, annotations' layers included. */
function mapNames(
  verb: string,
  op: string,
  args: Record<string, unknown>,
  change: (name: string, kind: NameKind) => string
): Record<string, unknown> {
  const one = (v: unknown, kind: NameKind): unknown =>
    typeof v === 'string' ? change(v, kind) : v;
  return Object.fromEntries(
    Object.entries(args).map(([k, v]) => {
      const kind = kindNamed(verb, op, k);
      if (kind) return [k, Array.isArray(v) ? v.map((x) => one(x, kind)) : one(v, kind)];
      if (k !== 'annotations' || !Array.isArray(v)) return [k, v];
      const marks = v as ({ layer?: unknown } | null)[];
      return [
        k,
        marks.map((m) => (m?.layer === undefined ? m : { ...m, layer: one(m.layer, 'layers') })),
      ];
    })
  );
}

/**
 * `args` with each name the document spells the other way respelled to match. `documentNames` is
 * read only when a name could be spelled two ways, so other calls cost nothing. A name is compared
 * with names of its own kind: a layer and a saved selection can look the same and be spelled
 * differently. One the document has as given is kept, and so is one that matches several spellings.
 */
export async function respell(
  verb: string,
  op: string,
  args: Record<string, unknown>,
  documentNames: () => Promise<DocumentNames>
): Promise<Record<string, unknown>> {
  if (!doubtful(verb, op, args)) return args;
  const names = await documentNames();
  return mapNames(verb, op, args, (name, kind) => {
    const known = new Set(names[kind]);
    if (known.has(name)) return name;
    const same = [...known].filter((n) => n.normalize('NFC') === name.normalize('NFC'));
    return same.length === 1 ? same[0] : name;
  });
}
