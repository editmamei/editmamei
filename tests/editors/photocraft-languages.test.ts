/**
 * Every PhotoCraft tool, in every language of tests/fixtures/languages.ts: each field that takes
 * the user's own words or a path is given a sample, and what PhotoCraft is sent must be what it is
 * sent for plain ASCII, apart from the value. tests/verbs/languages.test.ts does the same for
 * Photoshop and GIMP.
 */
import { readdirSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CORE_VERBS } from '@editmamei/verbs/catalog.ts';
import { checkVerbArgs } from '@editmamei/verbs/check-args.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { setRawMachine } from '@editmamei/verbs/raw-develop.ts';
import { setPathPlatformForTests } from '@editmamei/utils/local-path.ts';
import {
  fakePhotoCraft,
  type FakeLayerSeed,
  type FakeOptions,
} from '../fixtures/photocraft-fake.ts';
import { BEFORE, LAYERS, SETUP } from '../fixtures/photocraft-examples.ts';
import {
  LANGUAGES,
  PLAIN,
  callWith,
  carriesValue,
  outcomeOf,
  sweptFields,
  type Outcome,
} from '../fixtures/languages.ts';

beforeAll(() => {
  // The examples' paths are Windows paths, and this machine's raw developers must not matter.
  setPathPlatformForTests('win32');
  setRawMachine(() => ({
    discover: { platform: 'linux', env: {}, isFile: () => false, readDir: () => [] },
    libraw: undefined,
  }));
});
afterAll(() => {
  setPathPlatformForTests(undefined);
  setRawMachine(undefined);
});

/**
 * Values that never reach PhotoCraft, by `verb op field`, and why. A refusal that says PhotoCraft
 * lacks the field needs no entry.
 */
const NOT_SENT: [RegExp, string][] = [
  [/^add_effect \w+ edit$/, "edit is a Smart Filter's number there"],
  [/^add_effect \w+ name$/, 'PhotoCraft names its Smart Filters itself'],
  [/^history (restore|delete) checkpoint_id$/, 'checkpoint ids are made by the engine'],
  [/^saved_selection import /, "no mask file at the example's path"],
  [/^develop open_raw file_path$/, 'no raw developer on the stand-in machine'],
];

/** What an example sets that PhotoCraft refuses, or takes in another form. */
const INSTEAD: Record<string, Record<string, unknown>> = {
  'add_adjustment color_lookup': { lut: 'C:/Looks/Warm.cube' },
  'add_effect color_lookup': { lut: 'C:/Looks/Warm.cube' },
  'export_photo default': { color_profile: undefined },
  'layer_mask set': { kind: 'pixel' },
};

/** PhotoCraft's name for the adjustment layer a type makes, where it isn't the type in camelCase. */
const ADJUSTMENT: Record<string, string> = {
  black_and_white: 'blackWhite',
  color_temperature: 'photoFilter',
  saturation: 'hueSaturation',
};
const camel = (s: string) => s.replace(/_(\w)/g, (_, c: string) => c.toUpperCase());

/** `x` with every string `from` turned into `to`. */
function renamed<T>(x: T, from: unknown, to: string): T {
  if (typeof x === 'string') return (x === from ? to : x) as T;
  if (Array.isArray(x)) return x.map((v) => renamed(v, from, to)) as T;
  if (x === null || typeof x !== 'object') return x;
  return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, renamed(v, from, to)])) as T;
}

/** A layer called `name`, of the kind the field looks for. */
function layerFor(op: string, field: string, name: string): FakeLayerSeed {
  if (field === 'group') return { name, children: [] };
  if (field === 'edit') return { name, adjustment: ADJUSTMENT[op] ?? camel(op) };
  return { name };
}

const LAYER_FIELD = /^(layer|layers\[\]|edit|group|relative_to|source|source2|source_layer)$/;

/** The document an example works on, with what the field names called `value`. */
function documentFor(key: string, field: string, value: string, old: unknown): FakeOptions {
  const [, op] = key.split(' ');
  const setup = renamed({ layers: LAYERS, ...SETUP[key] }, old, value);
  const layers = setup.layers!;
  const has = (list: FakeLayerSeed[]): boolean =>
    list.some((l) => l.name === value || has(l.children ?? []));
  return {
    ...setup,
    ...(LAYER_FIELD.test(field) && !has(layers)
      ? { layers: [layerFor(op, field, value), ...layers] }
      : {}),
    ...(/^selection_name/.test(field) || key === 'selection_preview default'
      ? { savedSelections: [value] }
      : {}),
    ...(field === 'font' || key === 'inspect fonts' ? { fonts: [value] } : {}),
    ...(key === 'actions play'
      ? {
          actions: [
            {
              name: field === 'action_name' ? value : 'Vignette (selection)',
              set: field === 'action_set_name' ? value : 'Default Actions',
              steps: [['select.modify.feather', { radius: 5 }]],
            },
          ],
        }
      : {}),
  };
}

const CTX = {
  doc: { editor: 'photocraft' as const, id: '0' },
  invoke: async (tool: string): Promise<never> => {
    throw new Error(`a direct binding called the tool ${tool}`);
  },
  has: () => false,
};

const cases: { verb: (typeof CORE_VERBS)[number]; op: string; field: string }[] = [];
for (const verb of CORE_VERBS) {
  for (const { name: op, example } of verb.ops) {
    if (!example || !photocraftAdapter.bindings[verb.name]?.[op]) continue;
    for (const field of sweptFields(verb, op)) cases.push({ verb, op, field });
  }
}

/** Run one case; without `there`, the document lacks what the value names. */
async function run(c: (typeof cases)[number], value: string, there = true): Promise<Outcome> {
  const { verb, op, field } = c;
  const key = `${verb.name} ${op}`;
  const example = verb.ops.find((o) => o.name === op)!.example as Record<string, unknown>;
  const old = [example[field.replace('[]', '')]].flat()[0];
  const pc = fakePhotoCraft({
    mode: 'headless',
    ...documentFor(key, there ? field : '', there ? value : 'Something else', there ? old : null),
  });
  setPhotoCraft(pc.backend);
  for (const [name, bo, args] of renamed(BEFORE[key] ?? [], there ? old : null, value)) {
    const before = CORE_VERBS.find((v) => v.name === name)!;
    await photocraftAdapter.bindings[name]![bo]!.run(checkVerbArgs(before, bo, args), CTX);
  }
  const from = pc.log.length;
  const args = callWith(verb, op, field, value, INSTEAD[key]);
  if (key === 'export_photo default' && field === 'file_path') {
    // PhotoCraft writes only inside its output folder, which a relative path starts from.
    args.file_path = String(args.file_path).replace('C:/Photos/', '');
  }
  return outcomeOf(
    value,
    // An export lands under a made-up name first, so the files it leaves count as sent.
    () => [
      ...pc.log.slice(from),
      ...(verb.name === 'export_photo'
        ? readdirSync(pc.backend.writeRoot, { recursive: true, encoding: 'utf8' }).sort()
        : []),
    ],
    () => photocraftAdapter.bindings[verb.name]![op]!.run(args, CTX)
  );
}

const keyOf = (c: (typeof cases)[number]) => `${c.verb.name} ${c.op} ${c.field}`;

describe('PhotoCraft, in every language', () => {
  it.each(cases.map((c) => [keyOf(c), c] as const))('%s', async (key, c) => {
    const plain = await run(c, PLAIN);
    for (const [language, sample] of Object.entries(LANGUAGES)) {
      expect(await run(c, sample), `${key} in ${language}`).toEqual(plain);
    }

    // The comparison means nothing for a value that is dropped: it is sent, it finds what it
    // names, or the call says no.
    const noted = NOT_SENT.some(([re]) => re.test(key));
    const without = await run(c, PLAIN, false);
    const answer = (o: Outcome) => JSON.stringify(c.verb.name === 'inspect' ? o : o.refusal);
    const reached = carriesValue(plain.sent) || answer(plain) !== answer(without);
    const lacksField = /^unsupported_(field|op)$/.test(plain.refusal?.code ?? '');
    expect(
      reached || lacksField || noted,
      `${key}: ${JSON.stringify(plain.refusal ?? 'ignored')}`
    ).toBe(true);
    if (noted) expect(reached, `${key} is sent: take it off NOT_SENT`).toBe(false);
  });

  it('has no entry in NOT_SENT that matches nothing', () => {
    const keys = cases.map(keyOf);
    expect(NOT_SENT.filter(([re]) => !keys.some((k) => re.test(k)))).toEqual([]);
  });
});
