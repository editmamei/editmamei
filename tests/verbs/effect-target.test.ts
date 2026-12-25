/**
 * Which layer an effect goes to in Photoshop. An adjustment layer has no pixels: a filter that
 * makes it a Smart Object leaves an empty one and loses the adjustment. The script runs here
 * against a small stand-in for Photoshop's layer stack.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { effectTargetScript, movedNote } from '@editmamei/verbs/adapters/photoshop-lib.ts';
import { photoshopAdjust } from '@editmamei/verbs/families/adjust/photoshop.ts';
import type { BindContext, Binding } from '@editmamei/verbs/types.ts';

type Args = Record<string, unknown>;

interface Layer {
  id: number;
  name: string;
  typename: 'ArtLayer' | 'LayerSet';
  kind: string;
  layerKind: number;
  visible: boolean;
  grouped: boolean;
  blendMode: string;
  opacity: number;
  fillOpacity: number;
  mask?: 'hasUserMask' | 'hasVectorMask';
  bounds: { as: () => number }[];
  layers: Layer[];
  parent?: { layers: Layer[]; typename?: string };
}

const W = 1000;
const H = 800;
const px = (n: number) => ({ as: () => n });
let nextId = 1;

function make(name: string, kind: string, layerKind: number, o: Partial<Layer> = {}): Layer {
  return {
    id: nextId++,
    name,
    typename: 'ArtLayer',
    kind,
    layerKind,
    visible: true,
    grouped: false,
    blendMode: 'NORMAL',
    opacity: 100,
    fillOpacity: 100,
    bounds: [px(0), px(0), px(W), px(H)],
    layers: [],
    ...o,
  };
}
const photo = (name: string, o: Partial<Layer> = {}) => make(name, 'NORMAL', 1, o);
const adjustment = (name: string, o: Partial<Layer> = {}) => make(name, 'CURVES', 2, o);
const small = { bounds: [px(10), px(10), px(60), px(60)] };
const empty = { bounds: [px(0), px(0), px(0), px(0)] };
const group = (name: string, layers: Layer[], o: Partial<Layer> = {}) =>
  make(name, 'GROUP', 7, { typename: 'LayerSet', blendMode: 'PASSTHROUGH', layers, ...o });

/** Reading `kind` throws, as Photoshop does for a Clarity and Dehaze layer. */
function clarity(name: string): Layer {
  const l = make(name, '', 2);
  Object.defineProperty(l, 'kind', {
    get() {
      throw new Error('Internal error');
    },
  });
  return l;
}

/** Run the script over `layers` (top first) with `active` selected. */
function pick(layers: Layer[], active: Layer, named = false) {
  const all = new Map<number, Layer>();
  const index = (ls: Layer[], parent: { layers: Layer[] }) => {
    for (const l of ls) {
      l.parent = parent;
      all.set(l.id, l);
      index(l.layers, l);
    }
  };
  const doc = {
    layers,
    activeLayer: active,
    mode: 'DocumentMode.RGB',
    width: px(W),
    height: px(H),
  };
  index(layers, doc);
  const events: string[] = [];
  class Ref {
    id = -1;
    putIdentifier(_c: string, id: number) {
      this.id = id;
    }
    putEnumerated() {}
  }
  class Desc {
    putReference() {}
    putBoolean() {}
  }
  const kindOf = (l: Layer) => {
    try {
      return l.kind;
    } catch {
      return 'LayerKind.CLARITYDEHAZE';
    }
  };
  // The script the engine sends to Photoshop, run with stand-ins for Photoshop's globals.
  const run = new Function(
    'app',
    '__kindOf',
    'LayerKind',
    'BlendMode',
    'ActionReference',
    'ActionDescriptor',
    'charIDToTypeID',
    'stringIDToTypeID',
    'executeActionGet',
    'executeAction',
    'DialogModes',
    effectTargetScript(named)
  );
  const result = run(
    { activeDocument: doc },
    kindOf,
    { NORMAL: 'NORMAL', SMARTOBJECT: 'SMARTOBJECT' },
    { NORMAL: 'NORMAL', PASSTHROUGH: 'PASSTHROUGH' },
    Ref,
    Desc,
    (s: string) => s,
    (s: string) => s,
    (r: Ref) => ({
      getInteger: () => all.get(r.id)!.layerKind,
      hasKey: (key: string) => all.get(r.id)!.mask === key,
      getBoolean: () => true,
    }),
    (event: string) => events.push(event),
    { NO: 'NO' }
  ) as Args;
  return { result, active: doc.activeLayer.name, events };
}

describe('the layer an effect goes to in Photoshop', () => {
  it('leaves a layer with pixels selected, and targets its pixels', () => {
    const p = photo('Photo');
    const r = pick([adjustment('Curves'), p], p);
    expect(r).toEqual({ result: { pixels: true }, active: 'Photo', events: ['slct'] });
  });

  it('uses the photo below a selected adjustment layer', () => {
    const a = adjustment('Vibrance');
    const r = pick([a, adjustment('Curves'), photo('Photo')], a);
    expect(r.result).toEqual({ from: 'Vibrance', layer: 'Photo' });
    expect(r.active).toBe('Photo');
    expect(r.events).toEqual(['slct']);
  });

  it('works from a Clarity layer, whose kind Photoshop cannot read', () => {
    const a = clarity('Clarity');
    const r = pick([a, clarity('Second'), photo('Photo')], a);
    expect(r.result).toEqual({ from: 'Clarity', layer: 'Photo' });
  });

  it('reports an adjustment layer the call named, and selects nothing else', () => {
    const a = adjustment('Curves');
    const r = pick([a, photo('Photo')], a, true);
    expect(r).toEqual({ result: { adjustment: 'Curves' }, active: 'Curves', events: [] });
  });

  it('never uses a hidden, empty or non-picture layer, or one above', () => {
    const a = adjustment('Curves');
    const r = pick(
      [
        photo('Above'),
        a,
        photo('Hidden', { visible: false }),
        photo('Empty', empty),
        make('Title', 'TEXT', 3),
        group('Off', [photo('Inside')], { visible: false }),
        photo('Photo'),
      ],
      a
    );
    expect(r.result).toEqual({ from: 'Curves', layer: 'Photo' });
  });

  it('finds the photo when the adjustment is inside a group', () => {
    const a = adjustment('Curves');
    const r = pick([photo('Above'), group('Look', [a]), photo('Photo')], a);
    expect(r.active).toBe('Photo');
  });

  it('uses the layer the adjustment is clipped to, however small', () => {
    const a = adjustment('Curves', { grouped: true });
    const between = adjustment('Levels', { grouped: true });
    const r = pick([a, between, photo('Cut-out', small), photo('Photo')], a);
    expect(r.active).toBe('Cut-out');
  });

  it('does not reach past a clip base that has no pixels', () => {
    const a = adjustment('Curves', { grouped: true });
    const r = pick([a, make('Title', 'TEXT', 3), photo('Photo')], a);
    expect(r.result).toEqual({ adjustment: 'Curves', candidates: [] });
    expect(r.active).toBe('Curves');
  });

  it('asks which layer when a part or a blended layer lies over the photo', () => {
    const under98 = { bounds: [px(0), px(0), px(979), px(H)] };
    for (const over of [
      photo('Heal', small),
      photo('Nearly', under98),
      photo('Glow', { blendMode: 'SCREEN' }),
      photo('Faint', { opacity: 40 }),
      photo('Thin', { fillOpacity: 10 }),
      photo('Blurred background', { mask: 'hasUserMask' }),
      photo('Shaped', { mask: 'hasVectorMask' }),
      photo('Clipped', { grouped: true }),
    ]) {
      const a = adjustment('Curves');
      const r = pick([a, over, photo('Photo')], a);
      expect(r.result).toEqual({ adjustment: 'Curves', candidates: [over.name, 'Photo'] });
      expect(r.active).toBe('Curves');
      expect(r.events).toEqual([]);
    }
  });

  it('asks which layer when the picture is in a blended or masked group', () => {
    for (const o of [{ blendMode: 'SCREEN' }, { opacity: 50 }, { mask: 'hasUserMask' as const }]) {
      const a = adjustment('Curves');
      const r = pick([a, group('Glow', [photo('Copy')], o), photo('Photo')], a);
      expect(r.result).toEqual({ adjustment: 'Curves', candidates: ['Copy', 'Photo'] });
    }
  });

  it('uses the nearest full picture, a converted one or one in a plain group too', () => {
    const smart = make('Retouched', 'SMARTOBJECT', 5, {
      bounds: [px(0), px(0), px(980), px(H)],
    });
    for (const top of [smart, group('Retouch', [smart])]) {
      const a = adjustment('Curves');
      expect(pick([a, top, photo('Photo')], a).active).toBe('Retouched');
    }
  });

  it('does not use a clip base inside a hidden group', () => {
    const a = adjustment('Curves', { grouped: true });
    const off = group('Off', [a, photo('Cut-out')], { visible: false });
    expect(pick([off, photo('Photo')], a).result).toEqual({
      adjustment: 'Curves',
      candidates: [],
    });
  });

  it('works from an adjustment layer that is itself hidden', () => {
    const a = adjustment('Curves', { visible: false });
    expect(pick([a, photo('Photo')], a).active).toBe('Photo');
  });

  it('uses the only picture below, even one that does not fill the canvas', () => {
    const a = adjustment('Curves');
    expect(pick([a, photo('Logo', small)], a).active).toBe('Logo');
  });
});

/** Bindings with every script answered by `answer`; the calls they make are recorded. */
function harness(answer: Args, layer = 'Photo') {
  const calls: string[] = [];
  const ctx: BindContext = {
    doc: { editor: 'photoshop', id: '1' },
    has: () => true,
    invoke: async (tool): Promise<ToolResult> => {
      calls.push(tool);
      // ps_merge names its layer in a key of its own.
      const key = tool === 'ps_merge' ? 'result_layer_name' : 'target_layer_name';
      return { content: [], structuredContent: { [key]: layer } };
    },
    executeScript: async () => {
      calls.push('script');
      return answer;
    },
  };
  return { calls, ctx };
}

const EFFECTS: [string, Binding, Args][] = [
  ['sharpen', photoshopAdjust.add_effect!.sharpen!, { type: 'sharpen', amount: 40, radius_px: 1 }],
  ['vignette', photoshopAdjust.add_effect!.vignette!, { type: 'vignette', amount: 30 }],
  [
    'shadows_highlights',
    photoshopAdjust.add_effect!.shadows_highlights!,
    { type: 'shadows_highlights', shadows: 30 },
  ],
  ['equalize', photoshopAdjust.add_effect!.equalize!, { type: 'equalize' }],
  [
    'color_lookup',
    photoshopAdjust.add_effect!.color_lookup!,
    { type: 'color_lookup', lut: 'Example.cube' },
  ],
  ['adjust_layer', photoshopAdjust.develop!.adjust_layer!, { op: 'adjust_layer', exposure: 0.2 }],
];

describe.each(EFFECTS)('%s and an adjustment layer', (_name, binding, args) => {
  it('refuses before anything is edited when no single photo layer is meant', async () => {
    const { calls, ctx } = harness({ adjustment: 'Curves', candidates: ['Heal', 'Photo'] });
    await expect(binding.run(args, ctx)).rejects.toMatchObject({
      code: 'bad_input',
      message: expect.stringContaining('"Heal", "Photo"'),
    });
    expect(calls).toEqual(['script']);
  });

  it('says when it went to the photo below the selected layer', async () => {
    const { ctx } = harness({ from: 'Curves', layer: 'Photo' });
    const r = await binding.run(args, ctx);
    expect((r.structuredContent as Args).note).toContain('"Curves", is an adjustment layer');
    expect((r.structuredContent as Args).note).toContain('"Photo"');
  });

  it('adds no note on a layer with pixels', async () => {
    const { ctx } = harness({ pixels: true });
    const r = await binding.run(args, ctx);
    expect(r.structuredContent).not.toHaveProperty('note');
  });
});

describe('the note about where an effect went', () => {
  it('uses the name the layer has after the edit', () => {
    const { note } = movedNote({ from: 'Curves', layer: 'Background' }, 'Layer 0');
    expect(note).toContain('went on "Layer 0" below it');
    expect(note).toContain('"Layer 0" is now the selected layer');
    expect(note).not.toContain('Background');
  });

  it.each([
    ['gaussian_blur', { type: 'gaussian_blur', radius_px: 3 }],
    ['equalize', { type: 'equalize' }],
    ['color_lookup', { type: 'color_lookup', lut: 'Example.cube' }],
  ])('%s on a copy says the copy is selected, not the photo', async (type, args) => {
    const { ctx } = harness({ from: 'Curves', layer: 'Photo' }, 'Photo copy');
    const r = await photoshopAdjust.add_effect![type]!.run({ ...args, on_copy: true }, ctx);
    const note = (r.structuredContent as Args).note;
    expect(note).toContain('went on a copy of "Photo"');
    expect(note).toContain('"Photo copy" is now the selected layer');
  });
});

it('no verb script reads a layer kind the way that throws on a Clarity layer', () => {
  const root = fileURLToPath(new URL('../../src/verbs', import.meta.url));
  const bad = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts'))
    .filter((f) => /\.kind\)?\s*[!=]==?\s*'?LayerKind/.test(readFileSync(join(root, f), 'utf8')));
  expect(bad).toEqual([]);
});

it('names the photo layer as the way out when an adjustment layer was named', async () => {
  const { calls, ctx } = harness({ adjustment: 'Curves' });
  await expect(
    photoshopAdjust.add_effect!.vignette!.run({ type: 'vignette', layer: 'Curves' }, ctx)
  ).rejects.toMatchObject({
    code: 'bad_input',
    message: expect.stringContaining('name the photo layer in layer'),
  });
  expect(calls).toEqual(['ps_select_layer', 'script']);
});
