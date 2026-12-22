/**
 * The Photoshop and GIMP verbs in every language of tests/fixtures/languages.ts: each field that
 * takes the user's own words or a path is given a sample, and what the binding sends the editor's
 * tools must be what it sends for plain ASCII, apart from the value. PhotoCraft's sweep is
 * tests/editors/photocraft-languages.test.ts; tests/spec/languages.test.ts follows Photoshop's
 * scripts on to the file the editor reads. Not swept: verbs in NOT_YET_IN_NEW_FORM, which have no
 * examples; what run_steps holds in `vars` and in each step's `args`, which have no named fields;
 * and what GIMP's own tools do with the arguments.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CORE_VERBS } from '@editmamei/verbs/catalog.ts';
import { isDirect, type BindContext, type EditorAdapter } from '@editmamei/verbs/types.ts';
import { photoshopAdapter } from '@editmamei/verbs/adapters/photoshop.ts';
import { gimpAdapter, resetGimpSelections } from '@editmamei/verbs/adapters/gimp.ts';
import { setGimpSelection } from '@editmamei/verbs/adapters/gimp-state.ts';
import { setRawMachine } from '@editmamei/verbs/raw-develop.ts';
import { setPathPlatformForTests } from '@editmamei/utils/local-path.ts';
import { NOT_YET_IN_NEW_FORM } from './pending.ts';
import {
  ABSENT,
  LANGUAGES,
  NOT_USER_TEXT,
  PLAIN,
  USER_PATHS,
  USER_TEXT,
  callWith,
  carriesValue,
  freeTextFields,
  lacksField,
  outcomeOf,
  sweptFields,
  unescaped,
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
  resetGimpSelections();
});

/**
 * Values that never reach the editor, by `verb op field editor`, and why. A refusal that says the
 * editor lacks the field needs no entry.
 */
const NOT_SENT: [RegExp, string][] = [
  [/^add_adjustment \w+ edit gimp$/, "edit is a filter's number there"],
  [/^add_effect \w+ edit gimp$/, "edit is a filter's number there"],
  [/^add_effect (?!grain )\w+ edit photoshop$/, "edit is a Smart Filter's number there"],
  [/^develop open_raw file_path gimp$/, 'no raw developer on the stand-in machine'],
];

/** The document GIMP describes: the examples' layers, and one called `name`, a group or not. */
function gimpReply(tool: string, args: Record<string, unknown>, name: string, isGroup: boolean) {
  if (tool === 'gimp_filter' && args.op === 'list') {
    return {
      filters: ['drop_shadow', 'outline'].map((type, i) => ({
        filter_id: i + 1,
        type,
        layer: name,
        source: 'editmamei',
        params: {},
      })),
    };
  }
  if (tool !== 'gimp_inspect' || args.what !== 'layers') return {};
  return {
    layers: [
      { name, layer_id: 2, is_group: isGroup, children: [] },
      ...['Curves 1', 'Vibrance 1', 'Logo', 'Photo'].map((n, i) => ({
        name: n,
        layer_id: i + 10,
        is_group: false,
      })),
    ],
  };
}

/** What an example sets that GIMP lacks, so the fields beside it are never read. */
const INSTEAD: Record<string, Record<string, unknown>> = {
  'layer reorder layer gimp': { position: 'top', relative_to: undefined },
  'layer reorder relative_to gimp': { position: 'inside' },
};

const VERBS = CORE_VERBS.filter((v) => !NOT_YET_IN_NEW_FORM.has(v.name));

const cases: { verb: (typeof VERBS)[number]; op: string; adapter: EditorAdapter; field: string }[] =
  [];
for (const verb of VERBS) {
  for (const { name: op, example } of verb.ops) {
    for (const adapter of [photoshopAdapter, gimpAdapter]) {
      const binding = adapter.bindings[verb.name]?.[op];
      if (!example || !binding || isDirect(binding)) continue;
      for (const field of sweptFields(verb, op)) cases.push({ verb, op, adapter, field });
    }
  }
}

/** Run one case on a document where the layer, or whatever the field names, is called `name`. */
function run(c: (typeof cases)[number], value: string, name = value): Promise<Outcome> {
  const { verb, op, adapter, field } = c;
  resetGimpSelections();
  if (/^(layer_mask create|modify_selection|saved_selection save)/.test(`${verb.name} ${op}`)) {
    setGimpSelection('1', 'editmamei-selection-t-0');
  }
  const sent: unknown[] = [];
  const ctx: BindContext = {
    doc: { editor: adapter.editor, id: '1' },
    has: () => true,
    invoke: async (tool, args) => {
      sent.push({ tool, args });
      const structuredContent =
        tool === 'ps_calculations'
          ? { new_channel_name: 'Alpha 1' }
          : gimpReply(tool, args, name, field === 'group' || field === 'relative_to');
      return { content: [{ type: 'text', text: 'ok' }], structuredContent };
    },
    executeScript: async (body) => {
      sent.push(unescaped(body));
      return { name: 'New layer', found: true };
    },
  };
  return outcomeOf(
    [value, name],
    () => sent,
    () =>
      adapter.bindings[verb.name]![op]!.run(
        callWith(verb, op, field, value, INSTEAD[keyOf(c)]),
        ctx
      )
  );
}

const keyOf = (c: (typeof cases)[number]) =>
  `${c.verb.name} ${c.op} ${c.field} ${c.adapter.editor}`;

describe('fields that take text', () => {
  const found = new Set(VERBS.flatMap(freeTextFields));

  it('are each sorted into words, paths or neither', () => {
    const lists = [...USER_TEXT, ...USER_PATHS, ...Object.keys(NOT_USER_TEXT)];
    const missing = [...found].filter((f) => !lists.includes(f));
    expect(missing, 'add these to a list in tests/fixtures/languages.ts').toEqual([]);
    expect(lists.filter((f, i) => !found.has(f) || lists.indexOf(f) !== i)).toEqual([]);
  });

  it('are swept, but for the fields of a verb with no binding here', () => {
    const swept = new Set(cases.map((c) => c.field));
    const unswept = [...USER_TEXT, ...USER_PATHS].filter((f) => !swept.has(f));
    const bound = VERBS.filter((v) =>
      [photoshopAdapter, gimpAdapter].some((a) => a.bindings[v.name])
    );
    expect(unswept.filter((f) => bound.some((v) => freeTextFields(v).includes(f)))).toEqual([]);
  });

  it('go through bindings this sweep can run', () => {
    const direct = VERBS.flatMap((v) =>
      [photoshopAdapter, gimpAdapter].flatMap((a) =>
        Object.entries(a.bindings[v.name] ?? {})
          .filter(([, b]) => b && isDirect(b))
          .map(([op]) => `${v.name} ${op} ${a.editor}`)
      )
    );
    expect(direct).toEqual([]);
  });
});

describe('Photoshop and GIMP, in every language', () => {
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
