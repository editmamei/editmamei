/**
 * Every Photoshop and GIMP tool, in every language of tests/fixtures/languages.ts: each field that
 * takes the user's own words or a path is given a sample, and what the binding sends the editor
 * must be what it sends for plain ASCII, apart from the value. PhotoCraft's sweep is
 * tests/editors/photocraft-languages.test.ts; tests/spec/languages.test.ts follows Photoshop's
 * scripts on to the file the editor reads.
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
  LANGUAGES,
  NOT_USER_TEXT,
  PLAIN,
  USER_PATHS,
  USER_TEXT,
  callWith,
  carriesValue,
  freeTextFields,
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

/** The document GIMP describes: the example's layers, and what the value names when `there`. */
function gimpReply(tool: string, args: Record<string, unknown>, value: string, there: boolean) {
  const named = { layer: value, source: 'editmamei', params: {} };
  if (tool === 'gimp_filter' && args.op === 'list') {
    return {
      filters: there
        ? ['drop_shadow', 'outline'].map((type, i) => ({ filter_id: i + 1, type, ...named }))
        : [],
    };
  }
  if (tool !== 'gimp_inspect' || args.what !== 'layers') return {};
  const pixel = (name: string, layer_id: number) => ({ name, layer_id, is_group: false });
  return {
    layers: [
      ...(there ? [pixel(value, 2)] : []),
      ...['Curves 1', 'Vibrance 1', 'Logo', 'Photo'].map((n, i) => pixel(n, i + 10)),
    ],
  };
}

/** The same document with the value naming a group. */
const asGroup = (reply: Record<string, unknown>) => ({
  ...reply,
  ...(Array.isArray(reply.layers)
    ? {
        layers: reply.layers.map((l: { layer_id: number }) =>
          l.layer_id === 2 ? { ...l, is_group: true, children: [] } : l
        ),
      }
    : {}),
});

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

function run(c: (typeof cases)[number], value: string, there = true): Promise<Outcome> {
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
      const reply = gimpReply(tool, args, value, there);
      const structuredContent =
        tool === 'ps_calculations'
          ? { new_channel_name: 'Alpha 1' }
          : field === 'group'
            ? asGroup(reply)
            : reply;
      return { content: [{ type: 'text', text: 'ok' }], structuredContent };
    },
    executeScript: async (body) => {
      sent.push(body);
      return {};
    },
  };
  return outcomeOf(
    value,
    () => sent,
    () => adapter.bindings[verb.name]![op]!.run(callWith(verb, op, field, value), ctx)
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
});

describe('Photoshop and GIMP, in every language', () => {
  it.each(cases.map((c) => [keyOf(c), c] as const))('%s', async (key, c) => {
    const plain = await run(c, PLAIN);
    for (const [language, sample] of Object.entries(LANGUAGES)) {
      expect(await run(c, sample), `${key} in ${language}`).toEqual(plain);
    }

    // The comparison means nothing for a value that is dropped: it is sent, it finds what it
    // names, or the call says no.
    const noted = NOT_SENT.some(([re]) => re.test(key));
    const reached =
      carriesValue(plain.sent) ||
      JSON.stringify(plain) !== JSON.stringify(await run(c, PLAIN, false));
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
