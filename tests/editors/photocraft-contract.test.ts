/**
 * PhotoCraft's binding contract. Its bindings run PhotoCraft directly (no tool schema to check
 * against, see contract.test.ts), so the check is against PhotoCraft itself: every op's example,
 * run through PhotoCraft's binding, may send only command ids the saved catalogue lists
 * (tests/fixtures/photocraft/commands.json, from scripts/photocraft-commands.ts) with only the
 * parameter names each one documents. A renamed command or parameter in a new PhotoCraft fails
 * here once the catalogue is refreshed, not in someone's window.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { CORE_VERBS } from '@editmamei/verbs/catalog.ts';
import { checkVerbArgs } from '@editmamei/verbs/check-args.ts';
import { isDirect, VerbError } from '@editmamei/verbs/types.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { PINNED_COMMANDS } from '@editmamei/backends/photocraft/backend.ts';
import { CATALOGUE, fakePhotoCraft, type FakeOptions } from '../fixtures/photocraft-fake.ts';
import { setRawMachine } from '@editmamei/verbs/raw-develop.ts';
import { setPathPlatformForTests } from '@editmamei/utils/local-path.ts';
import { resolvePlaces } from '@editmamei/verbs/places.ts';

// What raw developers this machine has must not change the result.
setRawMachine(() => ({
  discover: { platform: 'linux', env: {}, isFile: () => false, readDir: () => [] },
  libraw: undefined,
}));
afterAll(() => setRawMachine(undefined));

// The examples' file paths are Windows paths (C:/...): check them by Windows rules on any host.
setPathPlatformForTests('win32');
afterAll(() => setPathPlatformForTests(undefined));

/**
 * Examples that can't finish against the fake, each for a stated reason. A new one fails until it
 * is looked at and listed here.
 */
const EXPECTED_THROWS = new Set([
  // The example's region lies outside the stand-in's 100 x 80 document.
  'preview default',
  // The examples set options PhotoCraft refuses rather than drops (save, color_profile).
  'close_photo default',
  'export_photo default',
  // The local AI reads a composite the fake doesn't write (and needs its models).
  'select object',
  'select named_object',
  'find_objects default',
  'read_scene default',
  // No raw developer on the stand-in machine (and no raw file at the example's path).
  'develop open_raw',
  // The example names a LUT Photoshop lists; PhotoCraft has its own looks.
  'add_adjustment color_lookup',
  // The example sets a vector mask; PhotoCraft's masks here are pixel masks.
  'layer_mask set',
  // The example's region is larger than the fake's 100x80 image.
  'crop default',
  // The example's regions lie outside the fake's 100x80 image.
  'compare regions',
  // The example names a LUT Photoshop lists; PhotoCraft has its own looks.
  'add_effect color_lookup',
  // The example bakes the Background, a pixel layer with nothing live on it in PhotoCraft.
  'bake in_place',
  // No mask file at the example's path (tests/editors/photocraft-mask-file.test.ts runs real ones).
  'saved_selection import',
]);

/** The document the examples work on: the layers they name. */
const LAYERS: FakeOptions['layers'] = [
  { name: 'Logo' },
  { name: 'Title' },
  { name: 'Badge', hasMask: true },
  { name: 'Dodge', hasMask: true },
  { name: 'Vibrance 1', adjustment: 'vibrance' },
  { name: 'Curves 1', adjustment: 'curves', hasMask: true },
  { name: 'Sky edits', children: [{ name: 'Sky' }] },
  { name: 'Photo' },
  { name: 'Poster' },
  { name: 'Portrait', smart: true },
  { name: 'Summer Sale', kind: 'Type' },
  { name: 'Pasted person' },
];

/** What an example needs beyond that document. */
const SETUP: Record<string, FakeOptions> = {
  ...Object.fromEntries(
    [
      'feather',
      'expand',
      'contract',
      'border',
      'smooth',
      'harden',
      'grow',
      'similar',
      'refine_edge',
      'transform',
    ].map((op) => [`modify_selection ${op}`, { hasSelection: true }])
  ),
  'saved_selection save': { hasSelection: true },
  'path from_selection': { hasSelection: true },
  ...Object.fromEntries(
    ['to_selection', 'stroke', 'fill', 'clip', 'delete'].map((op) => [
      `path ${op}`,
      { paths: ['Subject outline', 'Arc'] },
    ])
  ),
  'saved_selection load': { savedSelections: ['Sky'] },
  'saved_selection duplicate': { savedSelections: ['Sky'] },
  'saved_selection delete': { savedSelections: ['Sky'] },
  'select invert': { hasSelection: true },
  'smart_object copy': {
    layers: LAYERS!.map((l) => (l.name === 'Logo' ? { ...l, smart: true } : l)),
  },
  'layer copy_selection': { hasSelection: true },
  'layer_mask create': {
    hasSelection: true,
    layers: LAYERS!.map((l) => (l.name === 'Curves 1' ? { ...l, hasMask: false } : l)),
  },
};

type Call = [verb: string, op: string, args: Record<string, unknown>];

/** Calls an example needs made first: undo needs an edit to undo, redo an undo. */
const FILTERED: Call[] = [['add_effect', 'gaussian_blur', { type: 'gaussian_blur', radius_px: 2 }]];

const BEFORE: Record<string, Call[]> = {
  'manage_filters show': FILTERED,
  'manage_filters hide': FILTERED,
  'manage_filters remove': FILTERED,
  'manage_filters set_blend': FILTERED,
  'layer_style set': [['layer_style', 'add', { op: 'add', layer: 'Title', style: 'drop_shadow' }]],
  'layer_style remove': [['layer_style', 'add', { op: 'add', layer: 'Title', style: 'stroke' }]],
  'history undo': [['layer', 'create', { op: 'create', name: 'A' }]],
  'history redo': [
    ['layer', 'create', { op: 'create', name: 'A' }],
    ['history', 'undo', { op: 'undo' }],
  ],
};

const CTX = {
  doc: { editor: 'photocraft' as const, id: '0' },
  invoke: async (tool: string): Promise<never> => {
    throw new Error(`a direct binding called the tool ${tool}`);
  },
  has: () => false,
};

async function call([verbName, op, args]: Call): Promise<void> {
  const verb = CORE_VERBS.find((v) => v.name === verbName)!;
  await photocraftAdapter.bindings[verbName]![op]!.run(checkVerbArgs(verb, op, args), CTX);
}

/** Parameters a command takes that its documentation names in prose, not as "name": keys. */
const PROSE_PARAMS: Record<string, string[]> = {
  // "stops"?, "transparency"?, "scale"?, "offset"?, "dither"? (as gradient.fill.set)
  'layer.newFillLayer.gradient': ['stops', 'transparency', 'scale', 'offset', 'dither'],
  // "…character keys: "font","size":pt=12,"color",…" (type.setStyle's, fontStyle among them)
  'type.create': ['font', 'fontStyle', 'color'],
};

function problems(id: string, params: Record<string, unknown>): string[] {
  const declared = CATALOGUE.commands[id];
  if (!declared) return [`${id}: PhotoCraft ${CATALOGUE.photocraft} has no such command`];
  const known = new Set([...declared, ...(PROSE_PARAMS[id] ?? [])]);
  return Object.keys(params)
    .filter((k) => !known.has(k))
    .map((k) => `${id}: no parameter ${k} (it takes ${declared.join(', ')})`);
}

afterAll(() => {
  setPhotoCraft(undefined);
});

describe('PhotoCraft binding contract', () => {
  it('pins only commands the catalogue lists', () => {
    expect(PINNED_COMMANDS.filter((id) => !CATALOGUE.commands[id])).toEqual([]);
  });

  it('every PhotoCraft binding runs directly', () => {
    const tooled = Object.entries(photocraftAdapter.bindings).flatMap(([verb, ops]) =>
      Object.entries(ops ?? {})
        .filter(([, b]) => b && !isDirect(b))
        .map(([op]) => `${verb} ${op}`)
    );
    expect(tooled).toEqual([]);
  });

  const cases: [string, string][] = [];
  for (const v of CORE_VERBS) {
    for (const o of v.ops)
      if (photocraftAdapter.bindings[v.name]?.[o.name]) cases.push([v.name, o.name]);
  }

  /** Calls PhotoCraft takes, for ops whose own example it refuses: their commands get checked too. */
  const PLAIN: [string, string, Record<string, unknown>][] = [
    ['close_photo', 'default', {}],
    ['preview', 'default', { region: { x: 10, y: 10, width: 50, height: 40 } }],
    ['export_photo', 'default', { file_path: 'out/plain.psd' }],
    ['export_photo', 'default', { file_path: 'out/deep.png', bit_depth: 16 }],
    ['export_photo', 'default', { file_path: 'out/deep.psd', bit_depth: 16 }],
    ['add_adjustment', 'color_lookup', { type: 'color_lookup', lut: 'warm' }],
    ['crop', 'default', { region: { x: 10, y: 0, width: 50, height: 40 } }],
    ['crop', 'default', { aspect: '1:1' }],
    ['add_effect', 'color_lookup', { type: 'color_lookup', lut: 'teal_orange' }],
    ['add_effect', 'color_lookup', { type: 'color_lookup', lut: 'C:/Looks/film.cube' }],
    ['bake', 'in_place', { op: 'in_place', layer: 'Portrait' }],
    ['add_effect', 'equalize', { type: 'equalize', layer: 'Logo' }],
    ['add_effect', 'gaussian_blur', { type: 'gaussian_blur', radius_px: 2, smart: false }],
    ['add_effect', 'gaussian_blur', { type: 'gaussian_blur', radius_px: 2, on_copy: true }],
    ['add_effect', 'gaussian_blur', { type: 'gaussian_blur', radius_px: 2, opacity: 40 }],
    [
      'add_effect',
      'shadows_highlights',
      { type: 'shadows_highlights', radius_px: 40, shadow_radius_px: 20, midtone_contrast: 10 },
    ],
    ['add_effect', 'radial_blur', { type: 'radial_blur', style: 'spin', center: [50, 40] }],
    [
      'add_effect',
      'pixelate',
      { type: 'pixelate', style: 'color_halftone', screen_angles_degrees: [1, 2, 3, 4] },
    ],
    [
      'add_effect',
      'distort',
      { type: 'distort', style: 'wave', undefined_areas: 'wrap_around', seed: 3 },
    ],
    [
      'add_effect',
      'stylize',
      { type: 'stylize', style: 'wind', wind_direction: 'right', wind_method: 'blast' },
    ],
    ['add_effect', 'displace', { type: 'displace', file_path: 'C:/m.psd', map_fit: 'tile' }],
    ['resize', 'default', { width: 50, resample: 'bicubic_sharper' }],
    ['canvas_size', 'default', { width: 200, height: 100, fill: 'transparent' }],
    ['canvas_size', 'default', { width: 200, height: 100, offset: [10, 5] }],
    ['canvas_size', 'default', { width: 200, height: 100, anchor: 'top_left', fill: '#ff0000' }],
    ['transform_image', 'rotate', { op: 'rotate', angle_degrees: -15 }],
    ['transform_image', 'rotate', { op: 'rotate', angle_degrees: 180 }],
    [
      'convert_mode',
      'default',
      { color_mode: 'bitmap', screen_lpi: 40, screen_angle_degrees: 30, dot_shape: 'diamond' },
    ],
    ['convert_mode', 'default', { color_mode: 'cmyk', bit_depth: 16 }],
    [
      'fill',
      'gradient_layer',
      {
        op: 'gradient_layer',
        stops: [
          { color: '#000000', at: 0 },
          { color: '#ffffff', at: 100 },
        ],
        start: [0, 0],
        end: [100, 80],
        name: 'Ramp',
        blend_mode: 'multiply',
        opacity: 50,
        group: 'Sky edits',
      },
    ],
    [
      'fill',
      'gradient_layer',
      {
        op: 'gradient_layer',
        stops: [
          { color: '#000000', at: 0 },
          { color: '#ffffff', at: 100 },
        ],
        opacity_stops: [
          { at: 0, opacity: 100 },
          { at: 100, opacity: 0 },
        ],
        scale_percent: 80,
        offset_percent: [10, -5],
        dither: true,
      },
    ],
    [
      'fill',
      'gradient_layer',
      {
        op: 'gradient_layer',
        stops: [
          { color: '#000000', at: 0 },
          { color: '#ffffff', at: 100 },
        ],
        center: [50, 40],
        radius_px: 30,
      },
    ],
    ['fill', 'color', { op: 'color', color: '#ff0000', layer: 'Logo' }],
    ['modify_selection', 'expand', { op: 'expand', px: 4, save_as: 'Wide' }],
    [
      'layer_mask',
      'set',
      { op: 'set', layer: 'Badge', kind: 'pixel', enabled: false, linked: false },
    ],
  ];
  it.each(PLAIN)(
    '%s %s (plain call) sends only what PhotoCraft has',
    async (verbName, op, args) => {
      const pc = fakePhotoCraft({
        mode: 'headless',
        layers: LAYERS,
        hasSelection: verbName === 'modify_selection',
      });
      setPhotoCraft(pc.backend);
      await call([verbName, op, args]);
      expect(pc.sent.length + pc.log.filter((l) => l.tool === 'doc_save').length).toBeGreaterThan(
        0
      );
      expect(pc.sent.flatMap((s) => problems(s.id, s.params))).toEqual([]);
    }
  );

  it.each(cases)(
    '%s %s sends only commands and parameters PhotoCraft has',
    async (verbName, op) => {
      const pc = fakePhotoCraft({
        mode: 'headless',
        layers: LAYERS,
        ...SETUP[`${verbName} ${op}`],
      });
      setPhotoCraft(pc.backend);
      for (const c of BEFORE[`${verbName} ${op}`] ?? []) await call(c);
      const verb = CORE_VERBS.find((v) => v.name === verbName)!;
      // As PhotoCraft's surface serves it: PhotoCraft runs on this computer.
      const example = resolvePlaces(verb.ops.find((o) => o.name === op)!.example, {
        places: new Set(['desktop'] as const),
      });
      expect(example, `${verbName} ${op} has no example`).toBeDefined();
      const binding = photocraftAdapter.bindings[verbName]![op]!;
      const key = `${verbName} ${op}`;
      let threw: unknown;
      try {
        await binding.run(checkVerbArgs(verb, op, example!), CTX);
      } catch (e) {
        threw = e;
      }
      if (threw && !EXPECTED_THROWS.has(key)) {
        throw new Error(`${key} refused its own example: ${String(threw)}`);
      }
      if (!threw) {
        expect(EXPECTED_THROWS.has(key), `${key} no longer throws: take it off the list`).toBe(
          false
        );
      }
      if (threw && !(threw instanceof VerbError) && !EXPECTED_THROWS.has(key)) throw threw;
      expect(pc.sent.flatMap((s) => problems(s.id, s.params))).toEqual([]);
    }
  );
});
