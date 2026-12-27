/**
 * What PhotoCraft is said to lack (the rules, and src/verbs/adapters/photocraft-limits.ts)
 * against what its bindings refuse: every field and listed value of every op is tried, on its own, on top of the
 * op's example. A refusal nobody declared stays on offer and fails each time it is asked for; a
 * declared one the binding takes hides a setting that works.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { CORE_VERBS } from '@editmamei/verbs/catalog.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { CODECS } from '@editmamei/verbs/families/adjust/photocraft-effects.ts';
import { withoutUnsupported, withRuled } from '@editmamei/verbs/limits.ts';
import { resolvePlaces } from '@editmamei/verbs/places.ts';
import { setRawMachine } from '@editmamei/verbs/raw-develop.ts';
import { setPathPlatformForTests } from '@editmamei/utils/local-path.ts';
import { VerbError, type VerbSpec } from '@editmamei/verbs/types.ts';
import { fakePhotoCraft } from '../fixtures/photocraft-fake.ts';
import { BEFORE, LAYERS, SETUP } from '../fixtures/photocraft-examples.ts';
import { isTarget } from './needs-calls.ts';

setRawMachine(() => ({
  discover: { platform: 'linux', env: {}, isFile: () => false, readDir: () => [] },
  libraw: undefined,
}));
setPathPlatformForTests('win32');
afterAll(() => {
  setRawMachine(undefined);
  setPathPlatformForTests(undefined);
  setPhotoCraft(undefined);
});

type Args = Record<string, unknown>;

const CTX = {
  doc: { editor: 'photocraft' as const, id: '0' },
  invoke: async (tool: string): Promise<never> => {
    throw new Error(`a direct binding called the tool ${tool}`);
  },
  has: () => false,
};

/**
 * Ops whose fields depend on another one's value: a field counts as refused when it is refused with
 * every value of that one.
 */
const DEPENDS: Record<string, () => Args[]> = {
  'select luminance_range': () => [
    { range: 'midtones' },
    { range: 'shadows' },
    { range: 'highlights' },
  ],
  'export_photo default': () =>
    // tiff_compression is refused for any other file.
    [{ file_path: 'C:/Photos/out.tif' }],
  ...Object.fromEntries(
    ['distort', 'stylize', 'render', 'pixelate'].map((op) => [
      `add_effect ${op}`,
      () => CODECS.filter((k) => k.type === op).map((k) => ({ style: k.style })),
    ])
  ),
};

/** Refused for a reason of the machine the test pretends to be, not of PhotoCraft. */
const NOT_LIMITS = new Set(['open_raw.developer']);

/** Values that fit a field's schema: every one it lists, both of a boolean, one of the rest. */
function values(schema: Args): unknown[] {
  if (Array.isArray(schema.enum)) return schema.enum;
  switch (schema.type) {
    case 'boolean':
      return [true, false];
    case 'integer':
    case 'number': {
      const low = Number(schema.minimum ?? schema.exclusiveMinimum ?? 0);
      const high = Number(schema.maximum ?? low + 10);
      return [Math.round(Math.min(high, Math.max(low + 1, 1)))];
    }
    case 'array': {
      const n = Number(schema.minItems ?? 1);
      return [Array.from({ length: n }, () => values((schema.items ?? {}) as Args)[0])];
    }
    case 'object': {
      const props = (schema.properties ?? {}) as Record<string, Args>;
      const need = (schema.required as string[] | undefined) ?? Object.keys(props).slice(0, 1);
      return [Object.fromEntries(need.map((k) => [k, values(props[k] ?? {})[0]]))];
    }
    default:
      return ['Logo'];
  }
}

/** Whether the binding answers that PhotoCraft can't do `field`, set to `value`. */
async function refused(verb: string, op: string, args: Args, field: string): Promise<boolean> {
  const key = `${verb} ${op}`;
  const pc = fakePhotoCraft({ mode: 'headless', layers: LAYERS, ...SETUP[key] });
  setPhotoCraft(pc.backend);
  try {
    for (const [v, o, a] of BEFORE[key] ?? []) {
      await photocraftAdapter.bindings[v]![o]!.run(a, CTX);
    }
    await photocraftAdapter.bindings[verb]![op]!.run(args, CTX);
    return false;
  } catch (e) {
    if (!(e instanceof VerbError)) return false;
    if (e.code !== 'unsupported_field') {
      // A group's own mode: fill and manage_filters work on layers only, while layer takes it.
      if (verb !== 'layer' && e.message.startsWith('pass_through is for groups')) {
        return args[field] === 'pass_through';
      }
      return e.message.includes(`has no ${String(args[field])} `);
    }
    const named = (e.extra as { fields?: string[] } | undefined)?.fields;
    return named ? named.includes(field) : new RegExp(`\\b${field}\\b`).test(e.message);
  }
}

const ruled = (v: VerbSpec, op: string) => {
  const b = photocraftAdapter.bindings[v.name]?.[op];
  return b ? withRuled(b, v.name, op, 'photocraft') : undefined;
};

const served = (v: VerbSpec) =>
  resolvePlaces(
    withoutUnsupported(v, (op) => {
      const b = ruled(v, op);
      return b ? [b] : [];
    }),
    { places: new Set(['desktop'] as const) }
  );

describe('what PhotoCraft is said to lack', () => {
  const verbs = CORE_VERBS.filter((v) => photocraftAdapter.bindings[v.name]);
  it.each(verbs.map((v) => [v.name, v] as const))('%s', async (_name, verb) => {
    const own = served(verb);
    const wrong: string[] = [];
    for (const { name: op, fields } of verb.ops) {
      const b = ruled(verb, op);
      if (!b) continue;
      const example = own.ops.find((o) => o.name === op)!.example ?? {};
      const all = [...(fields ?? Object.keys(verb.input.properties ?? {})), ...(verb.common ?? [])];
      for (const field of new Set(all)) {
        if (field === verb.opField || isTarget(field)) continue;
        const schema = (verb.input.properties as Record<string, Args>)[field];
        if (!schema) continue;
        if (NOT_LIMITS.has(`${op}.${field}`)) continue;
        const around = DEPENDS[`${verb.name} ${op}`]?.() ?? [{}];
        const no: unknown[] = [];
        const tried = values(schema);
        for (const v of tried) {
          let every = true;
          for (const more of around) {
            every &&= await refused(verb.name, op, { ...example, ...more, [field]: v }, field);
          }
          if (every) no.push(v);
        }
        const declared = b.unsupportedFields?.includes(field) ?? false;
        // A switch PhotoCraft refuses one side of has no use left.
        const lacks = no.length === tried.length || (schema.type === 'boolean' && no.length > 0);
        if (declared !== lacks) {
          wrong.push(
            `${op}.${field}: ${declared ? 'declared, but taken' : 'refused, not declared'}`
          );
        } else if (!declared && Array.isArray(schema.enum)) {
          const said = b.unsupportedValues?.[field] ?? [];
          for (const v of schema.enum) {
            if (said.includes(v) !== no.includes(v)) {
              wrong.push(
                `${op}.${field}=${String(v)}: ${said.includes(v) ? 'declared, but taken' : 'refused, not declared'}`
              );
            }
          }
        }
      }
    }
    expect(wrong.join('\n')).toBe('');
  });
});
