import { describe, expect, it } from 'vitest';
import { runTurn, type TurnDeps } from '../src/lib/chat/loop';
import { isSmallTool, REPLACED_VERBS, SMALL_TOOLS, smallToolNames, smallToolsFor, toVerbCall, withSmallTools } from '../src/lib/chat/small-tools';
import type { ChatMsg, Provider, ProviderReply, ToolCall, ToolSpec } from '../src/lib/chat/types';

const spec = (name: string): ToolSpec => ({ name, description: `${name}.`, inputSchema: { type: 'object' } });
const VERBS = [
  'open_photo',
  'inspect',
  'preview',
  'history',
  'get_histogram',
  'add_adjustment',
  'develop',
  'select',
  'retouch',
  'crop',
  'transform_image',
  'layer',
  'manage_filters',
  'new_canvas',
  'make_graphic',
  'make_font',
  'export_photo'
].map(spec);

/** The small tools an editor gets: where adjustments are live filters (GIMP), or layers of their own (the default). */
const forEditor = (liveFilters: boolean) =>
  Object.entries(SMALL_TOOLS)
    .filter(([, t]) => t.liveFilters === undefined || t.liveFilters === liveFilters)
    .map(([n]) => n)
    .sort();

const box = { x: 10, y: 20, width: 300, height: 200 };
const region = { x: 10, y: 20, width: 300, height: 200 };

/** Every small tool, a full call to it, and the verb call it must make. */
const CASES: Record<string, [Record<string, unknown>, string, Record<string, unknown>]> = {
  look: [{}, 'preview', { max_px: 1024 }],
  look_closer: [box, 'preview', { max_px: 1024, region }],
  brightness_numbers: [{}, 'get_histogram', {}],
  tone_and_color: [
    { exposure: 0.3, contrast: 0, highlights: -40, shadows: 25, whites: 0, blacks: -10, temperature_shift: 0, tint: 0, clarity: 0, dehaze: 15, vibrance: 0 },
    'develop',
    { op: 'adjust_layer', exposure: 0.3, highlights: -40, shadows: 25, blacks: -10, dehaze: 15 }
  ],
  levels: [{ in_low: 8, in_high: 245, gamma: 1.1, name: 'Levels' }, 'add_adjustment', { type: 'levels', in_low: 8, in_high: 245, gamma: 1.1, name: 'Levels' }],
  curves: [
    { points: [[0, 0], [64, 54], [192, 204], [255, 255]], name: 'Contrast' },
    'add_adjustment',
    { type: 'curves', points: [[0, 0], [64, 54], [192, 204], [255, 255]], name: 'Contrast' }
  ],
  exposure: [{ exposure: 0.5, name: 'Lift' }, 'add_adjustment', { type: 'exposure', exposure: 0.5, name: 'Lift' }],
  clarity_and_dehaze: [{ clarity: 25, dehaze: 10, name: 'Clarity' }, 'add_adjustment', { type: 'clarity', clarity: 25, dehaze: 10, name: 'Clarity' }],
  warm_or_cool: [{ to_kelvin: 7500, name: 'Warm' }, 'add_adjustment', { type: 'color_temperature', from_kelvin: 6500, to_kelvin: 7500, name: 'Warm' }],
  color_strength: [{ vibrance: 20, saturation: 0, name: 'Color' }, 'add_adjustment', { type: 'vibrance', vibrance: 20, saturation: 0, name: 'Color' }],
  shift_color: [
    { hue: -10, saturation: 15, lightness: 0, name: 'Water' },
    'add_adjustment',
    { type: 'hue_saturation', hue: -10, saturation: 15, lightness: 0, name: 'Water' }
  ],
  color_balance: [
    { range: 'shadows', cyan_red: -5, magenta_green: 0, yellow_blue: 8, name: 'Cast' },
    'add_adjustment',
    { type: 'color_balance', range: 'shadows', cyan_red: -5, magenta_green: 0, yellow_blue: 8, name: 'Cast' }
  ],
  black_and_white: [
    { reds: 40, yellows: 60, greens: 40, cyans: 60, blues: 20, magentas: 80 },
    'add_adjustment',
    { type: 'black_and_white', weights: { reds: 40, yellows: 60, greens: 40, cyans: 60, blues: 20, magentas: 80 } }
  ],
  select_area: [
    { shape: 'ellipse', ...box, feather_px: 120, combine: 'replace' },
    'select',
    { mode: 'ellipse', region, feather_px: 120, combine: 'replace' }
  ],
  select_outline: [
    { points: [[1, 1], [50, 1], [50, 40]], feather_px: 5, combine: 'add' },
    'select',
    { mode: 'polygon', points: [[1, 1], [50, 1], [50, 40]], feather_px: 5, combine: 'add' }
  ],
  select_color: [
    { color: '#3a7bd5', fuzziness: 40, feather_px: 10, combine: 'replace' },
    'select',
    { mode: 'color_range', color: '#3a7bd5', fuzziness: 40, feather_px: 10, combine: 'replace' }
  ],
  select_automatically: [{ what: 'sky', feather_px: 30, combine: 'replace' }, 'select', { mode: 'sky', feather_px: 30, combine: 'replace' }],
  select_object: [{ ...box, feather_px: 2, combine: 'subtract' }, 'select', { mode: 'object', region, feather_px: 2, combine: 'subtract' }],
  invert_selection: [{}, 'select', { mode: 'invert' }],
  deselect: [{}, 'select', { mode: 'none' }],
  remove_selected: [{}, 'retouch', { op: 'fill' }],
  crop: [box, 'crop', { region }],
  crop_to_shape: [
    { aspect: '16:9', keep_x: 5, keep_y: 6, keep_width: 70, keep_height: 80 },
    'crop',
    { aspect: '16:9', keep: [{ x: 5, y: 6, width: 70, height: 80 }] }
  ],
  straighten: [{ angle_degrees: -1.5 }, 'transform_image', { op: 'rotate', angle_degrees: -1.5 }],
  turn_photo: [{ turn: 'left' }, 'transform_image', { op: 'rotate', angle_degrees: -90 }],
  mirror_photo: [{ direction: 'horizontal' }, 'transform_image', { op: 'flip', direction: 'horizontal' }],
  sharpen: [{ amount: 400, radius_px: 0.2 }, 'develop', { op: 'adjust_layer', sharpening: { amount: 150, radius_px: 0.5 } }],
  change_layer: [
    { layer: 'Warm', opacity: 60, blend_mode: 'soft_light' },
    'layer',
    { op: 'set', layer: 'Warm', opacity: 60, blend_mode: 'soft_light' }
  ],
  delete_layer: [{ layer: 'Warm' }, 'layer', { op: 'delete', layer: 'Warm' }],
  undo: [{ steps: 2 }, 'history', { op: 'undo', steps: 2 }],
  remove_adjustment: [{ filter_id: 3515 }, 'manage_filters', { op: 'remove', filter_id: 3515 }],
  blank_canvas: [{ width: 1080, height: 1350, background: 'transparent' }, 'new_canvas', { width: 1080, height: 1350, fill: 'transparent' }],
  draw_font: [
    { first: 'marker', second: 'crayon', third: 'brush', words: 'Rosa & Finn' },
    'make_font',
    { op: 'draw', styles: [{ start: 'marker' }, { start: 'crayon' }, { start: 'brush' }], words: 'Rosa & Finn' }
  ],
  font_from_photo: [
    { document: 'ps:7', whose: 'mine', photo_text: 'Dear Finn', letters: 'as_in_photo', words: 'Rosa' },
    'make_font',
    { op: 'draw', document: 'ps:7', whose: 'mine', photo_text: 'Dear Finn', words: 'Rosa' }
  ],
  change_font: [
    { font: 'f1:B', changes: [{ setting: 'weight', value: 120 }, { setting: 'slant', value: '-4' }], letters: [{ letter: 'q', is: 'g' }, { letter: 'x', is: '' }] },
    'make_font',
    { op: 'change', font: 'f1:B', style: { weight: 120, slant: -4 }, letters: { q: 'g', x: null } }
  ],
  save_font: [{ font: 'f2:B', name: 'Rosa Marker' }, 'make_font', { op: 'save', font: 'f2:B', name: 'Rosa Marker' }],
  my_fonts: [{}, 'make_font', { op: 'list' }]
};

describe('small tools', () => {
  it('each make the one verb call they stand for, keeping the call id', () => {
    expect(Object.keys(CASES).sort()).toEqual(Object.keys(SMALL_TOOLS).sort());
    for (const [name, [args, verb, verbArgs]] of Object.entries(CASES)) {
      expect(toVerbCall({ id: `id-${name}`, name, args }), name).toEqual({ id: `id-${name}`, name: verb, args: verbArgs });
    }
  });

  it('turn a photo the way they say', () => {
    const angle = (turn: string) => toVerbCall({ id: 'c', name: 'turn_photo', args: { turn } }).args;
    expect(angle('right')).toEqual({ op: 'rotate', angle_degrees: 90 });
    expect(angle('upside_down')).toEqual({ op: 'rotate', angle_degrees: 180 });
  });

  it('leave out of a font what was left empty', () => {
    const args = (name: string, given: Record<string, unknown>) => toVerbCall({ id: 'c', name, args: given }).args;
    // The same look twice is one look: the font tool fills the free place with another take on it.
    expect(args('draw_font', { first: 'tall', second: 'tall', third: 'tall', words: ' ' })).toEqual({ op: 'draw', styles: [{ start: 'tall' }] });
    const photo = { document: '', whose: 'someone_else', photo_text: '', letters: 'joined', words: '' };
    expect(args('font_from_photo', photo)).toEqual({ op: 'draw', whose: 'someone_else', styles: [{ start: 'brush' }] });
    expect(args('change_font', { font: 'f1:A', changes: [{ setting: 'width', value: 0.9 }], letters: [] })).toEqual({
      op: 'change',
      font: 'f1:A',
      style: { width: 0.9 }
    });
  });

  it('say how narrow each kind of letters goes', () => {
    const { description } = SMALL_TOOLS.change_font;
    expect(description).toContain('width (1 normal, 1.35 wide; narrow is 0.55 for clean letters, 0.7 for marker and script, 0.8 for geometric)');
    expect(description).not.toContain('0.7 narrow');
  });

  it('change nothing of a font when an entry is no change, and say what one looks like', () => {
    const change = (changes: unknown, letters: unknown = []) => toVerbCall({ id: 'c', name: 'change_font', args: { font: 'f1:A', changes, letters } });
    const weight = { setting: 'weight', value: 120 };
    for (const bad of ['thin', null, ['weight', 120], { setting: 'weight' }, { setting: 'weight', value: 'bold' }, { setting: 'color', value: 1 }, { setting: null, value: 0.9 }]) {
      const out = change([weight, bad]);
      expect(out.name, JSON.stringify(bad)).toBe('change_font');
      expect(out.invalid).toMatch(/changes must be a list of \{"setting":"weight\|.*"value":"a number"\}.*Nothing was changed/);
    }
    expect(change([weight], [{ letter: 'q' }]).invalid).toContain('letters must be a list of {"letter":"text","is":"text"}');
    expect(change([], [{ letter: null, is: 'g' }]).invalid).toContain('letters must be a list of');
    expect(change([]).invalid).toBe('change_font needs something in changes or in letters. Nothing was changed.');
    expect(change([], [{ letter: 'x', is: null }]).args).toEqual({ op: 'change', font: 'f1:A', letters: { x: null } });
  });

  it('have no way to delete a font', () => {
    const ops = Object.values(SMALL_TOOLS).filter((t) => t.verb === 'make_font').map((t) => t.to({ op: 'delete' }).op);
    expect(ops).toEqual(['draw', 'draw', 'change', 'save', 'list']);
  });

  it('refuse a call missing a setting, naming every one it needs, and change nothing', () => {
    const out = toVerbCall({ id: 'c', name: 'blank_canvas', args: { background: 'white', height: null } });
    expect(out).toMatchObject({ id: 'c', name: 'blank_canvas', args: { background: 'white', height: null } });
    expect(out.invalid).toBe('blank_canvas needs width, height. Nothing was changed. Send the call again with every setting filled in.');
    // 0 is a setting, not a missing one.
    expect(toVerbCall({ id: 'c', name: 'exposure', args: { exposure: 0, name: 'x' } }).invalid).toBeUndefined();
  });

  it('pass only their own settings to the verb, so a call cannot choose the verb\u2019s action or its other settings', () => {
    const tone = { ...CASES.tone_and_color[0], op: 'adjust_file', file_path: 'C:/photos/raw.dng', editor_options: { x: 1 } };
    expect(toVerbCall({ id: 'c', name: 'tone_and_color', args: tone })).toEqual({
      id: 'c',
      name: 'develop',
      args: CASES.tone_and_color[2]
    });
    const levels = { ...CASES.levels[0], type: 'curves', cl_lut_name: 'x', editor_options: { gimp: 1 } };
    expect(toVerbCall({ id: 'c', name: 'levels', args: levels }).args).toEqual(CASES.levels[2]);
    const warm = { ...CASES.warm_or_cool[0], from_kelvin: 2000, type: 'curves' };
    expect(toVerbCall({ id: 'c', name: 'warm_or_cool', args: warm }).args).toEqual(CASES.warm_or_cool[2]);
    for (const [name, [args, verb, verbArgs]] of Object.entries(CASES)) {
      const out = toVerbCall({ id: 'c', name, args: { ...args, op: 'read_file', type: 'x', mode: 'x', file_path: 'x' } });
      expect(out, name).toEqual({ id: 'c', name: verb, args: verbArgs });
    }
  });

  it('refuse a setting that does not fit, and read a number sent as text', () => {
    expect(toVerbCall({ id: 'c', name: 'blank_canvas', args: { width: 1080, height: 1350, background: 'constructor' } }).invalid).toBe(
      'In blank_canvas, background must be one of white, black, transparent. Nothing was changed. Send the call again with every setting filled in.'
    );
    expect(toVerbCall({ id: 'c', name: 'sharpen', args: { amount: 'abc', radius_px: 1 } }).invalid).toMatch(/^In sharpen, amount must be a number\./);
    expect(toVerbCall({ id: 'c', name: 'undo', args: { steps: 1.5 } }).invalid).toMatch(/steps must be a whole number/);
    expect(toVerbCall({ id: 'c', name: 'curves', args: { points: '0,0', name: 'x' } }).invalid).toMatch(/points must be a list/);
    expect(toVerbCall({ id: 'c', name: 'delete_layer', args: { layer: 7 } }).invalid).toMatch(/layer must be text/);
    expect(toVerbCall({ id: 'c', name: 'exposure', args: { exposure: ' 0.5 ', name: 'Lift' } }).args).toEqual({
      type: 'exposure',
      exposure: 0.5,
      name: 'Lift'
    });
    // Missing and wrong together: both are named.
    expect(toVerbCall({ id: 'c', name: 'blank_canvas', args: { width: 'wide', background: 'white' } }).invalid).toBe(
      'blank_canvas needs height. In blank_canvas, width must be a number. Nothing was changed. Send the call again with every setting filled in.'
    );
  });

  it('are on only for Editmamei AI on the verb surface, and only then always loaded', () => {
    const on = smallToolsFor(VERBS, { editmameiAi: true, verbSurface: true });
    expect(on.small).toBe(true);
    expect(on.alwaysLoaded.sort()).toEqual(forEditor(false));
    expect(smallToolsFor(VERBS, { editmameiAi: true, verbSurface: true, liveFilters: true }).alwaysLoaded.sort()).toEqual(forEditor(true));
    for (const off of [
      smallToolsFor(VERBS, { editmameiAi: false, verbSurface: true }),
      smallToolsFor(VERBS, { editmameiAi: true, verbSurface: false })
    ]) {
      expect(off).toEqual({ specs: VERBS, small: false, alwaysLoaded: [] });
    }
    // The verb crop stays a verb, and is not always loaded, with small tools off.
    const perEditor = smallToolsFor([spec('ps_ping')], { editmameiAi: true, verbSurface: true });
    expect(perEditor).toEqual({ specs: [spec('ps_ping')], small: false, alwaysLoaded: [] });
  });

  it('leave any other call, and a call the provider already marked invalid, as it is', () => {
    const other: ToolCall = { id: 'c', name: 'make_graphic', args: { op: 'preview' } };
    expect(toVerbCall(other)).toBe(other);
    const broken: ToolCall = { id: 'c', name: 'crop', args: {}, invalid: 'not JSON' };
    expect(toVerbCall(broken)).toBe(broken);
    expect(isSmallTool('constructor')).toBe(false);
    expect(isSmallTool('__proto__')).toBe(false);
    expect(toVerbCall({ id: 'c', name: 'toString', args: {} }).name).toBe('toString');
  });

  it('are offered in place of the verbs they replace, with every setting required', () => {
    const offered = withSmallTools(VERBS);
    const names = offered.map((s) => s.name);
    // A replaced verb is gone, unless a small tool has its name (crop): then only the small tool's spec is there.
    for (const v of REPLACED_VERBS) {
      if (isSmallTool(v)) expect(offered.filter((s) => s.name === v).map((s) => s.description), v).toEqual([SMALL_TOOLS[v].description]);
      else expect(names, v).not.toContain(v);
    }
    // Kept: the verbs no small tool replaces, history for its checkpoints, manage_filters to list live filters, and
    // inspect for the photo's size.
    expect(names).toEqual(expect.arrayContaining(['open_photo', 'inspect', 'history', 'manage_filters', 'make_graphic', 'export_photo']));
    expect(smallToolNames(offered).sort()).toEqual(forEditor(false));
    for (const s of [...offered, ...withSmallTools(VERBS, { liveFilters: true })].filter((t) => isSmallTool(t.name))) {
      const schema = s.inputSchema as { properties: Record<string, unknown>; required: string[]; additionalProperties: boolean };
      expect(schema.required.sort(), s.name).toEqual(Object.keys(schema.properties).sort());
      expect(schema.additionalProperties).toBe(false);
    }
  });

  it('take an adjustment back by its filter id where adjustments are live filters, and by undo where they are layers', () => {
    const live = withSmallTools(VERBS, { liveFilters: true }).map((s) => s.name);
    expect(live).toContain('remove_adjustment');
    expect(live).not.toContain('undo');
    // A layer you made can still be deleted, and the live filters still listed.
    expect(live).toEqual(expect.arrayContaining(['delete_layer', 'manage_filters', 'history']));
    const layers = withSmallTools(VERBS).map((s) => s.name);
    expect(layers).toContain('undo');
    expect(layers).not.toContain('remove_adjustment');
    // Nothing calls an adjustment a layer, since in GIMP it is not one.
    for (const [name, t] of Object.entries(SMALL_TOOLS))
      if (t.verb === 'add_adjustment' && 'name' in t.settings) expect(String(t.settings.name.description), name).not.toMatch(/layer/i);
    expect(toVerbCall({ id: 'c', name: 'remove_adjustment', args: { filter_id: 'Black & White' } }).invalid).toMatch(/filter_id must be a number/);
  });

  it('are offered only for verbs the chat has, and leave another tool surface alone', () => {
    const some = withSmallTools([spec('preview'), spec('crop'), spec('export_photo')]);
    expect(some.map((s) => s.name)).toEqual(['export_photo', 'look', 'look_closer', 'crop', 'crop_to_shape']);
    const perEditor = [spec('ps_ping'), spec('ps_crop')];
    expect(withSmallTools(perEditor)).toEqual(perEditor);
  });
});

function scripted(replies: ProviderReply[]): Provider {
  let i = 0;
  return {
    id: 'openai-compatible',
    sendsImages: true,
    async complete() {
      return replies[Math.min(i++, replies.length - 1)];
    }
  };
}

describe('a turn with small tools', () => {
  const offered = withSmallTools(VERBS);
  const exposure: ToolCall = { id: 'e1', name: 'exposure', args: { exposure: 0.4, name: 'Lift' } };
  const deps = (replies: ProviderReply[], extra: Partial<TurnDeps> = {}): TurnDeps => ({
    provider: scripted(replies),
    system: 's',
    tools: offered,
    smallTools: true,
    runTool: async () => ({ text: 'done', images: [], isError: false }),
    ...extra
  });

  it('runs the verb call, while the card and the model keep the call as it was made', async () => {
    const ran: ToolCall[] = [];
    const history: ChatMsg[] = [{ role: 'user', text: 'brighter' }];
    const end = await runTurn(
      history,
      deps([{ text: '', toolCalls: [exposure] }, { text: 'Brighter.', toolCalls: [] }], {
        runTool: async (c) => {
          ran.push(c);
          return { text: 'Added.', images: [], isError: false };
        }
      }),
      new AbortController().signal
    );
    expect(end).toBe('done');
    expect(ran).toEqual([{ id: 'e1', name: 'add_adjustment', args: { type: 'exposure', exposure: 0.4, name: 'Lift' } }]);
    expect(history[1]).toMatchObject({ role: 'assistant', toolCalls: [exposure] });
    expect(history[2]).toMatchObject({ role: 'tool', callId: 'e1', name: 'exposure', args: exposure.args, text: 'Added.', pending: false });
  });

  it('asks about the verb call, and runs nothing when the person declines', async () => {
    const asked: ToolCall[] = [];
    let ran = 0;
    const history: ChatMsg[] = [{ role: 'user', text: 'brighter' }];
    await runTurn(
      history,
      deps([{ text: '', toolCalls: [exposure] }, { text: 'OK.', toolCalls: [] }], {
        needsApproval: (c) => {
          asked.push(c);
          return c.name === 'add_adjustment' ? { destructive: false, everyTime: true } : null;
        },
        approve: async (c) => {
          asked.push(c);
          return false;
        },
        runTool: async () => {
          ran++;
          return { text: '', images: [], isError: false };
        }
      }),
      new AbortController().signal
    );
    expect(asked.map((c) => c.name)).toEqual(['add_adjustment', 'add_adjustment']);
    expect(ran).toBe(0);
    expect(history[2]).toMatchObject({ name: 'exposure', text: 'The user declined this action.', isError: true, approval: { state: 'denied' } });
  });

  it('is refused by Plan mode through the verb, as a call to the verb is', async () => {
    const history: ChatMsg[] = [{ role: 'user', text: 'brighter' }];
    await runTurn(
      history,
      deps([{ text: '', toolCalls: [exposure] }, { text: 'Here is the plan.', toolCalls: [] }], {
        // As Desktop's runner does in Plan mode: a call that can change the photo is turned down by its tool's name.
        runTool: async (c) =>
          c.name === 'add_adjustment'
            ? { text: `Plan mode is on, so "${c.name}" was not run: it can change the photo.`, images: [], isError: true }
            : { text: 'ok', images: [], isError: false }
      }),
      new AbortController().signal
    );
    expect(history[2]).toMatchObject({ name: 'exposure', isError: true, text: 'Plan mode is on, so "add_adjustment" was not run: it can change the photo.' });
  });

  it('refuses a call missing a setting without running it, and pauses after three in a row', async () => {
    let ran = 0;
    const half: ToolCall = { id: 'b', name: 'blank_canvas', args: { background: 'white' } };
    const history: ChatMsg[] = [{ role: 'user', text: 'a card' }];
    const end = await runTurn(
      history,
      deps(
        [
          { text: '', toolCalls: [{ ...half, id: 'b1' }] },
          { text: '', toolCalls: [{ ...half, id: 'b2', args: { background: 'black' } }] },
          { text: '', toolCalls: [{ ...half, id: 'b3', args: { background: 'transparent' } }] }
        ],
        {
          maxFailures: 3,
          runTool: async () => {
            ran++;
            return { text: '', images: [], isError: false };
          }
        }
      ),
      new AbortController().signal
    );
    expect(ran).toBe(0);
    expect(history[2]).toMatchObject({ name: 'blank_canvas', isError: true, text: expect.stringMatching(/^blank_canvas needs width, height\./) });
    expect(end).toBe('stuck');
    expect(history.at(-1)).toMatchObject({ role: 'notice', text: expect.stringContaining('"blank_canvas" failed 3 times in a row') });
  });

  it('without small tools on, a small tool name is unknown and nothing runs', async () => {
    let ran = 0;
    const history: ChatMsg[] = [{ role: 'user', text: 'brighter' }];
    await runTurn(
      history,
      deps([{ text: '', toolCalls: [exposure] }, { text: 'OK.', toolCalls: [] }], {
        tools: VERBS,
        smallTools: false,
        runTool: async () => {
          ran++;
          return { text: '', images: [], isError: false };
        }
      }),
      new AbortController().signal
    );
    expect(ran).toBe(0);
    expect(history[2]).toMatchObject({ name: 'exposure', isError: true, text: expect.stringContaining('Unknown tool "exposure"') });
  });
});
