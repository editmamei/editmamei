/**
 * What a verb's call needs, as data: the fields an op can't run without, the fields that exclude,
 * complete or depend on each other, what must be true of the photo, and what an editor can't do.
 * Each rule also says what happens when a call breaks it (`fix`): the engine fills the field in,
 * drops it, sorts it, leaves it out and says so, or asks.
 *
 * The tables are in needs/, one file per family. `unmet` reads them for one call. A leaf module
 * with type-only imports, so the tables and define.ts can both use it.
 *
 * tests/verbs/needs.test.ts holds the tables to the editors: a call an editor refuses for its form
 * must break a rule here, and every field either has a rule or is listed as standing `alone`.
 */
import type { BuiltinEditorId, EditorId } from './types.js';

/** How the engine finds a value a call left out. */
export type Filler =
  /** A usual amount, scaled to the photo's size in pixels. */
  | 'photo_size'
  /** A usual amount, scaled to the selection's size. */
  | 'selection_size'
  /** The only one there is (the only group, effect, style or path). */
  | 'only_one'
  /** The layer the action would act on anyway, read from the document. */
  | 'current'
  /** A name nothing in the document has. */
  | 'free_name'
  /** The file's own name. */
  | 'file_name'
  /** The newest checkpoint. */
  | 'newest'
  /** Worked out from other fields of the same call. */
  | 'other_fields'
  /** Measured from the photo. */
  | 'measured'
  /** The opposite edge, the middle, or half the short side: what completes a placement. */
  | 'completes'
  /** The side left out stays as it is. */
  | 'unchanged';

/** What happens to a call that breaks the rule. */
export type Fix =
  /** Only the person or the AI can know it. The text says what to ask for. */
  | { do: 'ask'; what: string }
  /** The engine supplies it; when it can't, it asks (`or`). */
  | { do: 'fill'; from: Filler; or?: string }
  /** A usual value. */
  | { do: 'use'; value: unknown }
  /** Set another field, which is what the given one implies. */
  | { do: 'set'; field: string; value: unknown }
  /** The rule's losing fields mean nothing here: drop them. */
  | { do: 'drop' }
  /** Put the values in rising order. */
  | { do: 'sort' }
  /** Limit the value to the range. */
  | { do: 'limit' }
  /** Run another op, or a second one, that does what was meant. */
  | { do: 'step'; how: string }
  /** The editor can't: do the rest, and report this part as not done. */
  | { do: 'leave_out' };

/** The ops and editors a rule is for. Absent: all of them. */
interface Scope {
  ops?: readonly string[];
  editors?: readonly BuiltinEditorId[];
  /**
   * The editors run a call that breaks this rule, ignoring the field or changing nothing. Such a
   * call is never put right, only reported, so work that runs today keeps running the same.
   */
  accepted?: true;
}

/** A field with one of the values: any value when `is` is absent. `undefined` in it: left out. */
export interface FieldIs {
  field: string;
  is?: readonly unknown[];
}

/** What must be true of the document, which a call's own fields can't show. */
export type PhotoState =
  | 'selection'
  | 'no_selection'
  | 'layer_exists'
  | 'group_exists'
  | 'pixel_layer'
  | 'no_mask'
  | 'has_mask'
  | 'has_effect'
  | 'has_style'
  | 'has_path'
  | 'own_adjustment'
  | 'text_layer'
  | 'unscaled_text'
  | 'area_in_photo'
  | 'fits_photo'
  | 'closed_outline'
  | 'free_name'
  | 'installed_font'
  | 'known_thing'
  | 'earlier_call'
  | 'checkpoint_exists'
  | 'saved_selection_exists'
  | 'readable_file'
  | 'raw_developer'
  | 'known_look'
  /** Every part of a settings group is one this target (a layer, a raw file) has. */
  | 'whole_setting'
  /** The fade runs along one row or one column. */
  | 'one_axis';

export type Need = Scope &
  (
    | { kind: 'needs'; field: string; fix: Fix }
    /** At least one of the fields. */
    | { kind: 'some_of'; fields: readonly string[]; fix: Fix }
    /** Ways to say the same thing, the most exact first: the first one given wins. */
    | { kind: 'one_way'; ways: readonly (readonly string[])[]; fix: Fix }
    /** Given together or not at all. */
    | { kind: 'together'; fields: readonly string[]; fix: Fix }
    /** The fields mean something only beside `beside`. */
    | { kind: 'only_with'; fields: readonly string[]; beside: FieldIs; fix: Fix }
    /** `field` can't be given beside `beside`. */
    | { kind: 'not_with'; field: FieldIs; beside: FieldIs; fix: Fix }
    /** Two fields, or one list (by position `at` in each entry, or by that key), that must rise. */
    | {
        kind: 'rises';
        fields: readonly [string, string];
        /** What the editor uses for the one left out. */
        defaults?: readonly [number, number];
        strict?: boolean;
        fix: Fix;
      }
    | { kind: 'rises'; list: string; by: number | string; strict?: boolean; fix: Fix }
    /** The most entries the editor takes in a list of points along a line. */
    | { kind: 'at_most'; list: string; most: number; fix: Fix }
    /** One entry in `field` for each in `of`. */
    | { kind: 'same_count'; field: string; of: string; fix: Fix }
    /** The values this op takes, where the field's own list is wider; `when` narrows it further. */
    | {
        kind: 'takes';
        field: string;
        values?: readonly unknown[];
        range?: readonly [number, number];
        when?: FieldIs;
        fix: Fix;
      }
    /** The value has a form its schema can't state; `form` names the check in FORMS. */
    | { kind: 'form'; field: string; form: keyof typeof FORMS; when?: FieldIs; fix: Fix }
    /** True of the photo, not of the call: never found by `unmet`. */
    | { kind: 'photo'; state: PhotoState; field?: string; fix: Fix }
    /** What the editor has no control for: whole fields, or single values of one. */
    | {
        kind: 'lacks';
        editors: readonly BuiltinEditorId[];
        fields?: readonly string[];
        values?: Readonly<Record<string, readonly unknown[]>>;
        when?: FieldIs;
        fix: Fix;
      }
  );

export interface VerbNeeds {
  rules: readonly Need[];
  /** Fields no rule is about: each works beside any other, and its absence means the default. */
  alone?: readonly string[];
}

const RAISED = /\.(\w+)$/;

/** Checks of a value that a schema can't state. */
export const FORMS = {
  /** width:height, or a number. */
  aspect: (v: unknown): boolean =>
    typeof v === 'number' ? v > 0 : /^\d+(\.\d+)?(\s*[:/x]\s*\d+(\.\d+)?)?$/.test(String(v).trim()),
  /** A box with both sides. */
  whole_box: (v: unknown): boolean => {
    const b = v as { width?: unknown; height?: unknown } | null;
    return typeof b === 'object' && b !== null && b.width !== undefined && b.height !== undefined;
  },
  /** An absolute path to a table file, or one of the editor's own names. */
  look: (v: unknown): boolean => /\.(cube|3dl)$/i.test(String(v)),
  /** A list that names each thing once. */
  each_once: (v: unknown): boolean => !Array.isArray(v) || new Set(v).size === v.length,
  /** Gray weights that add up to something, counting the usual ones for those left out. */
  some_weight: (v: unknown): boolean => {
    const w = (v ?? {}) as { red?: number; green?: number; blue?: number };
    return Math.abs((w.red ?? 40) + (w.green ?? 40) + (w.blue ?? 20)) >= 1e-6;
  },
  /** Gray weights alone, without a constant. */
  no_constant: (v: unknown): boolean => !(v as { constant?: number } | null)?.constant,
  /** A move that goes somewhere. */
  moves: (v: unknown): boolean => Array.isArray(v) && v.some((n) => n !== 0),
} as const;

/** The lower-case extension of a call's file_path, which picks the settings an export takes. */
export function extensionOf(args: Readonly<Record<string, unknown>>): string {
  return RAISED.exec(String(args.file_path ?? ''))?.[1]?.toLowerCase() ?? '';
}

/** A field's value; `.ext` reads as the file name's extension. */
function valueOf(args: Readonly<Record<string, unknown>>, f: string): unknown {
  if (f === '.ext') return extensionOf(args) || undefined;
  return args[f] ?? undefined;
}

const given = (args: Readonly<Record<string, unknown>>, f: string): boolean =>
  valueOf(args, f) !== undefined;

function holds(args: Readonly<Record<string, unknown>>, c: FieldIs): boolean {
  const v = valueOf(args, c.field);
  return c.is === undefined ? v !== undefined : c.is.includes(v);
}

/** Whether a rule is about this op, in this editor (or the one it is derived from). */
export function applies(need: Need, op: string, editor?: EditorId): boolean {
  if (need.ops && !need.ops.includes(op)) return false;
  return !need.editors || (editor !== undefined && need.editors.includes(editor as never));
}

export interface Unmet {
  need: Need;
  /** The fields to supply, drop or change. */
  fields: readonly string[];
}

/**
 * The rules a call breaks, as far as the call itself shows it. `editing` is true for a call that
 * re-tunes something made earlier: what it leaves out keeps its value, so nothing is missing.
 */
export function unmet(
  needs: VerbNeeds | undefined,
  op: string,
  args: Readonly<Record<string, unknown>>,
  { editor, editing = false }: { editor?: EditorId; editing?: boolean } = {}
): Unmet[] {
  const out: Unmet[] = [];
  for (const need of needs?.rules ?? []) {
    if (!applies(need, op, editor)) continue;
    const fields = broken(need, args, editing);
    if (fields.length) out.push({ need, fields });
  }
  return out;
}

function broken(
  need: Need,
  args: Readonly<Record<string, unknown>>,
  editing: boolean
): readonly string[] {
  switch (need.kind) {
    case 'needs':
      return !editing && !given(args, need.field) ? [need.field] : [];
    case 'some_of':
      return !editing && !need.fields.some((f) => given(args, f)) ? need.fields : [];
    case 'one_way': {
      // A way that is all there wins over half of a pair.
      const half = (w: readonly string[]) => w.length === 2 && !w.every((f) => given(args, f));
      const used = need.ways
        .filter((w) => w.some((f) => given(args, f)))
        .sort((a, b) => Number(half(a)) - Number(half(b)));
      return used.slice(1).flatMap((w) => w.filter((f) => given(args, f)));
    }
    case 'together': {
      const missing = need.fields.filter((f) => !given(args, f));
      return missing.length === need.fields.length ? [] : missing;
    }
    case 'only_with':
      return holds(args, need.beside) ? [] : need.fields.filter((f) => given(args, f));
    case 'not_with':
      return holds(args, need.field) && holds(args, need.beside) ? [need.field.field] : [];
    case 'rises': {
      if ('fields' in need) {
        if (!need.fields.some((f) => given(args, f))) return [];
        const [a, b] = need.fields.map((f, i) => args[f] ?? need.defaults?.[i]);
        const wrong =
          typeof a === 'number' && typeof b === 'number' && (need.strict ? a >= b : a > b);
        return wrong ? need.fields : [];
      }
      const list = args[need.list];
      if (!Array.isArray(list)) return [];
      const at = list.map((e) => Number((e as Record<string | number, unknown>)?.[need.by]));
      return at.some((v, i) => i > 0 && (need.strict ? v <= at[i - 1]! : v < at[i - 1]!))
        ? [need.list]
        : [];
    }
    case 'at_most': {
      const list = args[need.list];
      return Array.isArray(list) && list.length > need.most ? [need.list] : [];
    }
    case 'same_count': {
      const [a, b] = [args[need.field], args[need.of]];
      return Array.isArray(a) && Array.isArray(b) && a.length !== b.length ? [need.field] : [];
    }
    case 'takes': {
      if (!given(args, need.field) || (need.when && !holds(args, need.when))) return [];
      const v = valueOf(args, need.field);
      const wrong =
        (need.values && !need.values.includes(v)) ||
        (need.range && typeof v === 'number' && (v < need.range[0] || v > need.range[1]));
      return wrong ? [need.field] : [];
    }
    case 'form':
      if (need.when && !holds(args, need.when)) return [];
      return given(args, need.field) && !FORMS[need.form](args[need.field]) ? [need.field] : [];
    case 'photo':
      return [];
    case 'lacks': {
      if (need.when && !holds(args, need.when)) return [];
      return [
        ...(need.fields ?? []).filter((f) => given(args, f)),
        ...Object.entries(need.values ?? {})
          .filter(([f, vs]) => vs.includes(valueOf(args, f)))
          .map(([f]) => f),
      ];
    }
  }
}

/** Every field a rule names. */
export function fieldsNamed(need: Need): string[] {
  const out = new Set<string>();
  const add = (...fs: (string | undefined)[]) => {
    for (const f of fs) if (f !== undefined) out.add(f === '.ext' ? 'file_path' : f);
  };
  switch (need.kind) {
    case 'needs':
    case 'photo':
      add(need.field);
      break;
    case 'form':
    case 'takes':
      add(need.field, need.when?.field);
      break;
    case 'some_of':
    case 'together':
      add(...need.fields);
      break;
    case 'one_way':
      add(...need.ways.flat());
      break;
    case 'only_with':
      add(...need.fields, need.beside.field);
      break;
    case 'not_with':
      add(need.field.field, need.beside.field);
      break;
    case 'rises':
      if ('fields' in need) add(...need.fields);
      else add(need.list);
      break;
    case 'at_most':
      add(need.list);
      break;
    case 'same_count':
      add(need.field, need.of);
      break;
    case 'lacks':
      add(...(need.fields ?? []), ...Object.keys(need.values ?? {}), need.when?.field);
      break;
  }
  if (need.fix.do === 'set') add(need.fix.field);
  return [...out];
}
