/**
 * relight in PhotoCraft against a fake PhotoCraft: the verb's light in Relight's terms, a Relight
 * Smart Filter added then re-lit, a preview made in a copy that leaves the document as it was,
 * and what PhotoCraft's one-light Relight refuses.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { relightParams } from '@editmamei/verbs/families/scene/photocraft.ts';
import { VerbError } from '@editmamei/verbs/types.ts';
import { fakePhotoCraft } from '../fixtures/photocraft-fake.ts';

afterEach(() => setPhotoCraft(undefined));

const ctx = {
  doc: { editor: 'photocraft' as const, id: '0' },
  invoke: async (): Promise<never> => {
    throw new Error('no tools');
  },
  has: () => false,
};

function setup() {
  const fake = fakePhotoCraft({ layers: [{ name: 'Photo' }] });
  setPhotoCraft(fake.backend);
  const verb = (op: string, args: Record<string, unknown>) =>
    photocraftAdapter.bindings.relight![op]!.run({ op, ...args }, ctx);
  const photo = () => fake.state.layers.find((l) => l.name === 'Photo')!;
  return { fake, verb, photo };
}

async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof VerbError) return e.message;
    throw e;
  }
  return 'not refused';
}

describe('relight in Relight’s terms', () => {
  it('turns where the light sits into an angle and an elevation', () => {
    expect(relightParams({ lights: [{ from_left_pct: 100, height_pct: 50 }] }).angle).toBe(0);
    expect(relightParams({ lights: [{ from_left_pct: 0, height_pct: 50 }] }).angle).toBe(180);
    expect(relightParams({ lights: [{ from_left_pct: 50, height_pct: 100 }] }).angle).toBe(90);
    expect(relightParams({ lights: [{ from_left_pct: 50, height_pct: 0 }] }).angle).toBe(-90);
    expect(relightParams({ lights: [{ depth_pct: 0 }] }).elevation).toBe(80);
    expect(relightParams({ lights: [{ depth_pct: 100 }] }).elevation).toBe(5);
  });

  it('warms below daylight, cools above it, and keeps the defaults', () => {
    expect(relightParams({ lights: [{}] })).toEqual({
      angle: 90,
      elevation: 50,
      intensity: 19,
      ambient: 48,
      warmth: 0,
      softness: 40,
    });
    expect(relightParams({ lights: [{ color_kelvin: 2000 }] }).warmth).toBe(100);
    expect(relightParams({ lights: [{ color_kelvin: 10000 }] }).warmth).toBe(-100);
    expect(relightParams({ lights: [{ color_kelvin: 3200 }] }).warmth).toBeGreaterThan(30);
    expect(relightParams({ lights: [{}], original_light_pct: 100 }).ambient).toBe(60);
  });

  it('refuses a second light and a gel', () => {
    expect(() => relightParams({ lights: [{}, {}] })).toThrow(/one light and 2 were given/);
    expect(() => relightParams({ lights: [{ color: '#ff0000' }] })).toThrow(/no gel color/);
  });
});

describe('PhotoCraft relight', () => {
  it('adds a Relight Smart Filter, then re-lights it', async () => {
    const { verb, photo } = setup();
    const r = await verb('render', { layer: 'Photo', lights: [{ from_left_pct: 0 }] });
    expect(r.structuredContent).toMatchObject({ layer: 'Photo', filter_id: 1, added: true });
    expect(photo().smartFilters).toHaveLength(1);
    expect(photo().smartFilters![0]!).toMatchObject({
      command: 'filter.render.relight',
      params: { angle: 169, intensity: 19 },
    });
    const again = await verb('render', { layer: 'Photo', lights: [{ intensity_pct: 80 }] });
    expect(again.structuredContent).toMatchObject({ added: false });
    expect(photo().smartFilters).toHaveLength(1);
    expect(photo().smartFilters![0]!.params).toMatchObject({ intensity: 31, angle: 90 });
    await verb('render', { layer: 'Photo', lights: [{}], new_layer: true });
    expect(photo().smartFilters).toHaveLength(2);
  });

  it('previews in a copy and leaves the document as it was', async () => {
    const { fake, verb, photo } = setup();
    const docs = fake.state.documents.length;
    const r = await verb('preview', { layer: 'Photo', lights: [{ color_kelvin: 3200 }] });
    expect(r.content.some((c) => c.type === 'image')).toBe(true);
    expect(fake.state.documents.length).toBe(docs);
    expect(photo().smartFilters ?? []).toHaveLength(0);
  });

  it('lists the filter as relight and points its edits at relight', async () => {
    const { verb } = setup();
    await verb('render', { layer: 'Photo', lights: [{}] });
    const list = await photocraftAdapter.bindings.manage_filters!.list!.run(
      { op: 'list', layer: 'Photo' },
      ctx
    );
    expect(list.structuredContent).toMatchObject({ filters: [{ filter_id: 1, type: 'relight' }] });
    const msg = await refusal(
      photocraftAdapter.bindings.add_effect!.vignette!.run(
        { type: 'vignette', layer: 'Photo', edit: 1, amount: -20 },
        ctx
      )
    );
    expect(msg).toMatch(/relight op=render/);
  });

  it('refuses a render while something is selected', async () => {
    const { fake, verb } = setup();
    fake.state.hasSelection = true;
    expect(await refusal(verb('render', { lights: [{}] }))).toMatch(/select op=none/);
  });
});
