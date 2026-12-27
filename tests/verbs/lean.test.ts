/**
 * The served list says each thing once (lean.ts), says which field an action can't go without
 * (needs-line.ts), and names nothing it doesn't offer.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ToolDefinition } from '@editmamei/core/tool-registry.ts';
import type { HostApi } from '@editmamei/kernel/host-api.ts';
import { CORE_VERBS } from '@editmamei/verbs/catalog.ts';
import { correctRules } from '@editmamei/verbs/correct/rules.ts';
import { Work } from '@editmamei/verbs/correct/work.ts';
import { servedProperties } from '@editmamei/verbs/guide.ts';
import { actionsOf, leanTool, withoutNames, type ServedTool } from '@editmamei/verbs/lean.ts';
import { NEEDS } from '@editmamei/verbs/needs/index.ts';
import { needsLine, withNeeds } from '@editmamei/verbs/needs-line.ts';
import type { VerbSpec } from '@editmamei/verbs/types.ts';

const verb = (name: string): VerbSpec => CORE_VERBS.find((v) => v.name === name)!;
const opsOf = (v: VerbSpec) => v.ops.map((o) => o.name);
const tool = (properties: object, description = 'Does it.'): ServedTool => ({
  name: 'tone',
  description,
  inputSchema: { type: 'object', properties },
});
type Props = Record<string, Record<string, unknown>>;
const leanProps = (properties: object): Props =>
  leanTool(tool(properties)).inputSchema.properties as Props;

describe('leanTool', () => {
  it('leaves a limit out of the schema when the words give it, and keeps one they don’t', () => {
    const p = leanProps({
      said: { type: 'number', minimum: -100, maximum: 100, description: 'Red, -100 to 100.' },
      named: { type: 'number', minimum: -5, maximum: 5, description: '-5 (cyan) to 5 (red).' },
      unsaid: { type: 'number', minimum: 2, maximum: 9, description: 'How many.' },
      pixels: { type: 'number', minimum: 1, maximum: 30000, description: 'The width.' },
    });
    expect(p.said).toEqual({ type: 'number', description: 'Red, -100 to 100.' });
    expect(p.named).toEqual({ type: 'number', description: '-5 (cyan) to 5 (red).' });
    expect(p.unsaid).toMatchObject({ minimum: 2, maximum: 9 });
    expect(p.pixels).toEqual({ type: 'number', description: 'The width.' });
  });

  it('reads a range given for the field around a nested one', () => {
    const p = leanProps({
      gray: {
        type: 'object',
        description: 'The gray, -200 to 200 percent of each.',
        properties: { red: { type: 'number', minimum: -200, maximum: 200 } },
      },
    });
    expect(p.gray!.properties).toEqual({ red: { type: 'number' } });
  });

  it('gives a long list of values once', () => {
    const list = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
    const p = leanProps({
      from: { type: 'string', enum: list, description: 'Which.' },
      eye: { type: 'string', enum: list, description: 'Whose eye.' },
      side: { type: 'string', enum: ['a', 'b'], description: 'A side.' },
      other: { type: 'string', enum: ['a', 'b'], description: 'The other.' },
    });
    expect(p.from!.enum).toEqual(list);
    expect(p.eye).toEqual({
      type: 'string',
      description: 'Whose eye. One of the values of from.',
    });
    expect(p.other!.enum).toEqual(['a', 'b']);
  });

  it('drops a line that only lists the actions, never one that explains them', () => {
    const op = { op: { type: 'string', enum: ['add', 'set'], description: 'What to do.' } };
    expect(leanTool(tool(op, 'Does it.\nop: add, set.')).description).toBe('Does it.');
    const told = 'Does it.\nop:\n- add: One more.\n- set: Change one.';
    expect(leanTool(tool(op, told)).description).toBe(told);
  });

  it('names the few actions that don’t take a field when most do, and one action once', () => {
    const modes = ['all', 'none', 'box', 'color_range', 'subject', 'sky', 'object'];
    const p = leanProps({
      mode: { type: 'string', enum: modes },
      soft: { type: 'number', description: 'box, color_range, subject, sky, object: How soft.' },
      near: { type: 'number', description: 'color_range, sky: How near.' },
      label: { type: 'string', description: 'object: object, Photoshop: which one.' },
      each: { type: 'string', description: 'red, green, blue: one of them.' },
    });
    expect(p.soft!.description).toBe('every mode but all, none: How soft.');
    expect(p.near!.description).toBe('color_range, sky: How near.');
    expect(p.label!.description).toBe('object, Photoshop: which one.');
    expect(p.each!.description).toBe('red, green, blue: one of them.');
  });

  it('drops a nested field’s text that only repeats the range around it', () => {
    const n = (description: string) => ({ type: 'number', description });
    const inside = (description: string, properties: object) =>
      leanProps({ f: { type: 'object', description, properties } }).f!.properties;
    expect(
      inside('Hue shift of each color, -100 to 100.', { red: n('red, -100 to 100.') })
    ).toEqual({ red: { type: 'number' } });
    const several = '{amount 0-150, radius_px 0.5-3, detail 0-100}.';
    expect(
      inside(several, {
        amount: n('0-150.'),
        radius_px: n('0.5-3 px.'),
        detail: n('How fine, 0-100.'),
        masking: n('0-100.'),
      })
    ).toEqual({
      amount: { type: 'number' },
      radius_px: { type: 'number' },
      // It says more than its range; and nothing says which range is masking's.
      detail: n('How fine, 0-100.'),
      masking: n('0-100.'),
    });
    // Two ranges are two, also where they start alike or one has words in it.
    expect(inside('amount 0-150, detail 0-100.', { masking: n('0-100.') })).toEqual({
      masking: n('0-100.'),
    });
    expect(inside('-100 (dark) to 100 (light), or 0-50.', { a: n('0-50.') })).toEqual({
      a: n('0-50.'),
    });
    expect(inside('Each 0-100.', { a: n('0-50.'), b: n('Percent.') })).toEqual({
      a: n('0-50.'),
      b: n('Percent.'),
    });
  });

  it('gives what every key of an object takes once, where the words name the keys', () => {
    const ink = { type: 'object', properties: { cyan: { type: 'number' } } };
    const keys = ['reds', 'greens', 'blues', 'whites', 'blacks'];
    const properties = Object.fromEntries(keys.map((k) => [k, ink]));
    const p = leanProps({
      named: { type: 'object', description: `Families (${keys.join(', ')}).`, properties },
      unnamed: { type: 'object', description: 'Families.', properties },
    });
    expect(p.named).toEqual({
      type: 'object',
      description: 'Families (reds, greens, blues, whites, blacks).',
      additionalProperties: ink,
    });
    expect(p.unnamed!.properties).toEqual(properties);
  });

  it('changes nothing the second time, and never the tool it was given', () => {
    const given = tool({
      op: { type: 'string', enum: ['add'], description: 'What to do. One per call.' },
      at: {
        type: 'array',
        description: '[x, y] in pixels.',
        items: { type: 'number', description: 'x or y' },
      },
    });
    const before = structuredClone(given);
    const once = leanTool(given);
    expect(given).toEqual(before);
    expect(once).not.toEqual(before);
    expect(leanTool(once)).toEqual(once);
  });
});

describe('a guided field’s short line', () => {
  it('is never cut for the room the list of actions takes', () => {
    const v = verb('select');
    const served = servedProperties(v, { ...v.input.properties }) as Props;
    expect(served.invert!.description).toMatch(/: Invert the new shape before it .*\.$/);
  });
});

describe('withoutNames', () => {
  const gone = new Set(['fade_to', 'sky_file', 'color']);

  it('takes out the sentence or the clause that names what is gone', () => {
    expect(withoutNames('Fades down. fade_to names a side. Undoable.', gone)).toBe(
      'Fades down. Undoable.'
    );
    expect(withoutNames('- replace: sky names one; sky_file is any image.', gone)).toBe(
      '- replace: sky names one.'
    );
  });

  it('takes the field out of the example, and leaves ordinary words alone', () => {
    expect(withoutNames('Example: {"op":"replace","sky_file":"a.jpg"}', gone)).toBe(
      'Example: {"op":"replace"}'
    );
    expect(withoutNames('A flat color.', gone)).toBe('A flat color.');
  });

  it('keeps a text that would have nothing left', () => {
    expect(withoutNames('- fade: fade_to alone.', gone)).toBe('- fade: fade_to alone.');
  });
});

describe('the needs line', () => {
  it('says what an action can’t go without where its own words don’t', () => {
    const line = needsLine(verb('add_effect'), opsOf(verb('add_effect')))!;
    expect(line).toMatch(/^Needs: .+\.$/);
    expect(line).toMatch(/radius_px for gaussian_blur, .*median/);
    expect(line).toMatch(/length_px for motion_blur/);
    expect(needsLine(verb('add_adjustment'), ['curves', 'invert'])).toBe(
      'Needs: points or preset for curves.'
    );
  });

  it('says one that every action needs without naming them, and nothing where it is said', () => {
    const paint = verb('paint');
    expect(needsLine(paint, opsOf(paint))).toBe('Needs: points and size_px.');
    expect(needsLine(verb('crop'), opsOf(verb('crop')))).toBeUndefined();
  });

  it('names only the actions that are offered', () => {
    expect(needsLine(verb('add_effect'), ['motion_blur', 'vignette'])).toBe(
      'Needs: length_px for motion_blur.'
    );
  });

  it('stands before the example or the pointer to the guide', () => {
    for (const name of ['paint', 'add_effect']) {
      const lines = withNeeds(verb(name), opsOf(verb(name))).split('\n');
      expect(lines.at(-2), name).toMatch(/^Needs: /);
    }
  });
});

describe('the reason a field was dropped', () => {
  it('offers no value this editor can’t do', async () => {
    const args = { op: 'add', layer: 'Title', style: 'stroke', distance_px: 8 };
    const why = async (editor: 'photoshop' | 'gimp') => {
      const w = new Work(args);
      await correctRules(verb('layer_style'), 'add', NEEDS.layer_style, editor, w);
      return w.adjusted.join();
    };
    expect(await why('photoshop')).toContain('drop_shadow or inner_shadow');
    expect(await why('gimp')).toContain('only with style drop_shadow)');
  });
});

describe('a served list', () => {
  afterEach(() => {
    vi.doUnmock('@editmamei/edition.ts');
    vi.resetModules();
  });

  /** Names only an answer gives. */
  const ANSWERS = new Set(['adjusted', 'not_done', 'next_offset']);

  async function served(edition: 'dev' | 'community', editor: 'photoshop' | 'gimp' | 'photocraft') {
    vi.resetModules();
    vi.doMock('@editmamei/edition.ts', () => ({ EDITION: edition }));
    const { createVerbsModule } = await import('@editmamei/verbs/module.ts');
    const adapters = {
      photoshop: async () =>
        (await import('@editmamei/verbs/adapters/photoshop.ts')).photoshopAdapter,
      gimp: async () => (await import('@editmamei/verbs/adapters/gimp.ts')).gimpAdapter,
      photocraft: async () =>
        (await import('@editmamei/verbs/adapters/photocraft.ts')).photocraftAdapter,
    };
    const registered = new Map<string, ToolDefinition>();
    const host = {
      abi: 2,
      registerTools: (defs: ToolDefinition[]) => {
        for (const d of defs) registered.set(d.tool.name, d);
      },
      invokeTool: async () => ({ content: [] }),
      executeScript: async () => undefined,
      hasTool: (n: string) => registered.has(n),
    } as unknown as HostApi;
    createVerbsModule({ spec: () => undefined, adapters: [await adapters[editor]()] }).register(
      host
    );
    return [...registered.values()].map((d) => d.tool as ServedTool);
  }

  it.each([
    ['community', 'photoshop'],
    ['community', 'gimp'],
    ['community', 'photocraft'],
    ['dev', 'photoshop'],
    ['dev', 'gimp'],
    ['dev', 'photocraft'],
  ] as const)(
    'of the %s edition on %s names nothing it does not offer',
    async (edition, editor) => {
      const tools = await served(edition, editor);
      const known = new Set<string>([...tools.map((t) => t.name), ...ANSWERS]);
      const every = new Set<string>(CORE_VERBS.map((v) => v.name));
      const collect = (o: unknown, into: Set<string>): void => {
        if (Array.isArray(o)) {
          for (const v of o) typeof v === 'string' ? into.add(v) : collect(v, into);
          return;
        }
        if (!o || typeof o !== 'object') return;
        for (const [k, v] of Object.entries(o)) {
          if (k === 'properties') for (const f of Object.keys(v as object)) into.add(f);
          collect(v, into);
        }
      };
      for (const t of tools) collect(t.inputSchema, known);
      for (const v of CORE_VERBS) {
        collect(v.input, every);
        for (const o of v.ops) every.add(o.name);
      }
      const wrong: string[] = [];
      for (const t of tools) {
        const texts = [t.description ?? ''];
        const words = (o: unknown): void => {
          if (!o || typeof o !== 'object') return;
          for (const [k, v] of Object.entries(o)) {
            if (k === 'description' && typeof v === 'string') texts.push(v);
            else words(v);
          }
        };
        words(t.inputSchema);
        for (const word of texts.join('\n').match(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g) ?? []) {
          if (every.has(word) && !known.has(word)) wrong.push(`${t.name}: ${word}`);
        }
      }
      expect([...new Set(wrong)]).toEqual([]);
      for (const t of tools) {
        const example = /^Example: (\{.*\})$/m.exec(t.description ?? '')?.[1];
        const actions = actionsOf(t);
        if (!example || !actions) continue;
        const { [actions.field]: op } = JSON.parse(example) as Record<string, string>;
        if (op !== undefined) expect(actions.ops, t.name).toContain(op);
      }
      expect(tools.some((t) => actionsOf(t))).toBe(true);
    }
  );
});
