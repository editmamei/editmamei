/**
 * Where an edit lands in PhotoCraft against a fake PhotoCraft: on the layer that shows, on that
 * layer alone, and on the active one when another has its name.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { VerbError } from '@editmamei/verbs/types.ts';
import { fakePhotoCraft, type FakeLayer, type FakeLayerSeed } from '../fixtures/photocraft-fake.ts';

afterEach(() => setPhotoCraft(undefined));

const ctx = {
  doc: { editor: 'photocraft' as const, id: '0' },
  invoke: async (): Promise<never> => {
    throw new Error('no tools');
  },
  has: () => false,
};

function setup(layers: FakeLayerSeed[] = [], more: Parameters<typeof fakePhotoCraft>[0] = {}) {
  const { state, backend } = fakePhotoCraft({ layers, ...more });
  setPhotoCraft(backend);
  const run = (verb: string, op: string, args: Record<string, unknown> = {}) =>
    photocraftAdapter.bindings[verb]![op]!.run({ op, ...args }, ctx);
  const add = (args: Record<string, unknown> = {}) =>
    run('add_adjustment', 'invert', { type: 'invert', ...args });
  /** The layers top first, those that are clipped marked. */
  const names = (list: FakeLayer[] = state.layers) =>
    list.map((l) => (l.clipped ? '^' : '') + l.name);
  const activeName = () => state.layers.find((l) => l.id === state.activeLayer)?.name;
  return { state, run, add, names, activeName };
}

const text = (r: { content: unknown[] }) => (r.content[0] as { text: string }).text;

describe('an adjustment for a named layer', () => {
  it('is clipped to that layer, over the edits it has, and says it is on it alone', async () => {
    const { add, names } = setup([{ name: 'Logo' }, { name: 'Sky' }]);
    await add({ layer: 'Sky', name: 'one' });
    const r = await add({ layer: 'Sky', name: 'two' });
    expect(names()).toEqual(['Logo', '^two', '^one', 'Sky', 'Background']);
    expect(r.structuredContent).toMatchObject({ adjusts_only: 'Sky' });
    expect(text(r)).toContain('on "Sky" alone');
  });

  it('is not clipped on the bottom layer, where it changes nothing else', async () => {
    const { add, names } = setup([{ name: 'Logo' }]);
    const r = await add({ layer: 'Background', name: 'one' });
    expect(names()).toEqual(['Logo', 'one', 'Background']);
    expect(r.structuredContent).toMatchObject({ adjusts_only: 'Background' });
  });

  it('says what else it changes on a layer that is clipped itself', async () => {
    const { add, names } = setup([
      { name: 'Second', clipped: true },
      { name: 'First', clipped: true },
      { name: 'Base' },
    ]);
    const r = await add({ layer: 'First', name: 'one' });
    expect(names()).toEqual(['^Second', '^one', '^First', 'Base', 'Background']);
    expect(r.structuredContent).toMatchObject({ adjusts: ['First', 'Base'] });
    expect(r.structuredContent).not.toHaveProperty('adjusts_only');
    expect(text(r)).toContain('"Base"');
  });

  it.each([
    ['Sky', [{ name: 'Logo', clipped: true }, { name: 'Sky' }], ['^Logo', '^one', 'Sky']],
    ['Background', [{ name: 'Logo', clipped: true }], ['^Logo', '^one']],
  ])('leaves a picture clipped to %s as it is', async (layer, layers, above) => {
    const { add, names } = setup(layers);
    const r = await add({ layer, name: 'one' });
    expect(names()).toEqual([...above, 'Background']);
    expect(r.structuredContent).toMatchObject({ adjusts_only: layer });
  });

  it('to be clipped to the bottom layer is not clipped to an adjustment of it', async () => {
    const { add, names } = setup([{ name: 'one', adjustment: 'curves' }]);
    await add({ layer: 'Background', name: 'two', clip_to_below: true });
    expect(names()).toEqual(['one', '^two', 'Background']);
  });

  it('with clip_to_below false on a clipped layer goes over its clipping group', async () => {
    const { add, names } = setup([
      { name: 'Second', clipped: true },
      { name: 'First', clipped: true },
      { name: 'Base' },
    ]);
    await add({ layer: 'First', name: 'all', clip_to_below: false });
    expect(names()).toEqual(['all', '^Second', '^First', 'Base', 'Background']);
  });

  it('with clip_to_below false changes everything below, over the clipped edits', async () => {
    const { add, names } = setup([{ name: 'Logo' }, { name: 'Sky' }]);
    await add({ layer: 'Sky', name: 'one' });
    const r = await add({ layer: 'Sky', name: 'all', clip_to_below: false });
    expect(names()).toEqual(['Logo', 'all', '^one', 'Sky', 'Background']);
    expect(r.structuredContent).not.toHaveProperty('adjusts_only');
    expect(r.structuredContent).not.toHaveProperty('adjusts');
  });

  it('goes on the retouch copy that covers the layer', async () => {
    const { add, names } = setup([{ name: 'Sky (retouch)' }, { name: 'Sky' }]);
    const r = await add({ layer: 'Sky', name: 'one' });
    expect(names()).toEqual(['^one', 'Sky (retouch)', 'Sky', 'Background']);
    expect(r.structuredContent).toMatchObject({ adjusts_only: 'Sky (retouch)' });
  });
});

describe('a fill layer over a named layer', () => {
  const color = { op: 'color_layer', color: '#ff0000', name: 'Red' };
  it('goes over the layer’s clipped edits, and changes no more than it covers', async () => {
    const { run, names } = setup([
      { name: 'Logo' },
      { name: 'a', adjustment: 'curves', clipped: true },
      { name: 'Sky' },
    ]);
    await run('fill', 'color_layer', { ...color, layer: 'Sky' });
    expect(names()).toEqual(['Logo', 'Red', '^a', 'Sky', 'Background']);
  });

  it('goes above a group, not into it', async () => {
    const { run, names } = setup([{ name: 'Logo' }, { name: 'G', children: [{ name: 'Sky' }] }]);
    await run('fill', 'color_layer', { ...color, layer: 'G' });
    expect(names()).toEqual(['Logo', 'Red', 'G', 'Background']);
  });
});

describe('an adjustment with no mask', () => {
  it('has none deleted, and the answer says so', async () => {
    const { run } = setup([
      { name: 'dark', adjustment: 'curves' },
      { name: 'Cut', hasMask: true },
    ]);
    const none = await run('layer_mask', 'delete', { layer: 'dark' });
    expect(none.structuredContent).toMatchObject({ layer: 'dark', deleted: false });
    const had = await run('layer_mask', 'delete', { layer: 'Cut' });
    expect(had.structuredContent).toMatchObject({ layer: 'Cut', deleted: true });
  });
});

describe('one repair after another', () => {
  const region = { x: 10, y: 10, width: 20, height: 20 };
  const heal = { points: [[20, 20]], offset_px: [0, -10], size_px: 8 };
  it('goes on one copy of the photo, whatever the first repair was', async () => {
    const { run, names } = setup();
    const first = await run('retouch', 'fill', { region });
    expect(first.structuredContent).toMatchObject({ layer: 'Background (retouch)' });
    for (const layer of [undefined, 'Background', 'Background (retouch)']) {
      const r = await run('retouch', 'heal', { ...heal, ...(layer ? { layer } : {}) });
      expect(r.structuredContent).toMatchObject({ layer: 'Background (retouch)' });
    }
    expect(names()).toEqual(['Background (retouch)', 'Background']);
  });

  it('is of the photo after a fill on a layer of its own, not of the patch', async () => {
    const { run, activeName } = setup();
    const r = await run('retouch', 'fill', { region, opacity: 60 });
    expect(r.structuredContent).toMatchObject({ layer: 'Retouch (Background)' });
    expect(activeName()).toBe('Background');
    const next = await run('retouch', 'heal', heal);
    expect(next.structuredContent).toMatchObject({ layer: 'Background (retouch)' });
  });
});

describe('paint on a layer that a retouch copy covers', () => {
  it('works from the copy, unless told to paint the layer itself', async () => {
    const stroke = { tool: 'brush', points: [[5, 5]], size_px: 9, color: '#ff0000' };
    for (const in_place of [false, true]) {
      const { run, names, state } = setup([{ name: 'Sky (retouch)' }, { name: 'Sky' }]);
      await run('paint', 'brush', { ...stroke, layer: 'Sky', in_place });
      const covered = names().indexOf('Sky (retouch)');
      // A painted copy goes right above the layer it is of.
      if (in_place) expect(names()).toEqual(['Sky (retouch)', 'Sky', 'Background']);
      else expect(state.layers.length - 3).toBe(covered);
    }
  });
});

describe('two layers with one name', () => {
  // The lower one is active: what a call that names no layer works on.
  const twins = () => {
    const s = setup([{ name: 'Photo' }, { name: 'Photo' }]);
    const [upper, lower] = s.state.layers;
    s.state.activeLayer = lower!.id;
    s.state.selectedLayers = [lower!.id];
    return { ...s, upper: upper!, lower: lower! };
  };
  it.each([
    ['develop', 'adjust_layer', { temperature_shift: 25 }],
    ['relight', 'render', { lights: [{}] }],
    ['add_adjustment', 'clarity', { type: 'clarity', clarity: 20 }],
  ])('%s changes the active one', async (verb, op, args) => {
    const { run, upper, lower } = twins();
    await run(verb, op, args);
    expect(lower.smartFilters).toHaveLength(1);
    expect(upper.smartFilters ?? []).toHaveLength(0);
  });
});

describe('clarity on a layer whose live effects are kept to a selection', () => {
  it('is refused, for the whole layer too', async () => {
    const { run, state } = setup([{ name: 'Photo' }], { hasSelection: true });
    const clarity = (more: object = {}) =>
      run('add_adjustment', 'clarity', { type: 'clarity', layer: 'Photo', clarity: 20, ...more });
    expect((await clarity()).structuredContent).toMatchObject({ masked: true });
    await expect(clarity({ mask_from_selection: false })).rejects.toThrow(/Bake them first/);
    await expect(clarity()).rejects.toBeInstanceOf(VerbError);
    expect(state.layers[0]!.smartFilters).toHaveLength(1);
  });

  it('leaves the edit before it to be undone', async () => {
    const { run, state } = setup([{ name: 'Photo' }], { hasSelection: true });
    const clarity = { type: 'clarity', layer: 'Photo', clarity: 20 };
    const start = state.current;
    await run('add_adjustment', 'clarity', clarity);
    const after = state.current;
    await expect(run('add_adjustment', 'clarity', clarity)).rejects.toThrow(/Bake them first/);
    expect(state.current).toBe(after);
    await run('history', 'undo');
    expect(state.current).toBe(start);
  });
});

describe('a second live effect on a layer, whose live effects share one mask', () => {
  const blur = { type: 'gaussian_blur', radius_px: 4, layer: 'Photo' };
  // add_effect's op is its type, so its binding takes no op field.
  const soften = (more: object = {}) =>
    photocraftAdapter.bindings.add_effect!.gaussian_blur!.run({ ...blur, ...more }, ctx);
  const effects = {
    add_effect: (_run: ReturnType<typeof setup>['run']) => soften(),
    clarity: (run: ReturnType<typeof setup>['run'], more: object = {}) =>
      run('add_adjustment', 'clarity', { type: 'clarity', layer: 'Photo', clarity: 20, ...more }),
  };

  it.each([
    ['add_effect', /pass on_copy=true/],
    ['clarity', /put clarity on the whole layer \(mask_from_selection false/],
  ] as const)(
    '%s is refused with a selection when the effects there have no mask',
    async (name, way) => {
      const { run, state } = setup([{ name: 'Photo' }]);
      await soften();
      state.hasSelection = true;
      const at = state.current;
      await expect(effects[name](run)).rejects.toThrow(way);
      expect(state.current).toBe(at);
      expect(state.layers[0]!.smartFilters).toHaveLength(1);
    }
  );

  it.each(['add_effect', 'clarity'] as const)(
    '%s is refused when the effects there already have a mask',
    async (name) => {
      const { run, state } = setup([{ name: 'Photo' }], { hasSelection: true });
      await soften();
      await expect(effects[name](run)).rejects.toThrow(/kept to an earlier selection.*Bake them/);
      expect(state.layers[0]!.smartFilters).toHaveLength(1);
    }
  );

  it.each(['add_effect', 'clarity'] as const)(
    '%s goes through where neither has a mask',
    async (name) => {
      const { run, state } = setup([{ name: 'Photo' }]);
      await soften();
      await effects[name](run);
      expect(state.layers[0]!.smartFilters).toHaveLength(2);
    }
  );

  it.each(['add_effect', 'clarity'] as const)(
    '%s goes through as the first, kept to the selection',
    async (name) => {
      const { run, state } = setup([{ name: 'Photo' }], { hasSelection: true });
      await effects[name](run);
      expect(state.layers[0]!.smartFilters).toHaveLength(1);
      expect(state.layers[0]!.filterMask).toBe(true);
    }
  );

  it('develop is refused where the effects there have a mask, and goes through where not', async () => {
    const develop = (run: ReturnType<typeof setup>['run']) =>
      run('develop', 'adjust_layer', { op: 'adjust_layer', layer: 'Photo', exposure: 1 });
    const kept = setup([{ name: 'Photo' }], { hasSelection: true });
    await soften();
    kept.state.hasSelection = false;
    await expect(develop(kept.run)).rejects.toThrow(/so develop would be kept/);
    expect(kept.state.layers[0]!.smartFilters).toHaveLength(1);
    const whole = setup([{ name: 'Photo' }]);
    await soften();
    await develop(whole.run);
    expect(whole.state.layers[0]!.smartFilters).toHaveLength(2);
  });

  it('on_copy goes through, as the copy bakes it', async () => {
    const { run, state } = setup([{ name: 'Photo' }]);
    await soften();
    state.hasSelection = true;
    const layers = state.layers.length;
    await soften({ on_copy: true });
    expect(state.layers).toHaveLength(layers + 1);
  });
});
