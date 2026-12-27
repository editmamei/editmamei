/** Fields and values no editor here can do leave the list; one any of them can do stays. */
import { describe, expect, it } from 'vitest';
import { exportPhoto, layer, layerMask, select } from '@editmamei/verbs/families/core/spec.ts';
import { withLimits, withoutUnsupported, withRuled } from '@editmamei/verbs/limits.ts';
import { checkVerbArgs } from '@editmamei/verbs/check-args.ts';
import { CORE_VERBS } from '@editmamei/verbs/catalog.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { photoshopAdapter } from '@editmamei/verbs/adapters/photoshop.ts';
import { gimpAdapter } from '@editmamei/verbs/adapters/gimp.ts';
import { resolvePlaces } from '@editmamei/verbs/places.ts';
import type { EditorAdapter, VerbSpec } from '@editmamei/verbs/types.ts';

const here = (verb: VerbSpec, ...editors: EditorAdapter[]) =>
  withoutUnsupported(verb, (op) =>
    editors.flatMap((e) => {
      const b = e.bindings[verb.name]?.[op];
      return b ? [withRuled(b, verb.name, op, e.editor)] : [];
    })
  );
const prop = (v: VerbSpec, field: string) =>
  (v.input.properties as Record<string, { enum?: unknown[]; description?: string }>)[field];

interface Schema {
  type?: string | string[];
  enum?: unknown[];
  minimum?: number;
}
/** Values to try for a field; for a switch, both sides. */
function samples(s: Schema): unknown[] {
  if (s.enum) return [s.enum[0]];
  const type = Array.isArray(s.type) ? s.type[0] : s.type;
  if (type === 'boolean') return [true, false];
  if (type === 'number' || type === 'integer') return [Math.max(1, s.minimum ?? 1)];
  if (type === 'object') return [{}];
  return [type === 'array' ? [] : 'x'];
}

describe('withoutUnsupported', () => {
  it('leaves out a field only PhotoCraft’s absence of it decides', () => {
    expect(prop(here(exportPhoto, photocraftAdapter), 'png_compression')).toBeUndefined();
    expect(prop(here(exportPhoto, photocraftAdapter), 'quality')).toBeDefined();
    const both = here(exportPhoto, photocraftAdapter, photoshopAdapter);
    expect(prop(both, 'png_compression')).toEqual(prop(exportPhoto, 'png_compression'));
  });

  it('leaves out single values, and keeps them where another editor here takes them', () => {
    expect(prop(here(layer, photocraftAdapter), 'blend_mode')!.enum).not.toContain('grain_merge');
    expect(prop(here(layer, photocraftAdapter), 'blend_mode')!.enum).toContain('multiply');
    expect(prop(here(layer, photocraftAdapter, gimpAdapter), 'blend_mode')!.enum).toContain(
      'grain_merge'
    );
  });

  it('keeps a field another op still takes, off the op that lacks it', () => {
    const v = here(select, photocraftAdapter);
    expect(prop(v, 'sample_all_layers')).toBeDefined();
    const fields = (op: string) => v.ops.find((o) => o.name === op)!.fields;
    expect(fields('subject')).not.toContain('sample_all_layers');
    expect(fields('magic_wand')).toContain('sample_all_layers');
  });

  it('names the ops that are left in the field’s text, once', () => {
    const text = (verb: VerbSpec, field: string) =>
      prop(here(verb, photocraftAdapter), field)!.description!;
    expect(text(select, 'sample_all_layers')).toMatch(/^magic_wand: /);
    const paint = text(
      CORE_VERBS.find((v) => v.name === 'paint')!,
      'hardness'
    );
    expect(paint).toMatch(/ Not for pencil\.$/);
    const effect = CORE_VERBS.find((v) => v.name === 'add_effect')!;
    expect(text(effect, 'shadow_width')).toMatch(/^shadows_highlights: how far/);
  });

  it('leaves the verb as it is when nothing is lacking or no editor is here', () => {
    const crop = CORE_VERBS.find((v) => v.name === 'crop')!;
    expect(here(crop, photoshopAdapter)).toBe(crop);
    // One op lacks a value the others take: nothing to leave out.
    expect(here(layerMask, photoshopAdapter)).toStrictEqual(layerMask);
    expect(here(layerMask)).toBe(layerMask);
  });

  it.each([
    ['PhotoCraft', photocraftAdapter],
    ['Photoshop', photoshopAdapter],
    ['GIMP', gimpAdapter],
  ] as const)('%s alone: every example that is left still fits its verb', (_name, editor) => {
    for (const verb of CORE_VERBS) {
      const own = resolvePlaces(here(verb, editor), { places: new Set(['desktop'] as const) });
      for (const o of own.ops) {
        if (!editor.bindings[verb.name]?.[o.name] || !o.example) continue;
        expect(
          () => checkVerbArgs(own, o.name, o.example!),
          `${verb.name} ${o.name}: ${JSON.stringify(o.example)}`
        ).not.toThrow();
      }
    }
  });
});

describe('what an editor is said to lack', () => {
  const declared = [photoshopAdapter, gimpAdapter].flatMap((editor) =>
    Object.entries(editor.bindings).flatMap(([verb, ops]) =>
      Object.entries(ops ?? {}).flatMap(([op, b]) => [
        ...(b?.unsupportedFields ?? []).map((f) => [editor, verb, op, f, undefined] as const),
        ...Object.entries(b?.unsupportedValues ?? {}).flatMap(([f, vs]) =>
          vs.map((v) => [editor, verb, op, f, v] as const)
        ),
      ])
    )
  );
  /** What a field goes with. */
  const WITH: Record<string, Record<string, unknown>> = {
    screen_lpi: { color_mode: 'bitmap', method: 'halftone_screen' },
    screen_angle_degrees: { color_mode: 'bitmap', method: 'halftone_screen' },
    dot_shape: { color_mode: 'bitmap', method: 'halftone_screen' },
  };
  const cases = declared.map(
    ([editor, verb, op, field, value]) =>
      [`${editor.editor} ${verb} ${op} ${field}`, editor, verb, op, field, value] as const
  );
  it.each(cases)('%s is refused by it', async (_name, editor, verb, op, field, value) => {
    const spec = CORE_VERBS.find((v) => v.name === verb)!;
    const schema = (spec.input.properties as Record<string, Schema>)[field]!;
    const example = spec.ops.find((o) => o.name === op)!.example ?? {};
    const codes: unknown[] = [];
    for (const v of value === undefined ? samples(schema) : [value]) {
      try {
        await editor.bindings[verb]![op]!.run({ ...example, ...WITH[field], [field]: v }, {
          doc: { editor: editor.editor, id: '1' },
          invoke: async (tool: string) => {
            throw new Error(`reached ${tool}`);
          },
          has: () => true,
        } as never);
      } catch (e) {
        codes.push((e as { code?: string }).code);
      }
    }
    // A switch one side of which is refused has no use left.
    expect(codes).toContain('unsupported_field');
  });
});

describe('withLimits', () => {
  it('refuses a verb and op with no binding', () => {
    expect(() =>
      withLimits({ layer: {} }, { layer: { bend: { unsupportedFields: ['x'] } } })
    ).toThrow(/layer bend, which has no binding/);
  });
});
