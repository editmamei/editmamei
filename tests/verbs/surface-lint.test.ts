/**
 * The surface lint over the whole catalog (src/verbs/lint.ts): a stale field name, an old tool
 * name, an example the verb would refuse or a number with no unit fails here, before any AI sees it.
 */
import { describe, expect, it } from 'vitest';
import { CORE_VERBS, ESCAPE_HATCHES, HOST_ONLY } from '@editmamei/verbs/catalog.ts';
import { lintVerb, type LintContext } from '@editmamei/verbs/lint.ts';
import { defineVerb } from '@editmamei/verbs/define.ts';
import { checkVerbArgs } from '@editmamei/verbs/check-args.ts';
import { VerbError, type VerbSpec } from '@editmamei/verbs/types.ts';
import { NOT_YET_IN_NEW_FORM } from './pending.ts';

const ctx = (verbs: VerbSpec[]): LintContext => ({
  verbs: new Map(verbs.map((v) => [v.name, v])),
  escapeHatches: ESCAPE_HATCHES,
  hostVerbs: HOST_ONLY.map((h) => h.name),
});

describe('surface lint', () => {
  it('finds nothing in the verbs written in the new form', () => {
    const all = ctx([...CORE_VERBS]);
    const done = [...all.verbs.values()].filter((v) => !NOT_YET_IN_NEW_FORM.has(v.name));
    expect(done.flatMap((v) => lintVerb(v, all))).toEqual([]);
  });
});

/** A small verb in the new form, for the lint's and the check's own tests. */
const tone = defineVerb({
  name: 'tone',
  family: 'editing',
  title: 'Tone',
  what: 'Change the tone.',
  when: 'Use it for tone; use select first to confine it.',
  opField: 'type',
  common: ['layer'],
  ops: [
    {
      name: 'curves',
      consistency: 'exact',
      summary: 'points, input to output pairs.',
      fields: ['points'],
      requires: ['points'],
      example: {
        type: 'curves',
        points: [
          [0, 0],
          [255, 255],
        ],
      },
    },
    {
      name: 'exposure',
      consistency: 'calibrated',
      summary: 'stops, how many stops brighter.',
      fields: ['stops'],
      example: { type: 'exposure', stops: 0.5 },
    },
  ],
  input: {
    type: 'object',
    properties: {
      layer: { type: 'string', description: 'Layer name. Default: the active layer.' },
      points: {
        type: 'array',
        items: { type: 'array', items: { type: 'number' } },
        description: '[input, output] pairs, 0-255.',
      },
      stops: { type: 'number', minimum: -5, maximum: 5, description: 'Exposure change.' },
    },
  },
  scope: 'document',
  activity: 'mutate',
  replaces: [],
});

describe('defineVerb', () => {
  it('writes the description from the parts, one line per op and one example', () => {
    expect(tone.description).toBe(
      'Change the tone. Use it for tone; use select first to confine it.\n' +
        'type:\n- curves: points, input to output pairs.\n- exposure: stops, how many stops brighter.\n' +
        'Example: {"type":"curves","points":[[0,0],[255,255]]}'
    );
  });

  it('prefixes a field used by some ops with their names, and sets the op enum', () => {
    const p = tone.input.properties as Record<string, { description: string; enum?: string[] }>;
    expect(p.points.description).toBe('curves: [input, output] pairs, 0-255.');
    expect(p.layer.description).toBe('Layer name. Default: the active layer.');
    expect(p.type.enum).toEqual(['curves', 'exposure']);
    expect(tone.input.required).toEqual(['type']);
  });

  it('passes the lint', () => {
    expect(lintVerb(tone, ctx([tone]))).toEqual([]);
  });
});

describe('checkVerbArgs', () => {
  const refused = (args: Record<string, unknown>, op = String(args.type)) => {
    try {
      checkVerbArgs(tone, op, args);
    } catch (e) {
      expect(e).toBeInstanceOf(VerbError);
      return { code: (e as VerbError).code, message: (e as VerbError).message };
    }
    return undefined;
  };

  it('accepts a good call and coerces numeric strings', () => {
    expect(checkVerbArgs(tone, 'exposure', { type: 'exposure', stops: '1.5' }).stops).toBe(1.5);
  });

  it('refuses an unknown field, naming the new name for an old one', () => {
    expect(refused({ type: 'exposure', image: 3 })).toEqual({
      code: 'unsupported_field',
      message: 'tone has no field image. image is now document. type=exposure takes: layer, stops.',
    });
  });

  it("refuses a field the op doesn't take, naming the op that does", () => {
    expect(refused({ type: 'exposure', points: [[0, 0]] })?.message).toBe(
      "type=exposure doesn't take points (points is for type=curves). It takes: layer, stops."
    );
  });

  it('refuses a missing required field and an out-of-range value', () => {
    expect(refused({ type: 'curves' })).toEqual({
      code: 'bad_input',
      message: 'type=curves needs points.',
    });
    expect(refused({ type: 'exposure', stops: 9 })?.message).toContain('above the maximum 5');
  });
});

describe('lint catches', () => {
  const broken = (patch: Partial<VerbSpec>): string[] => {
    const v = { ...tone, ...patch };
    return lintVerb(v, ctx([v]));
  };

  it('an old tool name and an unknown snake_case name in the description', () => {
    expect(broken({ description: 'Like ps_add_adjustment_layer, with in_low.' })).toEqual([
      'tone description: old tool name ps_add_adjustment_layer',
      'tone description: "in_low" is no field, op, value or verb here',
    ]);
  });

  it('a field= that the verb lacks, and one checked against the verb it names', () => {
    expect(broken({ description: 'Set mode=subject, or tone type=curves.' })).toEqual([
      'tone description: "mode=" is no field of tone',
    ]);
  });

  it('a snake_case value only when the verb it is given to lacks it', () => {
    const other: VerbSpec = {
      ...tone,
      name: 'grade',
      ops: [...tone.ops, { ...tone.ops[0], name: 'split_tone' }],
    };
    const lint = (description: string) => {
      const v = { ...tone, description };
      return lintVerb(v, ctx([v, other]));
    };
    expect(lint('Or grade type=split_tone.')).toEqual([]);
    expect(lint('Or split_tone.')).toEqual([
      'tone description: "split_tone" is no field, op, value or verb here',
    ]);
    expect(lint('Or grade type=no_such_op.')).toEqual([
      'tone description: "no_such_op" is no field, op, value or verb here',
    ]);
  });

  it('an example its op would refuse', () => {
    const ops = tone.ops.map((o) =>
      o.name === 'exposure' ? { ...o, example: { type: 'exposure', points: [] } } : o
    );
    expect(broken({ ops })[0]).toMatch(
      /op exposure example refused: type=exposure doesn't take points/
    );
  });

  it('a number with no unit or range', () => {
    const input = {
      ...tone.input,
      properties: { ...tone.input.properties, stops: { type: 'number', description: 'How much.' } },
    };
    expect(broken({ input })).toContain('tone field stops is a number with no unit or range');
  });
});
