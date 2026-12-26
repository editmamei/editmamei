/**
 * What the engine may do to a call (src/verbs/correct), and what it may not: the parts of a call
 * that an app asks the person about are never decided here.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { REMOTE_NEVER_FIELDS, REMOTE_VERBS, RemoteGuard } from '@editmamei/core/remote-guard.ts';
import { CORE_VERBS } from '@editmamei/verbs/catalog.ts';
import {
  GUARDED_FIELDS,
  GUARDED_IN,
  guardedChanges,
  opIsGuarded,
} from '@editmamei/verbs/correct/guard.ts';
import { inForm } from '@editmamei/verbs/correct/form.ts';
import { frameAround } from '@editmamei/verbs/correct/photo.ts';
import { freeName } from '@editmamei/verbs/correct/read.ts';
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
  });

  it('leaves out a remark, and a setting of another op', async () => {
    const args = { type: 'gaussian_blur', radius_px: 2, note: 'soft', midpoint: 40 };
    const r = await engineCall(photoshop, 'add_effect', args, { main: () => ok() });
    expect(r.refused, r.text).toBe(false);
    expect(r.notDone).toHaveLength(2);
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
    expect(inForm('color', '#11223344', color)).toBe('#11223344');
    expect(inForm('color', '112233ff', color)).toBe('#112233');
    const angle = { type: 'number', minimum: -360, maximum: 360 } as const;
    expect(inForm('angle_degrees', 450, angle)).toBe(90);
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
    const args = { aspect: '1:1', keep: [at(100), at(1000)] };
    const main = (_a: Args, times: number) => (times === 1 ? refuse('keep does not fit')() : ok());
    const r = await engineCall(photoshop, 'crop', args, { main });
    expect(r.main).toMatchObject({ region: { x: 200, y: 0, width: 800, height: 800 } });
    // One it does hold was refused for something else.
    const fits = await engineCall(photoshop, 'crop', { ...args, keep: [at(100)] }, { main });
    expect(fits.refused).toBe(true);
    expect(fits.ran).toHaveLength(1);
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
