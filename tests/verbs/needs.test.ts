/**
 * The rules about a call (src/verbs/needs) against the editors themselves, both ways:
 *   - a call an editor refuses for its form breaks a rule, or one about the photo;
 *   - a call an editor runs breaks none, so putting calls right never changes one that works;
 *   - a call made to break a rule is refused by an editor the rule is about.
 */
import { tmpdir } from 'node:os';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { CORE_VERBS } from '@editmamei/verbs/catalog.ts';
import { fieldsOfOp } from '@editmamei/verbs/check-args.ts';
import { listsOpFields } from '@editmamei/verbs/define.ts';
import {
  applies,
  fieldsNamed,
  unmet,
  type Need,
  type PhotoState,
  type Unmet,
} from '@editmamei/verbs/needs.ts';
import { NEEDS } from '@editmamei/verbs/needs/index.ts';
import { setRawMachine } from '@editmamei/verbs/raw-develop.ts';
import type { EditorId, VerbSpec } from '@editmamei/verbs/types.ts';
import { setPathPlatformForTests } from '@editmamei/utils/local-path.ts';
import { useSessionLogSandbox } from '../fixtures/session-log-sandbox.ts';
import { callsOf, LONGER_KEYS } from './needs-calls.ts';
import { probe, PROBED, runsIn, verbNamed, type Args, type Refusal } from './probe.ts';
import { wrongCalls, type WrongCall } from './wrong-calls.ts';

// The calls here name Windows files on every machine, while a file an editor makes on its way (the
// shadow under a cut-out) is a real one in this machine's temporary folder, held to its own rules.
vi.mock('@editmamei/utils/local-path.ts', async (original) => {
  const real = await original<typeof import('@editmamei/utils/local-path.ts')>();
  const own = (v: unknown) => typeof v === 'string' && v.startsWith(tmpdir());
  return {
    ...real,
    requireLocalPath: (field: string, value: unknown, opts = {}) =>
      real.requireLocalPath(
        field,
        value,
        own(value) ? { platform: process.platform, ...opts } : opts
      ),
  };
});

// Whether this machine has the outline model must not change the result.
vi.mock('@editmamei/detection/sam-segmenter.ts', async (original) => ({
  ...(await original<typeof import('@editmamei/detection/sam-segmenter.ts')>()),
  hasSegmenter: () => true,
}));

// What raw developers this machine has, and its path rules, must not change the result.
setRawMachine(() => ({
  discover: { platform: 'linux', env: {}, isFile: () => false, readDir: () => [] },
  libraw: undefined,
}));
setPathPlatformForTests('win32');
afterAll(() => {
  setRawMachine(undefined);
  setPathPlatformForTests(undefined);
});
useSessionLogSandbox();

/** How the editors say each thing that must be true of the photo. */
const SAYS: Record<PhotoState, RegExp> = {
  selection: /nothing is selected|needs a selection|or select (it|the area) first/i,
  no_selection: /selection is current|confined to the selection/,
  layer_exists: /no (pixel )?layer is named|name one with layer|layers are named/i,
  group_exists: /no group|is not a group|pass_through is for (a group|groups)/i,
  pixel_layer: /no pixels|no visible pixels|is an adjustment layer/,
  no_mask: /already has a/,
  has_mask: /has no layer mask/,
  has_effect: /filter_id|smart filter|live effects/i,
  has_style: /has no (drop_shadow|inner_shadow|outer_glow|inner_glow|stroke|color_overlay)/,
  has_path: /no work path|no path/i,
  own_adjustment:
    /not an adjustment layer|filter_id|takes all six weights|needs all three of gray|No layer named|clarity Smart Filter/,
  text_layer: /is not a text layer/,
  unscaled_text: /fit works on/,
  area_in_photo: /lies outside|falls outside/,
  fits_photo: /what keep holds spans|is more than/i,
  closed_outline: /corners from the selection/,
  free_name: /pick another/,
  installed_font: /font/,
  known_thing: /object finder knows|no .* found/i,
  earlier_call: /to undo here|undone here to redo/,
  checkpoint_exists: /no checkpoint/i,
  saved_selection_exists: /no saved selection/i,
  readable_file: /can be read at|path must be inside|outside the folders/i,
  raw_developer: /raw developer|is not installed|built-in developer/i,
  known_look: /own looks|names the built-in skies/,
  whole_setting:
    /raw file has no|takes amount only|Camera Raw has no|opacity on the stops|starts a new image white|Relight has|sets both color|leave out object.max_px/,
  one_axis: /along one row or one column/,
};

/** Calls the stand-in editor takes and the real one's own tool refuses, or takes and ignores. */
const PAST_THE_STAND_IN: Record<string, string> = {
  'add_adjustment gimp rises points': 'the GIMP bridge checks the order',
  'add_adjustment gimp rises in_low': 'the GIMP bridge checks the order',
  'add_adjustment gimp not_with name': 'a channel_mixer re-tune ignores the name',
  'text gimp only_with min_size_px': 'the GIMP bridge checks it',
  'layer photoshop form layers': 'the script checks it',
  'layer photoshop needs name': 'the group tool checks it',
  'layer_mask photoshop rises fade_start': 'the script builder checks it',
};

const keyOf = (verb: string, editor: EditorId, u: Unmet): string =>
  `${verb} ${editor} ${u.need.kind} ${u.fields[0]}`;

function brokenBy(verb: VerbSpec, op: string, editor: EditorId, args: Args): Unmet[] {
  const editing = verb.editField !== undefined && args[verb.editField] !== undefined;
  return unmet(NEEDS[verb.name], op, args, { editor, editing });
}

/** Whether a rule about the photo is behind this refusal. */
function photoRule(verb: string, op: string, editor: EditorId, r: Refusal): boolean {
  return NEEDS[verb]!.rules.some(
    (n) => n.kind === 'photo' && applies(n, op, editor) && SAYS[n.state].test(r.message)
  );
}

/** A refusal for the call itself, not a fault or a reading the stand-in can't give. */
const forItsForm = (r: Refusal): boolean => r.code !== 'edit_failed' && r.code !== 'fault';

describe('the rules name what the verbs have', () => {
  it('look for every layer a call can name, so another spelling of it is understood', () => {
    const missing = CORE_VERBS.flatMap((v) =>
      v.ops.flatMap((o) =>
        ['layer', 'layers', 'relative_to', 'source_layer']
          .filter(
            (f) =>
              v.input.properties?.[f] && (!listsOpFields(v) || fieldsOfOp(v, o.name).includes(f))
          )
          .filter(
            (f) =>
              !NEEDS[v.name]!.rules.some(
                (r) =>
                  r.kind === 'photo' &&
                  r.state === 'layer_exists' &&
                  r.field === f &&
                  (!r.ops || r.ops.includes(o.name))
              )
          )
          .map((f) => `${v.name} ${o.name} ${f}`)
      )
    );
    expect(missing).toEqual([]);
  });

  it('cover every verb, and no other', () => {
    expect(Object.keys(NEEDS).sort()).toEqual(CORE_VERBS.map((v) => v.name).sort());
  });

  it.each(CORE_VERBS.map((v) => [v.name, v] as const))(
    '%s: every field has a rule or stands alone',
    (name, verb) => {
      const { rules, alone = [] } = NEEDS[name]!;
      const fields = Object.keys(verb.input.properties ?? {}).filter((f) => f !== verb.opField);
      const named = new Set(rules.flatMap(fieldsNamed));
      expect(
        fields.filter((f) => !named.has(f) && !alone.includes(f)),
        'say what each of these depends on, or list it in alone'
      ).toEqual([]);
      expect(
        alone.filter((f) => named.has(f)),
        'in a rule and in alone'
      ).toEqual([]);
      expect([...named, ...alone].filter((f) => !fields.includes(f))).toEqual([]);
      const ops = new Set(verb.ops.map((o) => o.name));
      expect(rules.flatMap((r) => r.ops ?? []).filter((o) => !ops.has(o))).toEqual([]);
      if (!listsOpFields(verb)) return;
      const stray = rules.flatMap((r) =>
        (r.ops ?? []).flatMap((o) =>
          fieldsNamed(r)
            .filter((f) => !fieldsOfOp(verb, o).includes(f))
            .map((f) => `${o}: ${r.kind} names ${f}`)
        )
      );
      expect(stray, 'a rule for an op names a field the op does not take').toEqual([]);
    }
  );

  it('the longer calls name real ops', () => {
    const ops = CORE_VERBS.flatMap((v) =>
      v.opField ? v.ops.map((o) => `${v.name} ${o.name}`) : [v.name]
    );
    expect(LONGER_KEYS.filter((k) => !ops.includes(k))).toEqual([]);
  });

  it('say the same as each op’s requires', () => {
    const wrong: string[] = [];
    for (const verb of CORE_VERBS.filter(listsOpFields)) {
      for (const o of verb.ops) {
        const said = NEEDS[verb.name]!.rules.filter(
          (r): r is Need & { kind: 'needs' } =>
            r.kind === 'needs' && !r.editors && applies(r, o.name)
        ).map((r) => r.field);
        if ([...said].sort().join() !== [...(o.requires ?? [])].sort().join()) {
          wrong.push(`${verb.name} ${o.name}: requires ${o.requires ?? []}; rules ${said}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });
});

describe('what an editor lacks', () => {
  it.each(PROBED.map((e) => [e.editor, e] as const))('%s: each limit has a rule', (editor, e) => {
    const missing: string[] = [];
    for (const verb of CORE_VERBS.filter(listsOpFields)) {
      for (const [op, b] of Object.entries(e.bindings[verb.name] ?? {})) {
        const taken = verb.ops.some((o) => o.name === op) ? fieldsOfOp(verb, op) : [];
        const ruled = (f: string, v: unknown) =>
          brokenBy(verb, op, editor, { [f]: v }).some(
            (u) => u.need.kind !== 'needs' && u.fields.includes(f)
          );
        // A switch the editor always has on is refused only when turned off.
        for (const f of b?.unsupportedFields ?? []) {
          if (taken.includes(f) && !ruled(f, true) && !ruled(f, false)) {
            missing.push(`${verb.name} ${op}: ${f}`);
          }
        }
        for (const [f, vs] of Object.entries(b?.unsupportedValues ?? {})) {
          for (const v of taken.includes(f) ? vs : []) {
            if (!ruled(f, v)) missing.push(`${verb.name} ${op}: ${f} ${String(v)}`);
          }
        }
      }
    }
    expect(missing).toEqual([]);
  });
});

describe('the rules match the editors', () => {
  // One test per op: a verb's whole table takes a slow machine longer than a test may run.
  const cases = CORE_VERBS.filter(listsOpFields).flatMap((v) =>
    PROBED.flatMap((e) =>
      v.ops
        .filter((o) => runsIn(e, v.name, o.name))
        .map((o) => [v.name, o.name, e.editor, v, e] as const)
    )
  );

  it.each(cases)('%s %s on %s', async (name, op, editor, verb, adapter) => {
    const noRule = new Set<string>();
    const wouldChange = new Set<string>();
    for (const { how, args } of callsOf(verb, op)) {
      const broken = brokenBy(verb, op, editor, args);
      const refused = await probe(adapter, verb, op, args);
      if (!refused) {
        for (const u of broken) {
          if (u.need.accepted || keyOf(name, editor, u) in PAST_THE_STAND_IN) continue;
          wouldChange.add(`${how}: ${u.need.kind} ${u.fields.join(', ')}`);
        }
      } else if (forItsForm(refused) && !broken.length && !photoRule(name, op, editor, refused)) {
        noRule.add(`${how}: ${refused.message}`);
      }
    }
    expect([...noRule], 'refused with no rule behind it: add one to src/verbs/needs').toEqual([]);
    expect([...wouldChange], 'the editor runs these, and a rule calls them wrong').toEqual([]);
  });
});

describe('wrong calls', () => {
  const calls = wrongCalls();
  const at = new Map<string, WrongCall[]>();
  for (const c of calls) at.set(c.verb, [...(at.get(c.verb) ?? []), c]);

  it('there are enough of them, on every editor', () => {
    const distinct = new Set(calls.map((c) => `${c.verb} ${c.op} ${JSON.stringify(c.args)}`));
    expect(distinct.size).toBeGreaterThan(250);
    for (const e of PROBED) {
      expect(calls.filter((c) => c.editor === e.editor).length).toBeGreaterThan(100);
    }
  });

  it.each([...at])('%s: each breaks its rule, and an editor refuses it', async (name, own) => {
    const verb = verbNamed(name);
    const wrong: string[] = [];
    for (const c of own) {
      const say = `${c.op} on ${c.editor} ${JSON.stringify(c.args)}`;
      const hit = brokenBy(verb, c.op, c.editor, c.args).find((u) => u.need === c.need);
      if (!hit) {
        wrong.push(`${say}: does not break ${c.need.kind}`);
        continue;
      }
      if (c.need.accepted || keyOf(name, c.editor, hit) in PAST_THE_STAND_IN) continue;
      const adapter = PROBED.find((e) => e.editor === c.editor)!;
      if (!(await probe(adapter, verb, c.op, c.args))) wrong.push(`${say}: ran`);
    }
    expect(wrong).toEqual([]);
  });
});
