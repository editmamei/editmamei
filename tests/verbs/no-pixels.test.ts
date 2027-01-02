/**
 * smart_object convert, bake in_place and layer rasterize on an adjustment layer in Photoshop: it
 * has no pixels, so converted it is an empty smart object, and rasterizing it does nothing.
 */
import { describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { photoshopAdjust } from '@editmamei/verbs/families/adjust/photoshop.ts';
import { photoshopCore } from '@editmamei/verbs/families/core/photoshop.ts';
import { photoshopLayers } from '@editmamei/verbs/families/layers/photoshop.ts';
import type { BindContext, Binding } from '@editmamei/verbs/types.ts';

/** Photoshop's layerKind numbers. */
const KINDS: Record<string, number> = {
  Photo: 1,
  'Curves 1': 2,
  'Clarity 1': 2,
  Title: 3,
  'Color Fill 1': 9,
  Look: 7,
};
const NAMES = Object.keys(KINDS);

/** Photoshop with `selected` selected, the first of them the active layer. */
function photoshop(...selected: string[]) {
  const calls: string[] = [];
  const idOf = (name: string) => NAMES.indexOf(name) + 1;
  class ActionReference {
    id?: number;
    putIdentifier(_class: string, id: number) {
      this.id = id;
    }
    putProperty() {}
    putEnumerated() {}
  }
  const given: Record<string, unknown> = {
    app: { activeDocument: { activeLayer: { id: idOf(selected[0]!), name: selected[0] } } },
    ActionReference,
    charIDToTypeID: (s: string) => s,
    stringIDToTypeID: (s: string) => s,
    executeActionGet: (r: ActionReference) => ({
      hasKey: () => true,
      getInteger: () => KINDS[NAMES[r.id! - 1]!],
      getList: () => ({
        count: selected.length,
        getReference: (i: number) => ({ getIdentifier: () => idOf(selected[i]!) }),
      }),
    }),
  };
  const ctx: BindContext = {
    doc: undefined,
    has: () => true,
    invoke: async (tool, args): Promise<ToolResult> => {
      calls.push(tool);
      if (tool === 'ps_select_layer') selected.splice(0, selected.length, String(args.name));
      given.app = {
        activeDocument: { activeLayer: { id: idOf(selected[0]!), name: selected[0] } },
      };
      return { content: [], structuredContent: { visible: true } };
    },
    executeScript: async (body) =>
      new Function(...Object.keys(given), body)(...Object.values(given)),
  };
  return { ctx, calls };
}

const OPS: [string, Binding, string][] = [
  ['smart_object convert', photoshopLayers.smart_object!.convert!, 'ps_convert_to_smart_object'],
  ['bake in_place', photoshopAdjust.bake!.in_place!, 'ps_rasterize_layer'],
  ['layer rasterize', photoshopCore.layer!.rasterize!, 'ps_rasterize_layer'],
];

describe.each(OPS)('%s and a layer with no pixels', (_name, binding, tool) => {
  it.each(['Curves 1', 'Clarity 1'])('refuses %s, and edits nothing', async (layer) => {
    for (const named of [true, false]) {
      const { ctx, calls } = photoshop(named ? 'Photo' : layer);
      await expect(binding.run(named ? { layer } : {}, ctx)).rejects.toMatchObject({
        code: 'bad_input',
        message: expect.stringMatching(
          new RegExp(
            `^"${layer}" is an adjustment layer, .* name the .*layer in layer.*Nothing was changed\\.$`
          )
        ),
      });
      expect(calls).not.toContain(tool);
    }
  });

  it.each(['Photo', 'Title', 'Color Fill 1', 'Look'])('still takes %s', async (layer) => {
    const { ctx, calls } = photoshop('Curves 1');
    await binding.run({ layer }, ctx);
    expect(calls).toEqual(['ps_select_layer', tool]);
  });
});

it('a photo and its adjustment selected together still become one smart object', async () => {
  const both = photoshop('Curves 1', 'Photo');
  await OPS[0]![1].run({}, both.ctx);
  expect(both.calls).toEqual(['ps_convert_to_smart_object']);
  const neither = photoshop('Curves 1', 'Clarity 1');
  await expect(OPS[0]![1].run({}, neither.ctx)).rejects.toThrow('adjustment layer');
  // Rasterizing works on the active layer alone.
  const active = photoshop('Curves 1', 'Photo');
  await expect(OPS[2]![1].run({}, active.ctx)).rejects.toThrow('adjustment layer');
});
