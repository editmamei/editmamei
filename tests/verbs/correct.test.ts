/**
 * What the engine may do to a call (src/verbs/correct), and what it may not: the parts of a call
 * that an app asks the person about are never decided here.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { runWithCallApproval } from '@editmamei/core/call-approval.ts';
import { REMOTE_NEVER_FIELDS, REMOTE_VERBS, RemoteGuard } from '@editmamei/core/remote-guard.ts';
import { CORE_VERBS } from '@editmamei/verbs/catalog.ts';
import {
  GUARDED_FIELDS,
  GUARDED_IN,
  guardedChanges,
  opIsGuarded,
} from '@editmamei/verbs/correct/guard.ts';
import { inForm, isPlace } from '@editmamei/verbs/correct/form.ts';
import { FIELD_NAMES } from '@editmamei/verbs/correct/names.ts';
import { fieldsOfOp, LAYER_FIELDS } from '@editmamei/verbs/check-args.ts';
import { frameAround } from '@editmamei/verbs/correct/photo.ts';
import { freeName } from '@editmamei/verbs/correct/read.ts';
import { withSelectionSeen } from '@editmamei/verbs/correct/seen.ts';
import { mergedStops } from '@editmamei/verbs/correct/steps.ts';
import { VerbEngine } from '@editmamei/verbs/engine.ts';
import { VerbError } from '@editmamei/verbs/types.ts';
import { setPathPlatformForTests } from '@editmamei/utils/local-path.ts';
import { PATH_ARGS, READ_BY_NAME } from '../../desktop/src/lib/chat/tools.ts';
import { useSessionLogSandbox } from '../fixtures/session-log-sandbox.ts';
import { engineCall, PHOTO } from './engine-call.ts';
import { PROBED, verbNamed, type Args } from './probe.ts';

setPathPlatformForTests('win32');
afterAll(() => setPathPlatformForTests(undefined));
useSessionLogSandbox();

const [photoshop, gimp, photocraft] = PROBED as [
  (typeof PROBED)[number],
  (typeof PROBED)[number],
  (typeof PROBED)[number],
];
const ok = (sc: Args = {}) => ({
  content: [{ type: 'text' as const, text: 'ok' }],
  structuredContent: sc,
});
const refuse =
  (message: string, code: 'bad_input' | 'edit_failed' = 'bad_input') =>
  () => {
    throw new VerbError(message, code);
  };

describe('what a correction may not decide', () => {
  /** Fields of these names that hold no file and allow nothing, by verb. */
  const NOT_FILES: Record<string, string> = {
    'path path': 'a path drawn in the photo, by its name',
    'paint path': 'the same',
    'text path': 'the same',
    'shape path': 'the same',
    'layer_mask path': 'the same',
    'layer_mask source': 'what the mask is made from',
    'apply_image source': 'a layer’s name',
    'place_image source': 'the same',
  };

  it('covers every field an app checks as a file, or Remote control refuses', () => {
    const checked = new Set([...PATH_ARGS, ...READ_BY_NAME, ...REMOTE_NEVER_FIELDS]);
    const open = CORE_VERBS.flatMap((v) =>
      Object.entries((v.input.properties ?? {}) as Record<string, { enum?: unknown[] }>)
        .filter(([k, s]) => checked.has(k) && !GUARDED_FIELDS.has(k) && !s.enum)
        .map(([k]) => `${v.name} ${k}`)
    );
    expect(open.filter((k) => !(k in NOT_FILES))).toEqual([]);
  });

  it('covers what Remote control refuses in one verb only', () => {
    const guard = new RemoteGuard('preview,edit,save', [], undefined, {
      all: true,
      isOurs: () => false,
    } as unknown as ConstructorParameters<typeof RemoteGuard>[3]);
    const open: string[] = [];
    for (const v of CORE_VERBS) {
      if (!guard.offers(v.name)) continue;
      const bare = { document: 'ps:12' };
      if (guard.problem(v.name, bare)) continue;
      for (const k of Object.keys(v.input.properties ?? {})) {
        if (k === v.opField || k === 'document' || !guard.problem(v.name, { ...bare, [k]: 'x' })) {
          continue;
        }
        const own = GUARDED_IN[v.name] ?? [];
        if (!GUARDED_FIELDS.has(k) && !own.includes(k)) open.push(`${v.name} ${k}`);
      }
    }
    expect(open.filter((k) => !(k in NOT_FILES))).toEqual([]);
  });

  it('covers every field that names another open document', () => {
    const named = CORE_VERBS.flatMap((v) =>
      Object.keys(v.input.properties ?? {}).filter((f) => /document|photos/.test(f))
    );
    expect(named).toContain('from_document');
    // Every verb takes a document, and make_graphic, which is not one of these, takes photos.
    for (const field of [...named, 'document', 'photos'])
      expect(GUARDED_FIELDS.has(field), field).toBe(true);
  });

  it('covers every op Remote control refuses', () => {
    for (const [name, rule] of Object.entries(REMOTE_VERBS)) {
      const verb = CORE_VERBS.find((v) => v.name === name);
      for (const op of rule.never ?? []) {
        if (verb?.ops.some((o) => o.name === op)) expect(opIsGuarded(verb, op), op).toBe(true);
      }
    }
  });

  it.each([
    ['open_photo', { path: 'C:/Photos/a.jpg' }, 'file_path'],
    ['export_photo', { file_path: 'C:/Photos/a.webp' }, 'file_path'],
    ['export_photo', { params: { file_path: 'C:/Photos/a.jpg', overwrite: true } }, 'file_path'],
    ['layer', { type: 'delete', layer: 'Logo' }, 'op'],
    ['place_image', { op: 'cut_out', label: 'dog', from_photo: 'ps:12' }, 'from_document'],
    ['place_image', { op: 'cut_out', label: 'dog', source_photo: 'ps:12' }, 'from_document'],
    [
      'place_image',
      { op: 'cut_out', label: 'dog', file_path: 'C:/a.jpg', source_document: 'ps:12' },
      'from_document',
    ],
    ['place_image', { op: 'cut_out', params: { from_document: 'ps:12' } }, 'from_document'],
    ['selection_preview', { new_name: 'Sky' }, 'name'],
    ['selection_preview', { params: { name: 'Sky' } }, 'name'],
  ])('%s %j is answered with the call to send', async (verb, args, field) => {
    const r = await engineCall(photoshop, verb, args, { main: () => ok() });
    expect(r.refused).toBe(true);
    expect(r.ran).toEqual([]);
    expect(r.code).toBe('bad_input');
    expect(r.text).toContain(field);
    expect(r.suggested?.verb).toBe(verb);
    const again = await engineCall(photoshop, verb, r.suggested!.args, { main: () => ok() });
    expect(again.refused, again.text).toBe(false);
    expect(again.adjusted).toEqual([]);
  });

  it('sees a guarded field given another value, added, or an answer to which document lost', () => {
    const verb = verbNamed('export_photo');
    const at = (args: Args) => ({ op: 'default', args });
    const a = { file_path: 'C:/a.jpg', document: 'ps:1' };
    expect(guardedChanges(verb, at(a), at(a))).toEqual([]);
    expect(guardedChanges(verb, at(a), at({ ...a, file_path: 'C:/b.jpg' }))).toEqual(['file_path']);
    expect(guardedChanges(verb, at(a), at({ ...a, overwrite: true }))).toEqual(['overwrite']);
    expect(guardedChanges(verb, at(a), at({ file_path: 'C:/a.jpg' }))).toEqual(['document']);
    expect(guardedChanges(verb, at({ ...a, overwrite: true }), at(a))).toEqual([]);
  });

  it.each([
    ['layer', { op: 'delete' }],
    ['history', { op: 'delete' }],
    ['saved_selection', { op: 'delete' }],
  ])('%s %j never gets a name to delete', async (verb, args) => {
    const r = await engineCall(gimp, verb, args);
    if (!r.refused) return expect(r.main).not.toHaveProperty('name');
    expect(r.ran).toEqual([]);
    expect(r.suggested).toBeUndefined();
  });

  it('keeps a field that says where the edit goes, and refuses it with the rest', async () => {
    const region = { x: 0, y: 0, width: 9, height: 9 };
    const r = await engineCall(photoshop, 'add_adjustment', { type: 'invert', region });
    expect(r.refused).toBe(true);
    expect(r.ran).toEqual([]);
  });
});

describe('calls the engine adds', () => {
  const copied = { type: 'gaussian_blur', radius_px: 4, layer: 'Logo', on_copy: true, opacity: 40 };
  const invert = { type: 'levels', gamma: 1.2, invert_mask: true };

  it('puts the selection back, also when the call fails', async () => {
    for (const main of [() => ok(), refuse('no', 'edit_failed')]) {
      const r = await engineCall(gimp, 'add_adjustment', invert, { main });
      expect(r.ran.map((x) => `${x.verb} ${x.op}`)).toEqual([
        'select invert',
        'add_adjustment levels',
        'select invert',
      ]);
    }
  });

  it('says when something could not be put back, also of a refused call', async () => {
    const r = await engineCall(gimp, 'add_effect', copied, {
      main: refuse('no', 'edit_failed'),
      fails: ['layer delete'],
    });
    expect(r.refused).toBe(true);
    expect(r.notDone.join()).toContain('layer delete');
  });

  it('runs nothing when the first of them fails, and undoes nothing', async () => {
    const r = await engineCall(gimp, 'add_adjustment', invert, { fails: ['select invert'] });
    expect(r.refused).toBe(true);
    expect(r.ran.map((x) => x.verb)).toEqual(['select']);
    expect(r.text).toContain('Nothing was changed');
  });

  it('puts an effect on a copy that has a name of its own', async () => {
    const tree = [...(PHOTO['inspect layers']!.tree as Args[]), { name: 'Logo copy' }];
    const r = await engineCall(gimp, 'add_effect', copied, {
      main: () => ok(),
      photo: { 'inspect layers': { tree } },
    });
    expect(r.ran.map((x) => [x.op, x.args.layer, x.args.name])).toEqual([
      ['duplicate', 'Logo', 'Logo copy 2'],
      ['gaussian_blur', 'Logo copy 2', undefined],
      ['set', 'Logo copy 2', undefined],
    ]);
    expect(r.ran[2]!.args.opacity).toBe(40);
  });

  const adjusting = { ...PHOTO['inspect layers'], activeLayer: 'Curves 1' };

  it('copies the picture under an adjustment, which has no pixels of its own', async () => {
    for (const layer of [undefined, 'Curves 1']) {
      const args = { type: 'gaussian_blur', radius_px: 4, on_copy: true, opacity: 40 };
      const r = await engineCall(photoshop, 'add_effect', layer ? { ...args, layer } : args, {
        main: () => ok(),
        photo: { 'inspect layers': adjusting },
      });
      expect(r.ran[0]).toMatchObject({ op: 'duplicate', args: { layer: 'Logo' } });
      expect(r.main).toMatchObject({ layer: 'Logo copy' });
    }
  });

  it('never puts the effect on the original instead of the copy', async () => {
    const r = await engineCall(
      photoshop,
      'add_effect',
      { ...copied, layer: 'Logo' },
      {
        main: refuse('that layer has no pixels'),
        photo: {
          'inspect layers': {
            tree: [
              { name: 'Logo copy', kind: 'LayerKind.CURVES' },
              ...(PHOTO['inspect layers']!.tree as Args[]),
            ],
          },
        },
      }
    );
    expect(r.refused).toBe(true);
    expect(r.ran.filter((x) => x.verb === 'add_effect')).toHaveLength(1);
    expect(r.ran.at(-1)).toMatchObject({ verb: 'layer', op: 'delete' });
  });

  it('deletes the copy, and only the copy, when the effect fails', async () => {
    const r = await engineCall(gimp, 'add_effect', copied, { main: refuse('no', 'edit_failed') });
    expect(r.refused).toBe(true);
    expect(r.ran.at(-1)).toMatchObject({ op: 'delete', args: { layer: 'Logo copy' } });
    expect(r.ran.filter((x) => x.op === 'delete')).toHaveLength(1);
  });

  it('says so when one that follows fails', async () => {
    const r = await engineCall(gimp, 'add_effect', copied, {
      main: () => ok(),
      fails: ['layer set'],
    });
    expect(r.refused).toBe(false);
    expect(r.notDone.join()).toContain('opacity 40');
  });

  const card = { op: 'rectangle', region: { x: 0, y: 0, width: 90, height: 60 }, name: 'Card' };
  const oneMore = { tree: [{ name: 'Rectangle 1', kind: 'LayerKind.SOLIDFILL', visible: true }] };

  it('names a new layer where the op takes no name', async () => {
    const r = await engineCall(photoshop, 'shape', card, {
      main: () => ok({ layer_name: 'Rectangle 1' }),
      photo: { 'inspect layers': oneMore },
    });
    expect(r.ran.at(-1)).toMatchObject({
      verb: 'layer',
      op: 'set',
      args: { layer: 'Rectangle 1', name: 'Card' },
    });
    expect(r.main).not.toHaveProperty('name');
    expect(r.adjusted).toEqual(['the new layer named Card after it was made']);
    expect(r.notDone).toEqual([]);
  });

  it('names nothing when the new layer can’t be told from another', async () => {
    const two = { tree: [...oneMore.tree, ...oneMore.tree] };
    const r = await engineCall(photoshop, 'shape', card, {
      main: () => ok({ layer_name: 'Rectangle 1' }),
      photo: { 'inspect layers': two },
    });
    expect(r.ran).toHaveLength(1);
    expect(r.adjusted).toEqual([]);
    expect(r.notDone).toEqual(['name Card (the new layer kept its own)']);
  });

  it('offers a call that names nothing only the first of them would have made', async () => {
    const r = await engineCall(photoshop, 'add_effect', {
      type: 'gaussian_blur',
      radius_px: 4,
      on_copy: true,
      opacity: 40,
      softness: 3,
    });
    expect(r.refused).toBe(true);
    expect(r.ran).toEqual([]);
    expect(r.text).toContain('without softness');
    expect(r.suggested?.args).toEqual({
      type: 'gaussian_blur',
      radius_px: 4,
      on_copy: true,
      opacity: 40,
    });
  });

  it('adds none that the editor can’t run', async () => {
    const heal = { op: 'heal', points: [[10, 10]] };
    const without = {
      ...photocraft,
      bindings: {
        ...photocraft.bindings,
        retouch: { heal: photocraft.bindings.retouch!.heal },
      },
    } as typeof photocraft;
    const r = await engineCall(without, 'retouch', heal, { main: () => ok() });
    expect(r.refused).toBe(true);
    expect(r.ran).toEqual([]);
    expect(r.text).toContain('offset_px');
  });
});

describe('words that run off the photo', () => {
  const arch = { op: 'set', layer: 'Title', warp: { style: 'arc' } };
  const answer = async (bounds: Args | number[] | undefined) =>
    engineCall(photocraft, 'text', arch, {
      main: () => ok({ layer: 'Title' }),
      photo: { 'inspect layer': bounds && { bounds } },
    });

  it('are told, with the move that brings them back', async () => {
    const r = await answer({ left: 100, top: -84, width: 900, height: 200 });
    expect(r.text).toContain('the top edge by 84 px');
    expect(r.text).toContain('op=move layer "Title" by [0,84]');
    // The photo is 1200 by 800.
    const both = await answer([400, 700, 900, 200]);
    expect(both.text).toContain('by [-100,-100]');
  });

  it('are not said to come back when they are larger than the photo', async () => {
    const r = await answer([-50, 10, 1400, 200]);
    expect(r.text).toContain('make it smaller');
    expect(r.text).not.toContain('op=move');
  });

  it('are not told of text inside it, at its very edge, or nowhere to be read', async () => {
    for (const b of [[0, 0, 1200, 800], [-2, 5, 90, 90], undefined])
      expect((await answer(b)).text).not.toContain('cut off');
  });
});

describe('a second try', () => {
  it('follows a refusal the photo explains, once', async () => {
    const call = { op: 'set', layer: 'logo', opacity: 50 };
    const r = await engineCall(photoshop, 'layer', call, {
      main: (a) => (a.layer === 'Logo' ? ok() : refuse('No layer is named "logo".')()),
    });
    expect(r.refused).toBe(false);
    expect(r.ran.map((x) => x.args.layer)).toEqual(['logo', 'Logo']);
    expect(r.adjusted.join()).toContain('layer Logo');

    const twice = await engineCall(photoshop, 'layer', call, { main: refuse('No.') });
    expect(twice.refused).toBe(true);
    expect(twice.ran).toHaveLength(2);
  });

  it('is not made when the photo explains nothing', async () => {
    const call = { op: 'set', layer: 'Logo', opacity: 50 };
    const r = await engineCall(photoshop, 'layer', call, { main: refuse('Busy.') });
    expect(r.ran).toHaveLength(1);
    expect(r.text).toContain('Busy.');
    expect(r.suggested).toBeUndefined();
  });

  it('never renames what a delete is for', async () => {
    const r = await engineCall(
      photoshop,
      'layer',
      { op: 'delete', layer: 'logo' },
      {
        main: refuse('No layer is named "logo".'),
      }
    );
    expect(r.ran).toHaveLength(1);
    expect(r.refused).toBe(true);
  });

  it('is not made after GIMP says it restarted', async () => {
    const r = await engineCall(
      gimp,
      'layer',
      { op: 'set', layer: 'logo', opacity: 5 },
      {
        main: refuse('gimp_session_restarted: reopen the file', 'edit_failed'),
      }
    );
    expect(r.ran).toHaveLength(1);
    expect(r.text).toContain('gimp_session_restarted');
  });

  it('cuts an area at the edge of the photo, never moves it', async () => {
    const main = (a: Args) => {
      const b = a.region as { x: number; width: number };
      return b.x + b.width <= 1200 ? ok() : refuse('The region falls outside the photo.')();
    };
    const box = { x: 1000, y: 100, width: 400, height: 300 };
    const cut = await engineCall(photoshop, 'crop', { region: box }, { main });
    expect(cut.main?.region).toEqual({ ...box, width: 200 });
    const away = { ...box, x: 5000 };
    const r = await engineCall(photoshop, 'crop', { region: away }, { main });
    expect(r.refused).toBe(true);
    expect(r.ran).toHaveLength(1);
  });
});

describe('a call left with nothing to do', () => {
  it('is refused for what it asked', async () => {
    const r = await engineCall(gimp, 'layer', { op: 'set', layer: 'Logo', blend_mode: 'dissolve' });
    expect(r.refused).toBe(true);
    expect(r.text).toContain('dissolve');
  });
});

describe('where a call would go', () => {
  const engine = () => {
    const e = new VerbEngine({ adapters: [photoshop], invoke: async () => ok(), has: () => true });
    e.remember({ editor: 'photoshop', id: '1' });
    return e;
  };

  it('is told for a wrong call that would be put right', async () => {
    const at = await engine().target(verbNamed('layer'), {
      op: 'set',
      layer_name: 'A',
      opacity: 5,
    });
    expect(at).toEqual({ editor: 'photoshop', document: 'ps:1' });
  });

  it('is not told for one that would be answered instead', async () => {
    expect(await engine().target(verbNamed('open_photo'), { path: 'C:/a.jpg' })).toBeUndefined();
  });
});

describe('a call it can’t be sure of', () => {
  it.each([
    ['layer', { op: 'delete', target_layer: 'Logo' }],
    ['layer', { op: 'merge_down', target_layer: 'Logo' }],
    ['layer_mask', { op: 'delete', on_layer: 'Logo' }],
    ['close_photo', { save_changes: true }],
    ['close_photo', { save_as: 'C:/Photos/a.psd' }],
    ['add_adjustment', { type: 'invert', region: { x: 0, y: 0, width: 9, height: 9 } }],
    ['layer', { op: 'set', opacity: 50, documentId: 'ps:12' }],
    ['add_effect', { type: 'gaussian_blur', radius_px: 20, target_layer: 'Logo' }],
    ['add_effect', { type: 'gaussian_blur', radius_px: 20, bbox: [0, 0, 9, 9] }],
    ['crop', { region: { x: 0, y: 0, width: 9, height: 9 }, preview: true }],
    ['crop', { region: { x: 0, y: 0, width: 9, height: 9 }, delete_cropped: false }],
    ['crop', { region: [100, 100, 900, 700] }],
    ['retouch', { op: 'fill', region: [700, 380, 900, 520] }],
    ['fill', { op: 'color', color: '#ff0000', invert_mask: true }],
    ['fill', { op: 'color', color: '#ff0000', opacity: 40 }],
    ['add_effect', { type: 'gaussian_blur', radius_px: 8, file_path: 'C:/Photos/a.jpg' }],
    ['select', { mode: 'subject', label: 'dog' }],
    ['layer', { op: 'reorder', layer: 'Logo', name: 'Sky', position: 'top' }],
  ])('%s %j is refused, and no call without that part is offered', async (verb, args) => {
    for (const e of PROBED) {
      const r = await engineCall(e, verb, args, { main: () => ok() });
      expect(r.refused, e.editor).toBe(true);
      expect(r.ran).toEqual([]);
      expect(r.suggested).toBeUndefined();
    }
  });

  it.each([
    ['resize', { width: '50%' }],
    ['resize', { long_edge_px: '4k' }],
    ['canvas_size', { width: '110%', height: '110%' }],
    ['transform_layer', { op: 'scale', layer: 'Logo', scale: 1.5 }],
    ['transform_layer', { op: 'scale', layer: 'Logo', percent: 0.5 }],
    ['place_image', { file_path: 'C:/Photos/logo.png', scale: 0.5 }],
  ])('%s %j is not read as another size', async (verb, args) => {
    const r = await engineCall(photoshop, verb, args, { main: () => ok() });
    expect(r.refused).toBe(true);
    expect(r.ran).toEqual([]);
  });

  it('reads a scale that can only be percent', async () => {
    for (const scale of [150, '150%']) {
      const args = { op: 'scale', layer: 'Logo', scale };
      const r = await engineCall(photoshop, 'transform_layer', args, { main: () => ok() });
      expect(r.main).toMatchObject({ percent: 150 });
    }
  });

  it('keeps the document in the call it offers', async () => {
    const args = { op: 'create', at: [60, 80], document: 'ps:1' };
    const r = await engineCall(photoshop, 'text', args);
    expect(r.refused).toBe(true);
    expect(r.suggested?.args).toMatchObject({ at: [60, 80], document: 'ps:1' });
    const { document: _, ...rest } = args;
    const e = await engineCall(photoshop, 'text', { ...rest, editor: 'photoshop' });
    expect(e.suggested?.args).toMatchObject({ editor: 'photoshop' });
  });

  /** Read one by one: without it the edit is the one asked for, less this setting. */
  const LEFT_OUT: Record<string, string> = {
    inspect: 'filter sections',
    select: 'anti_alias contiguous feather_px fuzziness sample_all_layers soft_edge tolerance',
    add_adjustment:
      'blue brightness clarity color colors contrast cyan_red dehaze density dither exposure from_kelvin gamma gray green hue in_high in_low level levels_count lightness magenta_green method monochrome offset out_high out_low preserve_luminosity red reverse saturation stops tint to_kelvin vibrance weights yellow_blue',
    layer:
      'blend_mode blend_space clipped fill fill_opacity height_px locked opacity visible width_px',
    layer_mask: 'enabled fade_end fade_extent fade_start kind linked radius_px',
    history: 'checkpoint_id steps',
    retouch:
      'brush color_adaptation color_amount flow hardness_pct mirror offset_px reshuffle rotate sample_all_layers size_px smoothing structure use_source',
    relight: 'new_layer',
    replace_sky:
      'edge_light_pct fade_edge foreground_light_pct harmonize_pct shift_edge sky sky_brightness sky_name sky_warmth',
    // label is never left out: with it, op=file is read as cut_out (correct/rules.ts).
    place_image: 'label shadow',
    shape: 'corner_radius_px fill',
    path: 'anti_alias closed color current_brush feather_px flatness handles size_px tolerance_px tool',
    guides: 'columns orientation position_px rows',
    paint: 'color',
    layer_style: 'angle_degrees color distance_px opacity size_px spread_percent style',
    transform_layer:
      'anchor angle_degrees cover direction height_percent horizontal_degrees interpolation vertical_degrees width_percent',
    modify_selection:
      'angle_degrees anti_alias at_canvas_bounds contrast decontaminate edge_radius_px feather_px height_percent px shift_edge smoothness tolerance width_percent',
    saved_selection: 'name',
    transform_image: 'angle_degrees direction expand',
    compare: 'channels include_previews max_px tolerance_px',
    add_effect:
      'alpha_noise amount amplitude_max amplitude_min angle_degrees black_clip_percent bristle_detail brush_scale cell_size_px center_percent cleanliness color_correction color_noise contour_edge contour_level depth_source distribution fiber_strength focal_distance grain_size highlight_color_correction highlight_fade highlight_radius_px highlight_width highlights horizontal_scale invert_depth iris_curvature iris_rotation_degrees iris_shape length_px light_direction_degrees lighting map_fit midpoint midtone_contrast monochrome per_channel polar_conversion preserve_details preserve_shape radius_px relief_height_px remove_blur remove_jpeg_artifact render_quality ridges ripple_size roughness screen_angles_degrees seed shadow_fade shadow_radius_px shadow_width shadows sharpen_details shift_px shine specular_brightness specular_threshold style stylization threshold tile_count tile_offset_percent undefined_areas variance vertical_scale wave_generators wavelength_max wavelength_min white_clip_percent white_point_shift wind_direction wind_method',
    manage_filters: 'blend_mode opacity',
    fill: 'angle_degrees color dither offset_percent opacity_stops radius_px reverse scale_percent stops style',
    develop:
      'auto_tone bit_depth black_and_white blacks camera_profile clarity color_grade contrast crop dehaze developer exposure grain highlight_recovery highlights hsl lens lens_profile noise_reduction parametric_curve perspective saturation shadow_tint shadows sharpening temperature_kelvin temperature_shift texture tint tone_curve upright vibrance vignette white_balance whites',
  };

  it('leaves out only settings that were read and found harmless', () => {
    const now = CORE_VERBS.flatMap((v) => {
      if (!v.opField) return [];
      const lost = new Set<string>();
      for (const o of v.ops) {
        if (opIsGuarded(v, o.name)) continue;
        const own = new Set([...fieldsOfOp(v, o.name), ...LAYER_FIELDS, v.opField]);
        for (const f of Object.keys(v.input.properties ?? {})) {
          if (!own.has(f) && !isPlace(v, f) && !Object.hasOwn(FIELD_NAMES, f)) lost.add(f);
        }
      }
      return lost.size ? [[v.name, [...lost].sort().join(' ')]] : [];
    });
    expect(Object.fromEntries(now) as unknown).toEqual(LEFT_OUT);
  });

  it('leaves out a remark, and a setting of another op', async () => {
    const args = { type: 'gaussian_blur', radius_px: 2, note: 'soft', midpoint: 40 };
    const r = await engineCall(photoshop, 'add_effect', args, { main: () => ok() });
    expect(r.refused, r.text).toBe(false);
    expect(r.notDone).toHaveLength(2);
  });

  it('reads one layer in a list as the layer, and one alone as the list', async () => {
    const set = { op: 'set', layers: ['Logo'], group: '', blend_mode: 'screen' };
    const r = await engineCall(photoshop, 'layer', set, { main: () => ok() });
    expect(r.main).toMatchObject({ layer: 'Logo', blend_mode: 'screen' });
    expect(r.notDone).toEqual([]);
    const two = await engineCall(photoshop, 'layer', { ...set, layers: ['Logo', 'Photo'] });
    expect(two.code).toBe('unsupported_field');
    const group = { op: 'group', layer: 'Logo', name: 'Marks' };
    const g = await engineCall(photoshop, 'layer', group, { main: () => ok() });
    expect(g.main).toMatchObject({ layers: ['Logo'] });
  });

  it('never turns the list of a delete into the layer to delete', async () => {
    const r = await engineCall(photoshop, 'layer', { op: 'delete', layers: ['Logo'] });
    expect([r.refused, r.ran]).toEqual([true, []]);
    expect(r.code).toBe('unsupported_field');
  });

  it('drops a place that names none, and keeps one that does', async () => {
    const mask = { op: 'create', source: 'selection', layer: 'Logo' };
    for (const nothing of [
      { from: [0, 0], to: [0, 0] },
      { to: [0, 0] },
      { from: [5, 9], to: [5, 9] },
    ]) {
      const r = await engineCall(
        photocraft,
        'layer_mask',
        { ...mask, ...nothing },
        { main: () => ok() }
      );
      expect(r.refused, r.text).toBe(false);
      expect(r.notDone).toEqual([]);
    }
    for (const fade of [{ from: [0, 0], to: [0, 500] }, { to: [300, 0] }]) {
      const r = await engineCall(photocraft, 'layer_mask', { ...mask, ...fade });
      expect(r.code).toBe('unsupported_field');
    }
    const move = { op: 'move', layer: 'Logo', by: [0, 150] };
    const square = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ];
    const m = await engineCall(
      photocraft,
      'transform_layer',
      { ...move, corners: square },
      { main: () => ok() }
    );
    expect(m.refused, m.text).toBe(false);
    const other = [
      [0, 0],
      [90, 0],
      [80, 70],
      [0, 60],
    ];
    const d = await engineCall(photocraft, 'transform_layer', { ...move, corners: other });
    expect(d.code).toBe('unsupported_field');
  });

  it('drops an edge softened by 0 and a full opacity where a fill has neither, and no other', async () => {
    const fill = { op: 'color', layer: 'Shadow', color: '#000000' };
    const r = await engineCall(
      photocraft,
      'fill',
      { ...fill, feather_px: 0, opacity: 100 },
      { main: () => ok() }
    );
    expect(r.refused, r.text).toBe(false);
    expect(r.main).not.toHaveProperty('feather_px');
    expect(r.main).not.toHaveProperty('opacity');
    expect(r.notDone).toEqual([]);
    const soft = await engineCall(photocraft, 'fill', { ...fill, feather_px: 12 });
    expect(soft.refused).toBe(true);
    const thin = await engineCall(photocraft, 'fill', { ...fill, opacity: 40 });
    expect(thin.refused).toBe(true);
  });

  it('places a new picture outside every group when the group is said to be none', async () => {
    const place = { file_path: 'C:/a/logo.png', group: 'none' };
    const r = await engineCall(photocraft, 'place_image', place, { main: () => ok() });
    expect(r.refused, r.text).toBe(false);
    expect(r.main).not.toHaveProperty('group');
    const named = await engineCall(
      photocraft,
      'place_image',
      { ...place, group: 'Marks' },
      { main: () => ok() }
    );
    expect(named.main).toHaveProperty('group', 'Marks');
  });

  it('starts new text that is to fit at what the box can hold, and never at the usual size', async () => {
    const box = { width: 3600, height: 700 };
    const words = { op: 'create', text: 'SUMMER', at: [0, 60], box, fit: true };
    for (const e of [gimp, photocraft]) {
      const r = await engineCall(e, 'text', words, { main: () => ok() });
      expect(r.main, r.text).toMatchObject({ size_px: 700, fit: true });
      const least = { ...words, min_size_px: 2000 };
      const m = await engineCall(e, 'text', least, { main: () => ok() });
      expect(m.main).not.toHaveProperty('min_size_px');
      const own = await engineCall(e, 'text', { ...words, size_px: 90 }, { main: () => ok() });
      expect(own.main).toMatchObject({ size_px: 90 });
      // Text that is there keeps its size as the largest.
      const set = { op: 'set', layer: 'Title', box, fit: true };
      const s = await engineCall(e, 'text', set, { main: () => ok() });
      expect(s.main).not.toHaveProperty('size_px');
    }
  });

  it('keeps a fit that was turned off, and drops the smallest size beside it', async () => {
    const set = { op: 'set', layer: 'Title', size_px: 320, fit: false, min_size_px: 8 };
    const r = await engineCall(photocraft, 'text', set, { main: () => ok() });
    expect(r.main, r.text).toMatchObject({ size_px: 320, fit: false });
    expect(r.main).not.toHaveProperty('min_size_px');
  });

  it('adds a new adjustment when the one to re-tune is said to be none', async () => {
    const args = { type: 'exposure', exposure: -1, invert_mask: true, edit: 'none', group: '' };
    const r = await engineCall(photocraft, 'add_adjustment', args, { main: () => ok() });
    expect(r.refused, r.text).toBe(false);
    expect(r.main).toMatchObject({ exposure: -1, invert_mask: true });
    expect(r.main).not.toHaveProperty('edit');
  });

  it('offers a new adjustment for a re-tune of one that is not there, with all it asked', async () => {
    const args = { type: 'exposure', exposure: -1, invert_mask: true, edit: 'backdrop' };
    const main = refuse('No layer named "backdrop". Layers: Photo.');
    const r = await engineCall(photocraft, 'add_adjustment', args, { main });
    expect(r.refused).toBe(true);
    expect(r.suggested).toEqual({
      verb: 'add_adjustment',
      args: { type: 'exposure', exposure: -1, invert_mask: true, name: 'backdrop' },
    });
  });

  it('says that a path needs points, whatever else came with it', async () => {
    const path = { op: 'create', name: 'Edge', color: '#000000', layer: 'Logo' };
    const r = await engineCall(photocraft, 'path', path);
    expect(r.text).toContain('needs points');
    const drawn = {
      ...path,
      points: [
        [0, 0],
        [9, 9],
      ],
    };
    const p = await engineCall(photocraft, 'path', drawn, { main: () => ok() });
    expect(p.refused, p.text).toBe(false);
    expect(p.notDone).toHaveLength(2);
  });

  it('answers a field named like a part of every object', async () => {
    const args = JSON.parse('{"op":"set","layer":"Logo","opacity":5,"constructor":1}') as Args;
    const r = await engineCall(photoshop, 'layer', args);
    expect(r.code).toBe('unsupported_field');
  });

  it('never fills the photo when the layer named is an adjustment', async () => {
    for (const layer of [undefined, 'Curves 1']) {
      const args = { op: 'color', color: '#ff0000', ...(layer ? { layer } : {}) };
      const r = await engineCall(photocraft, 'fill', args, {
        main: refuse('that layer has no pixels'),
        photo: { 'inspect layers': { ...PHOTO['inspect layers'], activeLayer: 'Curves 1' } },
      });
      expect(r.refused).toBe(true);
      expect(r.ran).toHaveLength(1);
    }
  });

  it('never crops again after a crop that may have landed', async () => {
    const args = { region: { x: 1000, y: 0, width: 900, height: 800 } };
    for (const message of ['the crop failed', 'PhotoCraft did not answer crop within 60 s.']) {
      const r = await engineCall(photocraft, 'crop', args, {
        main: refuse(message, 'edit_failed'),
      });
      expect(r.ran.map((x) => x.verb)).toEqual(['crop']);
    }
  });

  it('never runs again what an editor stopped answering', async () => {
    const args = { op: 'set', layer: 'logo', opacity: 40 };
    const slow = await engineCall(photoshop, 'layer', args, {
      main: refuse('Script execution timeout after 30000ms', 'edit_failed'),
    });
    expect(slow.ran).toHaveLength(1);
  });
});

describe('editor_options', () => {
  it('reach the call they came with, and none that runs beside it', async () => {
    const sent: [string, Args][] = [];
    const inputSchema = { type: 'object', properties: { extra: { type: 'number' } } };
    const engine = new VerbEngine({
      adapters: [gimp],
      invoke: async (tool, a) => {
        sent.push([tool, a]);
        const tree = [{ name: 'Logo', layer_id: 1 }];
        return ok({ layers: tree, layer_id: 1, layer_name: 'Logo', filter_id: 1 });
      },
      has: () => true,
      spec: () => ({ inputSchema }) as never,
    });
    engine.remember({ editor: 'gimp', id: '1' });
    const both = { type: 'exposure', exposure: 0.5, gamma: 1.25, editor_options: { extra: 7 } };
    const r = await engine.call(verbNamed('add_adjustment'), both);
    expect(r.isError, JSON.stringify(r.content)).toBeFalsy();
    // The call, the step beside it, and the picture of the result.
    expect(sent.map(([, a]) => [a.type, a.extra])).toEqual([
      ['exposure', 7],
      ['levels', undefined],
      [undefined, undefined],
    ]);
  });
});

describe('an amount on another scale', () => {
  it('turns an amount of saturation into the factor, unless it could be one', async () => {
    const scaleOf = async (args: Args) =>
      (await engineCall(photocraft, 'add_adjustment', { type: 'saturation', ...args })).main?.scale;
    expect(await scaleOf({ saturation: 10 })).toBe(1.1);
    expect(await scaleOf({ saturation: -100 })).toBe(0);
    expect(await scaleOf({ saturation: 1.2 })).toBeUndefined();
    expect(await scaleOf({ saturation: 200 })).toBeUndefined();
    expect(await scaleOf({ saturation: 10, scale: 0.8 })).toBe(0.8);
  });
});

describe('an op that another verb has', () => {
  const suggested = async (verb: string, args: Args, editor = photoshop) => {
    const e = new VerbEngine({ adapters: [editor], invoke: async () => ok(), has: () => true });
    e.remember({ editor: 'photoshop', id: '1' });
    const r = await e.call(verbNamed(verb), args);
    expect(r.isError).toBe(true);
    return (r.structuredContent as { suggested_call?: unknown }).suggested_call;
  };

  it('is answered with the whole call for that verb, and never run', async () => {
    const amount = { document: 'ps:1', shadows: 40, mask_from_selection: true };
    expect(await suggested('add_adjustment', { type: 'shadows_highlights', ...amount })).toEqual({
      verb: 'add_effect',
      args: { type: 'shadows_highlights', document: 'ps:1', shadows: 40 },
    });
    expect(await suggested('add_effect', { type: 'vibrance', vibrance: 20 })).toEqual({
      verb: 'add_adjustment',
      args: { type: 'vibrance', vibrance: 20 },
    });
    expect(await suggested('select', { mode: 'selection_preview' })).toEqual({
      verb: 'selection_preview',
      args: {},
    });
    expect(await suggested('retouch', { op: 'find', label: 'dog' })).toEqual({
      verb: 'find_objects',
      args: { label: 'dog' },
    });
    expect(await suggested('inspect', { what: 'histogram', document: 'ps:1' })).toEqual({
      verb: 'get_histogram',
      args: { document: 'ps:1' },
    });
    expect(await suggested('retouch', { op: 'constructor' })).toBeUndefined();
    const { add_effect: _, ...bindings } = photoshop.bindings;
    const type = 'shadows_highlights';
    expect(
      await suggested('add_adjustment', { type, shadows: 40 }, { ...photoshop, bindings })
    ).toBeUndefined();
  });
});

describe('a new layer with another one named', () => {
  const create = { op: 'create', name: 'Backdrop', fill: 'white', layer: 'Background' };
  const tree = ['Backdrop', 'Bottle', 'Background'].map((name) => ({
    name,
    kind: 'LayerKind.NORMAL',
    visible: true,
  }));
  const photo = { 'inspect layers': { tree } };

  it('is made, then moved to just above that one', async () => {
    const main = () => ok({ layer: 'Backdrop' });
    const r = await engineCall(photocraft, 'layer', create, { main, photo });
    expect(r.refused, r.text).toBe(false);
    expect(r.ran.map((x) => x.op)).toEqual(['create', 'reorder']);
    expect(r.ran[1]!.args).toMatchObject({
      layer: 'Backdrop',
      position: 'above',
      relative_to: 'Background',
    });
    expect(r.adjusted.join()).toContain('the new layer moved to just above Background');
  });

  it('stays where it is when that one is not there', async () => {
    const main = () => ok({ layer: 'Backdrop' });
    const gone = { ...create, layer: 'Sky' };
    const r = await engineCall(photocraft, 'layer', gone, { main, photo });
    expect(r.ran.map((x) => x.op)).toEqual(['create']);
    expect(r.notDone.join()).toContain('layer Sky');
  });
});

describe('a text changed with a place given', () => {
  const change = { op: 'set', layer: 'Title', size_px: 340, at: [300, 50] };
  const main = () => ok({ layer: 'Title' });

  it('is changed, then moved there, in every editor', async () => {
    for (const adapter of [photoshop, gimp, photocraft]) {
      const r = await engineCall(adapter, 'text', change, { main });
      expect(r.refused, r.text).toBe(false);
      expect(r.ran.map((x) => x.op)).toEqual(['set', 'move']);
      expect(r.ran[0]!.args).not.toHaveProperty('at');
      expect(r.ran[1]!.args).toMatchObject({ layer: 'Title', to: [300, 50], anchor: 'top_left' });
      expect(r.adjusted.join()).toContain('the text moved to');
    }
  });

  it('takes a box that says where it goes, in every form it is written', async () => {
    const box = { width: 600, height: 200 };
    for (const given of [
      { x: 100, y: 50, ...box },
      [100, 50, 600, 200],
      '[100, 50, 600, 200]',
      '{"left": 100, "top": 50, "right": 700, "bottom": 250}',
    ]) {
      for (const adapter of [photoshop, gimp, photocraft]) {
        const args = { op: 'set', layer: 'Title', size_px: 90, box: given };
        const r = await engineCall(adapter, 'text', args, { main });
        expect(r.refused, r.text).toBe(false);
        expect(r.ran[0]!.args.box).toEqual(box);
        expect(r.ran[1]!.args).toMatchObject({ to: [100, 50], anchor: 'top_left' });
      }
    }
    const made = { op: 'create', text: 'SUMMER', size_px: 90, box: { x: 100, y: 50, ...box } };
    const c = await engineCall(photocraft, 'text', made, { main });
    expect(c.main).toMatchObject({ at: [100, 50], box });
    const two = { ...made, at: [5, 5] };
    expect((await engineCall(photocraft, 'text', two, { main })).refused).toBe(true);
  });

  it('sits in its box the way its lines are aligned', async () => {
    const at = async (align: string) => {
      const box = { x: 100, y: 50, width: 600, height: 200 };
      const args = { op: 'set', layer: 'Title', align, box };
      return (await engineCall(photocraft, 'text', args, { main })).ran[1]!.args;
    };
    expect(await at('left')).toMatchObject({ to: [100, 50], anchor: 'top_left' });
    expect(await at('center')).toMatchObject({ to: [400, 50], anchor: 'top' });
    expect(await at('right')).toMatchObject({ to: [700, 50], anchor: 'top_right' });
  });

  it('keeps the alignment it had when the call names none', async () => {
    const box = { x: 100, y: 50, width: 600, height: 200 };
    const args = { op: 'set', layer: 'Title', size_px: 60, box };
    const had = (align: string) => ({ main: () => ok({ layer: 'Title', align }) });
    const centered = await engineCall(photocraft, 'text', args, had('center'));
    expect(centered.ran[1]!.args).toMatchObject({ to: [400, 50], anchor: 'top' });
    const right = await engineCall(photoshop, 'text', args, had('right'));
    expect(right.ran[1]!.args).toMatchObject({ to: [700, 50], anchor: 'top_right' });
  });

  it('refuses a box with a setting that no box has', async () => {
    const box = { x: 100, y: 50, width: 600, height: 200, rotation: 10 };
    const args = { op: 'set', layer: 'Title', size_px: 60, box };
    const r = await engineCall(photocraft, 'text', args, { main });
    expect(r.refused).toBe(true);
    expect(r.text).toContain('rotation');
  });

  it('is answered with where it is after the move', async () => {
    const was = { x: 0, y: 0, width: 80, height: 40 };
    const bounds = { ...was, x: 300, y: 50 };
    const r = await engineCall(photocraft, 'text', change, {
      main: () => ok({ layer: 'Title', bounds: was }),
      photo: { 'transform_layer move': { layer: 'Title', bounds } },
    });
    expect(r.structured.bounds).toEqual(bounds);
    expect(r.adjusted.join()).toContain(`now at ${JSON.stringify(bounds)}`);
  });

  it('is found by all of its words where its name holds only the start of them', async () => {
    const words = 'Furniture, Books, Toys, Tools, Kids Clothes, Kitchen Stuff';
    const named = words.slice(0, 40);
    const call = (layer: string, kind = 'LayerKind.TEXT') =>
      engineCall(
        photocraft,
        'text',
        { op: 'set', layer, size_px: 40 },
        {
          main: (a) => {
            if (a.layer !== named)
              throw new VerbError(`No layer named "${String(a.layer)}".`, 'bad_input');
            return ok({ layer: named });
          },
          photo: { 'inspect layers': { tree: [{ name: named, kind, visible: true }] } },
        }
      );
    expect((await call(words)).main).toMatchObject({ layer: named });
    expect((await call(words, 'Type')).main).toMatchObject({ layer: named });
    expect((await call(words, 'Raster')).refused).toBe(true);
    expect((await call(`${words} copy`)).refused).toBe(true);
  });

  it('is answered with the call that moves it when the place is all there is', async () => {
    const { size_px: _, ...only } = change;
    const r = await engineCall(photocraft, 'text', only, { main });
    expect(r.refused).toBe(true);
    expect(r.ran).toEqual([]);
    expect(r.text).toMatch(/Send: transform_layer \{.*"op":"move".*"to":\[300,50\]/);
  });
});

describe('an edit made and taken back again and again', () => {
  const done = { ...photoshop.bindings.history!.undo!, tool: undefined, run: async () => ok() };
  const bindings = {
    history: { undo: done, redo: done },
    add_adjustment: { exposure: done, vibrance: done },
    select: { all: done },
  };
  const run = async (calls: [string, Args][]) => {
    const e = new VerbEngine({
      adapters: [{ ...photoshop, history: undefined, bindings }],
      invoke: async () => ok(),
      has: () => true,
    });
    e.remember({ editor: 'photoshop', id: '1' });
    const said: string[] = [];
    for (const [verb, args] of calls) {
      const r = await e.call(verbNamed(verb), args);
      expect(r.isError, JSON.stringify(r.content)).toBeFalsy();
      const text = (r.content ?? []).map((c) => (c.type === 'text' ? c.text : '')).join('\n');
      said.push(/That is (\d+) times in a row that (\S+ \S+)/.exec(text)?.slice(1).join(' ') ?? '');
    }
    return said;
  };
  const light = (exposure: number): [string, Args] => [
    'add_adjustment',
    { type: 'exposure', exposure },
  ];
  const undo: [string, Args] = ['history', { op: 'undo' }];
  const select: [string, Args] = ['select', { mode: 'all' }];

  it('is told so at the second undo, whatever is selected in between', async () => {
    const said = await run([light(0.1), undo, select, light(0.2), undo, light(0.1), undo]);
    expect(said).toEqual([
      ...['', '', '', ''],
      '2 add_adjustment type=exposure',
      '',
      '3 add_adjustment type=exposure',
    ]);
  });

  it('counts only the same edit, with no other kept between', async () => {
    const vibrance: [string, Args] = ['add_adjustment', { type: 'vibrance', vibrance: 20 }];
    expect((await run([light(0.1), undo, vibrance, undo])).join('')).toBe('');
    expect((await run([light(0.1), undo, vibrance, light(0.2), undo])).join('')).toBe('');
    const both: [string, Args] = ['history', { op: 'undo', steps: 2 }];
    const said = await run([select, light(0.1), both, select, light(0.2), both]);
    expect(said.at(-1)).toBe('2 add_adjustment type=exposure');
    const point: [string, Args] = ['history', { op: 'redo' }];
    expect((await run([light(0.1), undo, point, light(0.2), undo])).join('')).toBe('');
  });
});

describe('another way to the same', () => {
  it('does a gamma alone with levels, and beside an exposure with levels after it', async () => {
    const alone = { type: 'exposure', gamma: 1.25 };
    const a = await engineCall(gimp, 'add_adjustment', alone, { main: () => ok() });
    expect(a.ran).toHaveLength(1);
    expect(a.ran[0]).toMatchObject({ op: 'levels', args: { gamma: 1.25 } });
    const both = { ...alone, exposure: 0.5 };
    const b = await engineCall(gimp, 'add_adjustment', both, { main: () => ok() });
    expect(b.ran.map((x) => x.op)).toEqual(['exposure', 'levels']);
    expect(b.ran[1]).toMatchObject({ args: { gamma: 1.25 } });
    expect(b.adjusted.join()).toContain('gamma done');
    const c = await engineCall(gimp, 'add_adjustment', both, {
      main: () => ok(),
      fails: ['add_adjustment levels'],
    });
    expect(c.adjusted).toEqual([]);
    expect(c.notDone).toEqual(['gamma 1.25']);
  });

  it('says what a heal loses when it is done as spot_heal', async () => {
    const args = { op: 'heal', points: [[90, 90]], size_px: 20, hardness_pct: 40 };
    const r = await engineCall(gimp, 'retouch', args, { main: () => ok() });
    expect(r.main).toMatchObject({ spots: [{ x: 90, y: 90, radius_px: 10 }] });
    expect(r.notDone.join()).toContain('hardness_pct 40');
  });
});

describe('a selection answered with its picture', () => {
  const RECT = { mode: 'rectangle', region: { x: 0, y: 0, width: 100, height: 100 } };
  const found = (percent: number, has = true) => ({
    content: [
      { type: 'text' as const, text: 'overlay' },
      { type: 'image' as const, data: 'AAAA', mimeType: 'image/jpeg' },
    ],
    structuredContent: { has_selection: has, selected_percent: percent },
  });
  const main = () => ok({ has_selection: true });

  it.each(PROBED.map((e) => [e.editor, e] as const))(
    'shows what was selected in %s',
    async (_n, e) => {
      const r = await engineCall(e, 'select', RECT, { main, selection: found(12.5) });
      expect(r.seen).toEqual([{ view: 'overlay', max_px: 640 }]);
      expect(r.kinds.at(-1)).toBe('image');
      expect(r.text).toContain('12.5% of the photo is selected');
      expect(r.warning).toBeUndefined();
      expect(r.adjusted).toEqual([]);
    }
  );

  it.each([
    [0.01, /Next to nothing is selected/],
    [99, /Nearly the whole photo/],
  ])('warns when %s%% is selected', async (percent, says) => {
    const r = await engineCall(photoshop, 'select', RECT, { main, selection: found(percent) });
    expect(r.warning).toMatch(says);
    expect(r.text).toMatch(says);
  });

  it.each([0.05, 97.9])('says nothing more at %s%%', async (percent) => {
    const r = await engineCall(photoshop, 'select', RECT, { main, selection: found(percent) });
    expect(r.warning).toBeUndefined();
  });

  it('says so when the call left nothing selected', async () => {
    const r = await engineCall(photoshop, 'select', RECT, { main, selection: found(0, false) });
    expect(r.warning).toMatch(/Nothing is selected now/);
    expect(r.kinds).not.toContain('image');
    // Also when the editor's own answer says so: the next edit would change everything.
    const known = await engineCall(photocraft, 'select', RECT, {
      main: () => ok({ has_selection: false }),
      selection: found(0, false),
    });
    expect(known.warning).toMatch(/Nothing is selected now/);
  });

  it('keeps the picture the editor drew itself', async () => {
    const drawn = { type: 'image' as const, data: 'BBBB', mimeType: 'image/jpeg' };
    const r = await engineCall(
      photocraft,
      'select',
      { mode: 'object', region: RECT.region },
      {
        main: () => ({ ...main(), content: [drawn] }),
        selection: found(12.5),
      }
    );
    expect(r.kinds.filter((k) => k === 'image')).toHaveLength(1);
    expect(r.text).toContain('12.5% of the photo is selected');
  });

  it('says why the picture is missing when it fails, and the selection still counts', async () => {
    const said = 'The disk is full.';
    const failed = { content: [{ type: 'text' as const, text: said }], isError: true };
    const r = await engineCall(photoshop, 'select', RECT, { main, selection: failed });
    expect(r.refused).toBe(false);
    expect(r.kinds).not.toContain('image');
    expect(r.text).toContain(`could not be shown: ${said}`);
    const thrown = await withSelectionSeen(main(), async () => {
      throw new Error(said);
    });
    expect(thrown.structuredContent).toMatchObject({
      has_selection: true,
      picture_error: expect.stringContaining(`could not be shown: ${said}`),
    });
    // An editor that has no such picture has none to miss.
    expect(await withSelectionSeen(main(), async () => undefined)).toEqual(main());
  });

  it('looks only after a selecting call', async () => {
    for (const [verb, args] of [
      ['select', { mode: 'all' }],
      ['select', { mode: 'none' }],
      ['modify_selection', { op: 'feather', px: 4, save_as: 'Soft' }],
      ['saved_selection', { op: 'save', name: 'Soft' }],
      ['layer', { op: 'hide', layer: 'Logo' }],
    ] as const) {
      expect((await engineCall(photoshop, verb, args, { main })).seen, verb).toEqual([]);
    }
  });

  it('draws nothing for a step of run_steps', async () => {
    const run = () => engineCall(photoshop, 'select', RECT, { main, selection: found(12.5) });
    const step = await runWithCallApproval({ supportsForm: false }, 'run_steps', run);
    expect(step.result.seen).toEqual([]);
    const own = await runWithCallApproval({ supportsForm: false }, 'select', run);
    expect(own.result.seen).toHaveLength(1);
  });
});

describe('a result answered with the photo', () => {
  const positions = 'The document is 1200x800 px and this picture shows all of it at 640x427.';
  const picture = {
    content: [
      { type: 'text' as const, text: 'rendered' },
      { type: 'image' as const, data: 'AAAA', mimeType: 'image/jpeg' },
    ],
    structuredContent: { positions },
  };
  const main = () => ok({ layer: 'Dog' });
  const place = { op: 'cut_out', label: 'dog', file_path: 'C:/Photos/dog.jpg' };

  it.each([
    ['place_image', place],
    ['place_image', { op: 'file', file_path: 'C:/Photos/dog.jpg' }],
    ['layer_mask', { op: 'create', layer: 'Logo', source: 'selection' }],
  ])('shows %s %j', async (verb, args) => {
    const r = await engineCall(photoshop, verb, args, { main, picture });
    expect(r.seen).toEqual([{ max_px: 640 }]);
    expect(r.kinds.at(-1)).toBe('image');
    expect(r.text).toContain(positions);
  });

  it('answers as before when the picture fails, in a step, or for another op', async () => {
    const failed = { content: [], isError: true };
    const r = await engineCall(photoshop, 'place_image', place, { main, picture: failed });
    expect(r.refused).toBe(false);
    expect(r.kinds).not.toContain('image');
    const run = () => engineCall(photoshop, 'place_image', place, { main, picture });
    const step = await runWithCallApproval({ supportsForm: false }, 'run_steps', run);
    expect(step.result.seen).toEqual([]);
    const set = { op: 'set', layer: 'Logo', enabled: false };
    expect((await engineCall(photoshop, 'layer_mask', set, { main, picture })).seen).toEqual([]);
  });
});

describe('a selection set aside', () => {
  const match = { layer: 'Logo' };
  const once = (_a: Args, times: number) =>
    times === 1 ? refuse('something is selected')() : ok();

  it('is saved, cleared, loaded again and its copy deleted, in that order', async () => {
    const r = await engineCall(photocraft, 'match_layer', match, { main: once });
    expect(r.refused, r.text).toBe(false);
    expect(r.ran.map((x) => `${x.verb} ${x.op}`)).toEqual([
      'match_layer default',
      'saved_selection save',
      'select none',
      'match_layer default',
      'saved_selection load',
      'saved_selection delete',
    ]);
    expect(r.adjusted).toEqual(['the selection was set aside for this']);
    expect(r.notDone).toEqual([]);
  });

  it('keeps the saved one when it can’t be loaded, and names it', async () => {
    const r = await engineCall(photocraft, 'match_layer', match, {
      main: once,
      fails: ['saved_selection load'],
    });
    expect(r.ran.at(-1)).toMatchObject({ verb: 'saved_selection', op: 'load' });
    expect(r.notDone.join()).toContain('saved_selection load {"name":"Selection set aside"}');
  });

  it('is never deleted when the step that clears it may have landed', async () => {
    const r = await engineCall(photocraft, 'match_layer', match, {
      main: once,
      silent: ['select none'],
    });
    expect(r.refused).toBe(true);
    expect(r.text).not.toContain('Nothing was changed');
    expect(r.ran.at(-1)).toMatchObject({ verb: 'select', op: 'none' });
    const told = r.notDone.join();
    expect(told.indexOf('saved_selection load')).toBeGreaterThan(-1);
    expect(told.indexOf('saved_selection delete')).toBeGreaterThan(told.indexOf('load'));
  });

  it('comes back after a mask made from the path, also when nothing was selected', async () => {
    const mask = { op: 'create', layer: 'Photo', source: 'path' };
    const some = await engineCall(photocraft, 'layer_mask', mask, { main: () => ok() });
    expect(some.ran.map((x) => `${x.verb} ${x.op}`)).toEqual([
      'saved_selection save',
      'path to_selection',
      'layer_mask create',
      'saved_selection load',
      'saved_selection delete',
    ]);
    expect(some.notDone).toEqual([]);
    expect(some.ran[1]!.args).toMatchObject({ path: 'Outline' });
    const none = await engineCall(photocraft, 'layer_mask', mask, {
      main: () => ok(),
      photo: { 'inspect selection': { has_selection: false } },
    });
    expect(none.ran.map((x) => `${x.verb} ${x.op}`)).toEqual([
      'path to_selection',
      'layer_mask create',
      'select none',
    ]);
  });
});

describe('the parts', () => {
  it('reads a value in another form only one way', () => {
    const number = { type: 'number', minimum: 0, maximum: 100 } as const;
    expect(inForm('opacity', '60%', number)).toBe(60);
    expect(inForm('opacity', 140, number)).toBe(100);
    expect(inForm('opacity', 'a lot', number)).toBe('a lot');
    expect(inForm('width', 90000, { type: 'integer', maximum: 30000 })).toBe(90000);
    const color = { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' } as const;
    expect(inForm('color', 'white', color)).toBe('#ffffff');
    expect(inForm('color', '#abcde', color)).toBe('#abcde');
    expect(inForm('color', '#abcff', color)).toBe('#abcff');
    expect(inForm('color', '#11223344', color)).toBe('#11223344');
    expect(inForm('color', '#abc', color)).toBe('#aabbcc');
    expect(inForm('color', '112233ff', color)).toBe('#112233');
    const angle = { type: 'number', minimum: -360, maximum: 360 } as const;
    expect(inForm('angle_degrees', 450, angle)).toBe(90);
    expect(inForm('hue', 200, { type: 'number', minimum: -180, maximum: 180 })).toBe(-160);
    const twirl = { type: 'number', minimum: -999, maximum: 999 } as const;
    expect(inForm('angle_degrees', 1200, twirl)).toBe(999);
    const amount = { type: 'number', maximum: 999, description: 'Percent for sharpen.' } as const;
    expect(inForm('amount', '60%', amount)).toBe(60);
    expect(inForm('to_kelvin', '5.5k', { type: 'number' })).toBe(5500);
    expect(inForm('color', 'whiteish', color)).toBe('whiteish');
  });

  it('merges two lists of stops', () => {
    expect(
      mergedStops(
        [
          { color: '#000000', at: 0 },
          { color: '#ffffff', at: 100 },
        ],
        [
          { at: 0, opacity: 100 },
          { at: 50, opacity: 0 },
        ]
      )
    ).toEqual([
      { color: '#000000', at: 0, opacity: 100 },
      { color: '#808080', at: 50, opacity: 0 },
      { color: '#ffffff', at: 100, opacity: 0 },
    ]);
  });

  it('frames a subject as near its middle as the photo allows', () => {
    const size = { width: 1200, height: 800 };
    const keep = { x: 0, y: 0, width: 200, height: 800 };
    expect(frameAround(keep, 1, size)).toEqual({ x: 0, y: 0, width: 800, height: 800 });
  });

  it('crops to that frame when a shape can’t hold all that is to be kept', async () => {
    const at = (x: number) => ({ x, y: 100, width: 100, height: 100 });
    const args = { aspect: '1:1', keep: [{ x: 150, y: 100, width: 900, height: 100 }] };
    const main = (_a: Args, times: number) => (times === 1 ? refuse('keep does not fit')() : ok());
    const r = await engineCall(photoshop, 'crop', args, { main });
    expect(r.main).toMatchObject({ region: { x: 200, y: 0, width: 800, height: 800 } });
    // One it does hold was refused for something else, and two far apart would both be cut away.
    for (const keep of [[at(100)], [at(100), at(1000)]]) {
      const as = await engineCall(photoshop, 'crop', { ...args, keep }, { main });
      expect(as.refused).toBe(true);
      expect(as.ran).toHaveLength(1);
    }
  });

  it('leaves two equal ends as they are, and says it once', async () => {
    const same = { type: 'levels', in_low: 90, in_high: 90 };
    const r = await engineCall(photoshop, 'add_adjustment', same);
    expect(r.refused).toBe(true);
    expect(r.text).not.toContain('swapped');
  });

  it('offers an export in one answer, with the name and the type both right', async () => {
    const r = await engineCall(photoshop, 'export_photo', { path: 'C:/Photos/harbor.tif' });
    expect(r.suggested?.args).toEqual({ file_path: 'C:/Photos/harbor.png' });
  });

  it('fades a mask the way fade_to says in every editor, whichever share comes first', async () => {
    const fade = { op: 'gradient', layer: 'Photo', fade_to: 'right' };
    for (const shares of [
      { fade_start: 0.1, fade_end: 0.9 },
      { fade_start: 0.9, fade_end: 0.1 },
    ]) {
      const r = await engineCall(gimp, 'layer_mask', { ...fade, ...shares });
      expect(r.main).toMatchObject({ from: [120, 0], to: [1080, 0] });
      const p = await engineCall(photoshop, 'layer_mask', { ...fade, ...shares });
      expect(p.main).toMatchObject({ fade_to: 'right', fade_start: 0.1, fade_end: 0.9 });
    }
  });

  it('gives a Photoshop group a name, as its tool needs one', async () => {
    const r = await engineCall(photoshop, 'layer', { op: 'group', layers: ['Logo', 'Photo'] });
    expect(r.main).toMatchObject({ layers: ['Logo', 'Photo'], name: 'Group' });
    const g = await engineCall(gimp, 'layer', { op: 'group', layers: ['Logo', 'Photo'] });
    expect(g.main).not.toHaveProperty('name');
  });

  it('finds a name nothing has', () => {
    expect(freeName('Group', ['Group', 'Group 2'])).toBe('Group 3');
  });
});

describe('a curve with more points than the editor takes', () => {
  const points = Array.from({ length: 24 }, (_, i) => [i * 11, i * 10]);
  it.each([
    ['photoshop', photoshop, 16],
    ['photocraft', photocraft, 19],
  ] as const)('is thinned in %s, and the answer says so', async (_name, editor, most) => {
    const r = await engineCall(editor, 'add_adjustment', { type: 'curves', points });
    expect(r.refused, r.text).toBe(false);
    expect(r.adjusted.join()).toContain(`points thinned from 24 to ${most}`);
  });

  it('goes through whole in GIMP', async () => {
    const r = await engineCall(gimp, 'add_adjustment', { type: 'curves', points });
    expect(r.refused, r.text).toBe(false);
    expect(r.adjusted.join()).not.toContain('thinned');
  });
});

describe('the Background after an edit made it a normal layer', () => {
  const call = { op: 'set', layer: 'Background', opacity: 50 };
  const after = (...names: string[]) => ({
    ...PHOTO,
    'inspect layers': {
      tree: names.map((name) => ({ name, kind: 'LayerKind.NORMAL', visible: true })),
    },
  });
  const main = (a: Args) => (a.layer === 'Background' ? refuse('No layer is named that')() : ok());

  it.each([
    ['photoshop', photoshop],
    ['photocraft', photocraft],
  ] as const)('is still found by that name in %s', async (_name, editor) => {
    const r = await engineCall(editor, 'layer', call, { photo: after('Logo', 'Layer 0'), main });
    expect(r.refused, r.text).toBe(false);
    expect(r.main?.layer).toBe('Layer 0');
    expect(r.adjusted.join()).toContain('Layer 0');
  });

  it('is not guessed at when two layers could be it, or none', async () => {
    for (const names of [['Layer 0', 'Layer 0'], ['Logo']]) {
      const r = await engineCall(photoshop, 'layer', call, { photo: after(...names), main });
      expect(r.refused, names.join()).toBe(true);
    }
  });
});
