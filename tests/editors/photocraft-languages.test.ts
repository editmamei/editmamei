/**
 * The PhotoCraft verbs in every language of tests/fixtures/languages.ts: each field that takes
 * the user's own words or a path is given a sample, and what PhotoCraft is sent must be what it is
 * sent for plain ASCII, apart from the value. tests/verbs/languages.test.ts does the same for
 * Photoshop and GIMP.
 */
import { readdirSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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
import { withPhotoCraftBeside } from '../fixtures/beside.ts';
import { BEFORE, LAYERS, SETUP } from '../fixtures/photocraft-examples.ts';
import {
  ABSENT,
  LANGUAGES,
  PLAIN,
  callWith,
  carriesValue,
  lacksField,
  outcomeOf,
  sweptFields,
  type Outcome,
} from '../fixtures/languages.ts';

// Whether this machine has the outline model must not change the result.
vi.mock('@editmamei/detection/sam-segmenter.ts', async (original) => ({
  ...(await original<typeof import('@editmamei/detection/sam-segmenter.ts')>()),
  hasSegmenter: () => true,
}));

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
  setPhotoCraft(undefined);
});

/**
 * Values that never reach PhotoCraft, by `verb op field`, and why. A refusal that says PhotoCraft
 * lacks the field needs no entry.
 */
const NOT_SENT: [RegExp, string][] = [
  [/^replace_sky replace sky_(file|name)$/, "the file's size is read first, and it isn't there"],
  [/^add_effect \w+ edit$/, "edit is a Smart Filter's number there"],
  [/^add_effect \w+ name$/, 'PhotoCraft names its Smart Filters itself'],
  [
    /^add_adjustment clarity name$/,
    'clarity is a Smart Filter there: the result says it has no name',
  ],
  [/^history (restore|delete) checkpoint_id$/, 'checkpoint ids are made by the engine'],
  [/^saved_selection import /, "no mask file at the example's path"],
  [/^develop open_raw file_path$/, 'no raw developer on the stand-in machine'],
];

/** What an example sets that PhotoCraft refuses, or takes in another form. */
const INSTEAD: Record<string, Record<string, unknown>> = {
  'add_adjustment color_lookup': { lut: 'C:/Looks/Warm.cube' },
  'add_effect color_lookup': { lut: 'C:/Looks/Warm.cube' },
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

/** Run one case on a document where the layer, or whatever the field names, is called `name`. */
async function run(c: (typeof cases)[number], value: string, name = value): Promise<Outcome> {
  const { verb, op, field } = c;
  const key = `${verb.name} ${op}`;
  const example = verb.ops.find((o) => o.name === op)!.example as Record<string, unknown>;
  const old = [example[field.replace('[]', '')]].flat()[0];
  const pc = fakePhotoCraft({
    mode: 'headless',
    // Where the examples keep their photos.
    readRoots: ['C:/'],
    ...documentFor(key, field, name, old),
  });
  setPhotoCraft(pc.backend);
  for (const [first, firstOp, args] of renamed(BEFORE[key] ?? [], old, name)) {
    const before = CORE_VERBS.find((v) => v.name === first)!;
    await photocraftAdapter.bindings[first]![firstOp]!.run(
      checkVerbArgs(before, firstOp, args),
      CTX
    );
  }
  const from = pc.log.length;
  const args = callWith(verb, op, field, value, INSTEAD[key]);
  if (key === 'export_photo default' && field === 'file_path') {
    // PhotoCraft writes only inside its output folder, which a relative path starts from.
    args.file_path = String(args.file_path).replace('C:/Photos/', '');
  }
  return outcomeOf(
    [value, name],
    // An export lands under a made-up name first, so the files it leaves count as sent.
    () => [
      ...pc.log.slice(from),
      ...(verb.name === 'export_photo'
        ? readdirSync(pc.backend.writeRoot, { recursive: true, encoding: 'utf8' }).sort()
        : []),
    ],
    () =>
      photocraftAdapter.bindings[verb.name]![op]!.run(
        args,
        op === 'cut_out' ? withPhotoCraftBeside(CTX) : CTX
      )
  );
}

const keyOf = (c: (typeof cases)[number]) => `${c.verb.name} ${c.op} ${c.field}`;

describe('PhotoCraft, in every language', () => {
  it.each(cases.map((c) => [keyOf(c), c] as const))('%s', async (key, c) => {
    const plain = await run(c, PLAIN);
    for (const [language, sample] of Object.entries(LANGUAGES)) {
      expect(await run(c, sample), `${key} in ${language}`).toEqual(plain);
    }

    // The comparison means nothing for a field nobody reads: its value is sent, or naming
    // something the document lacks changes the answer, or the editor says it lacks the field.
    const noted = NOT_SENT.some(([re]) => re.test(key));
    const reached =
      carriesValue(plain) || JSON.stringify(plain) !== JSON.stringify(await run(c, ABSENT, PLAIN));
    expect(
      reached || lacksField(plain, c.field) || noted,
      `${key}: ${JSON.stringify(plain.refusal ?? 'ignored')}`
    ).toBe(true);
    if (noted) expect(reached, `${key} is sent: take it off NOT_SENT`).toBe(false);
  });

  it('has no entry in NOT_SENT that matches nothing', () => {
    const keys = cases.map(keyOf);
    expect(NOT_SENT.filter(([re]) => !keys.some((k) => re.test(k)))).toEqual([]);
  });
});
