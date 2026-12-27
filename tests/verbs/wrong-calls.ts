/**
 * Wrong calls, made from the rules (src/verbs/needs): for each rule and each op it is about, the
 * smallest call that breaks it, built from the op's own example. Used to count how the engine
 * takes them, and to hold every rule to an editor that enforces it.
 */
import { CORE_VERBS } from '@editmamei/verbs/catalog.ts';
import { fieldsOfOp } from '@editmamei/verbs/check-args.ts';
import { listsOpFields } from '@editmamei/verbs/define.ts';
import { applies, fieldsNamed, type FieldIs, type Need } from '@editmamei/verbs/needs.ts';
import { NEEDS } from '@editmamei/verbs/needs/index.ts';
import type { Schema } from '@editmamei/verbs/schema-check.ts';
import type { EditorId, VerbSpec } from '@editmamei/verbs/types.ts';
import { isTarget } from './needs-calls.ts';
import { exampleOf, PROBED, runsIn, sampleOf, type Args } from './probe.ts';

export interface WrongCall {
  verb: string;
  op: string;
  editor: EditorId;
  need: Need;
  args: Args;
}

/** Values of a wrong form, by the form's name in FORMS. */
const BAD_FORM: Record<string, unknown> = {
  aspect: 'tall',
  whole_box: { width: 300 },
  moves: [0, 0],
  each_once: ['Photo', 'Photo'],
  some_weight: { red: 0, green: 0, blue: 0 },
  no_constant: { red: 40, constant: 10 },
};

/** The call for one rule, or undefined when only the photo can break it. */
export function breaking(verb: VerbSpec, op: string, need: Need): Args[] {
  const base = exampleOf(verb, op);
  if (verb.opField) delete base[verb.opField];
  const taken = new Set([...fieldsOfOp(verb, op), '.ext']);
  const props = verb.input.properties as Record<string, Schema>;
  const without = (...fs: string[]): Args =>
    Object.fromEntries(Object.entries(base).filter(([k]) => !fs.includes(k)));
  const sample = (f: string): unknown => sampleOf(verb, op, f);

  /** `args` with `field` holding one of `is` (or, with `not`, none of them). */
  const having = (args: Args, c: FieldIs, not = false): Args | undefined => {
    if (c.field === '.ext') {
      const ext = not ? ['jpg', 'png'].find((x) => !c.is?.includes(x)) : String(c.is?.[0] ?? 'jpg');
      return { ...args, file_path: `C:/Photos/out.${ext}` };
    }
    const required = verb.ops.find((o) => o.name === op)?.requires?.includes(c.field);
    if (not || c.is?.includes(undefined)) {
      if (!required) {
        const { [c.field]: _gone, ...rest } = args;
        return rest;
      }
      const values = valuesOf(verb, op, c.field, props).filter((v) => !c.is?.includes(v));
      return values.length ? { ...args, [c.field]: values[0] } : undefined;
    }
    return { ...args, [c.field]: c.is ? c.is[0] : sample(c.field) };
  };

  switch (need.kind) {
    case 'photo':
      return [];
    case 'needs':
      return [without(need.field)];
    case 'some_of':
      return [without(...need.fields)];
    case 'one_way':
      return need.ways.slice(1).map((way) => {
        const mine = way.find((f) => taken.has(f))!;
        const first = need.ways[0]!.find((f) => taken.has(f))!;
        return { ...without(...need.ways.flat()), [first]: sample(first), [mine]: sample(mine) };
      });
    case 'together':
      return need.fields.map((f) => ({ ...without(...need.fields), [f]: sample(f) }));
    case 'only_with':
      return need.fields
        .filter((f) => taken.has(f))
        .flatMap((f) => {
          const args = having(base, need.beside, true);
          return args ? [{ ...args, [f]: props[f]?.type === 'boolean' ? true : sample(f) }] : [];
        });
    case 'not_with': {
      const one = having(base, need.field);
      const both = one && having(one, need.beside);
      return both ? [both] : [];
    }
    case 'rises': {
      if ('fields' in need) {
        return [{ ...base, [need.fields[0]]: 200, [need.fields[1]]: 20 }];
      }
      const list = sample(need.list) as Record<string, unknown>[];
      const falling = [100, 0].map((at) =>
        Array.isArray(list[0]) ? [at, at] : { ...list[0], [need.by]: at }
      );
      return [{ ...base, [need.list]: falling }];
    }
    case 'at_most': {
      const points = Array.from({ length: need.most + 1 }, (_, i) => [i * 10, i * 9]);
      return [{ ...base, [need.list]: points }];
    }
    case 'same_count': {
      const of = sample(need.of) as unknown[];
      return [
        {
          ...base,
          [need.of]: of,
          [need.field]: Array.from({ length: Math.max(of.length - 1, 1) }, () => ({})),
        },
      ];
    }
    case 'takes': {
      const args = need.when ? having(base, need.when) : base;
      if (!args) return [];
      if (need.field === '.ext') return [{ ...args, file_path: 'C:/Photos/out.webp' }];
      if (need.range) {
        const [lo, hi] = need.range;
        const s = props[need.field]!;
        const over = Number.isFinite(hi) ? hi + 1 : Infinity;
        const under = lo - 1;
        const v =
          Number.isFinite(over) && (s.maximum ?? Infinity) >= over
            ? over
            : (s.minimum ?? -Infinity) <= under
              ? under
              : undefined;
        return v === undefined ? [] : [{ ...args, [need.field]: v }];
      }
      const other = (props[need.field]?.enum ?? []).find((v) => !need.values?.includes(v));
      return other === undefined ? [] : [{ ...args, [need.field]: other }];
    }
    case 'form': {
      const args = need.when ? having(base, need.when) : base;
      return args ? [{ ...args, [need.field]: BAD_FORM[need.form] }] : [];
    }
    case 'lacks': {
      const args = need.when ? having(base, need.when) : base;
      if (!args) return [];
      return [
        ...(need.fields ?? [])
          .filter((f) => taken.has(f))
          .map((f) => ({ ...args, [f]: sample(f) })),
        ...Object.entries(need.values ?? {})
          .filter(([f]) => taken.has(f))
          .flatMap(([f, vs]) => vs.map((v) => having(args, { field: f, is: [v] })!)),
      ];
    }
  }
}

function valuesOf(
  verb: VerbSpec,
  op: string,
  field: string,
  props: Record<string, Schema>
): readonly unknown[] {
  const narrowed = NEEDS[verb.name]?.rules.find(
    (r) => r.kind === 'takes' && r.field === field && r.values && applies(r, op)
  );
  return (
    (narrowed as { values?: readonly unknown[] } | undefined)?.values ?? props[field]?.enum ?? []
  );
}

/** Every wrong call the rules give, in each editor that runs the op. */
export function wrongCalls(): WrongCall[] {
  const out: WrongCall[] = [];
  for (const verb of CORE_VERBS) {
    if (!listsOpFields(verb)) continue;
    for (const { name: op } of verb.ops) {
      for (const editor of PROBED) {
        if (!runsIn(editor, verb.name, op)) continue;
        for (const need of NEEDS[verb.name]?.rules ?? []) {
          if (!applies(need, op, editor.editor)) continue;
          if (fieldsNamed(need).some(isTarget)) continue;
          for (const args of breaking(verb, op, need)) {
            out.push({ verb: verb.name, op, editor: editor.editor, need, args });
          }
        }
      }
    }
  }
  return out;
}
