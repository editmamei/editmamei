/** Fields and values no editor here can do leave the list; one any of them can do stays. */
import { describe, expect, it } from 'vitest';
import { exportPhoto, layer, layerMask, select } from '@editmamei/verbs/families/core/spec.ts';
import { withLimits, withoutUnsupported } from '@editmamei/verbs/limits.ts';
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
      return b ? [b] : [];
    })
  );
const prop = (v: VerbSpec, field: string) =>
  (v.input.properties as Record<string, { enum?: unknown[]; description?: string }>)[field];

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
    expect(here(layerMask, photoshopAdapter)).toBe(layerMask);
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

describe('withLimits', () => {
  it('refuses a verb and op with no binding', () => {
    expect(() =>
      withLimits({ layer: {} }, { layer: { bend: { unsupportedFields: ['x'] } } })
    ).toThrow(/layer bend, which has no binding/);
  });
});
