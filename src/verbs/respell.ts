/**
 * Names spelled the way the document spells them. An accented letter is stored as one character
 * (NFC) or as a letter and its mark (NFD, as in many macOS file names); the two look the same, and
 * every editor finds a layer by the exact characters. A model writes NFC, so without this it can't
 * name a layer stored the other way, even by copying the name from a result.
 */

/** Fields that name something already in the document. */
const NAMES_EXISTING = new Set([
  'edit',
  'group',
  'layer',
  'layers',
  'path',
  'relative_to',
  'selection_name',
  'selection_name2',
  'source',
  'source2',
  'source_layer',
]);

/** Ops whose `name` is an existing saved selection, not a new name. */
const NAME_IS_EXISTING = new Set([
  'saved_selection load',
  'saved_selection duplicate',
  'saved_selection delete',
  'selection_preview default',
]);

/** Whether `field` of a verb's op names something already in the document. */
export function namesExisting(verb: string, op: string, field: string): boolean {
  return NAMES_EXISTING.has(field) || (field === 'name' && NAME_IS_EXISTING.has(`${verb} ${op}`));
}

const hasTwoSpellings = (s: string): boolean => s.normalize('NFC') !== s.normalize('NFD');

/** Every name in these arguments that Unicode can store in two ways. */
function doubtful(verb: string, op: string, args: Record<string, unknown>): string[] {
  const found: string[] = [];
  mapNames(verb, op, args, (name) => {
    if (hasTwoSpellings(name)) found.push(name);
    return name;
  });
  return found;
}

/** A copy of `args` with `change` applied to each existing name, annotations' layers included. */
function mapNames(
  verb: string,
  op: string,
  args: Record<string, unknown>,
  change: (name: string) => string
): Record<string, unknown> {
  const one = (v: unknown): unknown => (typeof v === 'string' ? change(v) : v);
  return Object.fromEntries(
    Object.entries(args).map(([k, v]) => {
      if (namesExisting(verb, op, k)) return [k, Array.isArray(v) ? v.map(one) : one(v)];
      if (k !== 'annotations' || !Array.isArray(v)) return [k, v];
      const marks = v as ({ layer?: unknown } | null)[];
      return [k, marks.map((m) => (m?.layer === undefined ? m : { ...m, layer: one(m.layer) }))];
    })
  );
}

/**
 * `args` with each name the document spells the other way respelled to match. `documentNames` is
 * read only when a name could be spelled two ways, so other calls cost nothing. A name the
 * document has as given is kept, and so is one that matches several spellings.
 */
export async function respell(
  verb: string,
  op: string,
  args: Record<string, unknown>,
  documentNames: () => Promise<string[]>
): Promise<Record<string, unknown>> {
  if (!doubtful(verb, op, args).length) return args;
  const names = new Set(await documentNames());
  return mapNames(verb, op, args, (name) => {
    if (names.has(name)) return name;
    const same = [...names].filter((n) => n.normalize('NFC') === name.normalize('NFC'));
    return same.length === 1 ? same[0] : name;
  });
}
