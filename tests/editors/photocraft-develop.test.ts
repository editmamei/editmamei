/**
 * develop in PhotoCraft against a fake PhotoCraft: the verb's fields onto Camera Raw's
 * parameters and back, a layer's develop filter added and then merged, what PhotoCraft's
 * Camera Raw has no slider for, and how manage_filters names the filter.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { developParams, developRead } from '@editmamei/verbs/families/adjust/photocraft-develop.ts';
import { readFilter } from '@editmamei/verbs/families/adjust/photocraft-effects.ts';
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
  const verb = (name: string, op: string, args: Record<string, unknown>) =>
    photocraftAdapter.bindings[name]![op]!.run({ op, ...args }, ctx);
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

const SIZE = { width: 100, height: 80 };

describe('develop settings in Camera Raw terms', () => {
  it('maps plain sliders, groups, wheels and HSL', () => {
    const p = developParams(
      {
        temperature_shift: 25,
        clarity: 20,
        sharpening: { radius_px: 1.5, amount: 40 },
        grain: { frequency: 70 },
        color_grade: { shadow_hue: 220, global_luminance: -10, balance: 15 },
        hsl: { saturation: { green: 40, blue: -30 } },
      },
      { gradeShadows: { hue: 0, sat: 30 }, hslSat: [1, 2, 3, 4, 5, 6, 7, 8] }
    );
    expect(p).toEqual({
      temperature: 25,
      clarity: 20,
      sharpenRadius: 1.5,
      sharpenAmount: 40,
      grainRoughness: 70,
      gradeBalance: 15,
      gradeShadows: { hue: 220, sat: 30 },
      gradeGlobal: { lum: -10 },
      hslSat: [1, 2, 3, 40, 5, -30, 7, 8],
    });
  });

  it('reads parameters back as the verb’s fields, with defaults filled in', () => {
    const r = developRead({ temperature: 25, hslSat: [0, 0, 0, 40], gradeShadows: { hue: 220 } });
    expect(r.temperature_shift).toBe(25);
    expect(r.exposure).toBe(0);
    expect((r.sharpening as Record<string, number>).radius_px).toBe(1);
    expect((r.hsl as Record<string, Record<string, number>>).saturation!.green).toBe(40);
    expect((r.color_grade as Record<string, number>).shadow_hue).toBe(220);
    expect((r.color_grade as Record<string, number>).blending).toBe(50);
  });

  it('refuses what PhotoCraft’s Camera Raw has no slider for', () => {
    expect(() => developParams({ lens: { profile: true } }, {})).toThrow(/no lens corrections/);
    expect(() => developParams({ noise_reduction: { color_smoothness: 50 } }, {})).toThrow(
      /noise_reduction.color_smoothness/
    );
  });

  it('tells develop’s filter from the single-purpose Camera Raw filters', () => {
    expect(readFilter('filter.cameraRaw', { clarity: 30, encodingGamma: 'srgb' }, SIZE)).toEqual({
      type: 'clarity',
      settings: { clarity: 30 },
    });
    expect(readFilter('filter.cameraRaw', { grainAmount: 20 }, SIZE)?.type).toBe('grain');
    expect(readFilter('filter.cameraRaw', { vignetteAmount: -30 }, SIZE)?.type).toBe('vignette');
    const dev = readFilter('filter.cameraRaw', { vignetteAmount: -30, temperature: 10 }, SIZE);
    expect(dev?.type).toBe('develop');
    expect(dev?.settings.temperature_shift).toBe(10);
  });
});

describe('PhotoCraft develop', () => {
  it('adds a Camera Raw Smart Filter, then merges a second call into it', async () => {
    const { verb, photo } = setup();
    const r = await verb('develop', 'adjust_layer', { layer: 'Photo', temperature_shift: 25 });
    expect(r.structuredContent).toMatchObject({ layer: 'Photo' });
    expect(photo().smartFilters).toHaveLength(1);
    expect(photo().smartFilters![0]!.command).toBe('filter.cameraRaw');
    await verb('develop', 'adjust_layer', {
      layer: 'Photo',
      hsl: { saturation: { blue: -30 } },
    });
    expect(photo().smartFilters).toHaveLength(1);
    expect(photo().smartFilters![0]!.params).toMatchObject({
      temperature: 25,
      hslSat: [0, 0, 0, 0, 0, -30, 0, 0],
    });
    const read = await verb('develop', 'read_layer', { layer: 'Photo' });
    expect(read.structuredContent).toMatchObject({ settings: { temperature_shift: 25 } });
  });

  it('lists the filter as develop and points its edits at develop', async () => {
    const { verb } = setup();
    await verb('develop', 'adjust_layer', { layer: 'Photo', temperature_shift: 25, clarity: 5 });
    const list = await verb('manage_filters', 'list', { layer: 'Photo' });
    expect(list.structuredContent).toMatchObject({ filters: [{ filter_id: 1, type: 'develop' }] });
    const msg = await refusal(
      photocraftAdapter.bindings.add_effect!.vignette!.run(
        { type: 'vignette', layer: 'Photo', edit: 1, amount: -20 },
        ctx
      )
    );
    expect(msg).toMatch(/develop op=adjust_layer/);
  });

  it('refuses lens corrections', async () => {
    const { verb } = setup();
    expect(await refusal(verb('develop', 'adjust_layer', { layer: 'Photo', lens: {} }))).toMatch(
      /no lens corrections/
    );
  });
});
