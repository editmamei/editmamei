/**
 * Turn one old per-editor call into the verb call that does exactly the same thing, for
 * `editmamei migrate` and step lists. Only exact conversions: when the verb would map an argument
 * differently, or the call depends on something the verb layer handles its own way (GIMP's
 * selection channel), the call is kept under its old name, which still runs inside run_steps.
 */
import { CORE_VERBS, GENERATED, RENAMED_TOOLS } from './catalog.js';
import { checkVerbArgs } from './check-args.js';
import { listsOpFields } from './define.js';
import {
  keep,
  ltrbRegion,
  only,
  rgbHex,
  to,
  withDocument,
  type Converted,
} from './convert-util.js';
import { FAMILY_CONVERSIONS } from './families/index.js';
import { BW_DEFAULTS } from './families/fields.js';
import { FILTER_PRESETS, GRADIENT_PRESETS } from './families/core/spec.js';
import { prefixOf } from './editors.js';
import type { EditorId, NativeSource } from './types.js';

export type { Converted } from './convert-util.js';

const EDITOR_OF: Record<string, EditorId> = { ps: 'photoshop', gimp: 'gimp', pc: 'photocraft' };

function editorOf(tool: string): EditorId | undefined {
  return EDITOR_OF[tool.split('_')[0]];
}

/**
 * plan_edit: the tool's op defaults to plan, its photo is `id` / `ids` (Photoshop) or `image` / `images`
 * (GIMP), and a photo named for op=find is refused there, so such a call is kept as it is.
 */
function planEdit(editor: EditorId, a: Record<string, unknown>): Converted | undefined {
  const one = editor === 'gimp' ? 'image' : 'id';
  const many = editor === 'gimp' ? 'images' : 'ids';
  const op = a.op ?? 'plan';
  if (op === 'find' && (a[one] !== undefined || a[many] !== undefined)) return undefined;
  const out: Record<string, unknown> = { ...a, op };
  const tag = (id: unknown) => `${prefixOf(editor)}:${String(id)}`;
  if (out[one] !== undefined) {
    out.document = tag(out[one]);
    delete out[one];
  }
  if (Array.isArray(out[many])) {
    out.documents = (out[many] as unknown[]).map(tag);
    delete out[many];
  }
  return to('plan_edit', out);
}

/** The old tool's curves presets, by the verb's names. */
const CURVES_PRESET: Record<string, string> = {
  linear: 'linear',
  sCurveLight: 's_curve_light',
  sCurveMedium: 's_curve_medium',
  sCurveStrong: 's_curve_strong',
};

const COLOR_BALANCE = /^cb_(shadows|midtones|highlights)_(cyan_red|magenta_green|yellow_blue)$/;

const BW_OLD_FIELDS = Object.keys(BW_DEFAULTS).map((f) => `bw_${f}`);

/** The old tool's tint: hue and saturation at full brightness, as "#rrggbb". */
export function hsbHex(hue: number, saturation: number): string {
  let h = hue / 360;
  if (h < 0) h += 1;
  const s = saturation / 100;
  const i = Math.floor(h * 6);
  const f = h * 6 - i;
  const p = 1 - s;
  const q = 1 - f * s;
  const t = 1 - (1 - f) * s;
  const rgb = [
    [1, t, p],
    [q, 1, p],
    [p, 1, t],
    [p, q, 1],
    [t, p, 1],
    [1, p, q],
  ][((i % 6) + 6) % 6];
  return (
    '#' +
    rgb
      .map((c) =>
        Math.round(c * 255)
          .toString(16)
          .padStart(2, '0')
      )
      .join('')
  );
}

/**
 * Hand conversions for the tools the hand-written verbs normalize. Each returns undefined when the
 * verb would do something different: an undo counted in history states rather than verb calls, or
 * a field it has no place for.
 */
const HAND: Record<string, (a: Record<string, unknown>) => Converted | undefined> = {
  ps_add_adjustment_layer(a) {
    const name = a.name !== undefined ? { name: a.name } : {};
    switch (a.type) {
      case 'curves': {
        // The old tool drew a preset S-curve, medium by default.
        if (!only(a, ['type', 'name', 'curves_preset'])) return undefined;
        const preset = CURVES_PRESET[String(a.curves_preset ?? 'sCurveMedium')];
        return preset ? to('add_adjustment', { type: 'curves', ...name, preset }) : undefined;
      }
      case 'levels':
        return only(a, ['type', 'name', 'black_point', 'white_point', 'gamma'])
          ? to('add_adjustment', {
              type: 'levels',
              ...name,
              ...(a.black_point !== undefined ? { in_low: a.black_point } : {}),
              ...(a.white_point !== undefined ? { in_high: a.white_point } : {}),
              ...(a.gamma !== undefined ? { gamma: a.gamma } : {}),
            })
          : undefined;
      case 'exposure':
        return only(a, ['type', 'name', 'exp_exposure', 'exp_offset', 'exp_gamma'])
          ? to('add_adjustment', {
              type: 'exposure',
              ...name,
              exposure: a.exp_exposure ?? 0,
              ...(a.exp_offset !== undefined ? { offset: a.exp_offset } : {}),
              ...(a.exp_gamma !== undefined ? { gamma: a.exp_gamma } : {}),
            })
          : undefined;
      case 'vibrance':
        return only(a, ['type', 'name', 'vib_vibrance', 'vib_saturation'])
          ? to('add_adjustment', {
              type: 'vibrance',
              ...name,
              vibrance: a.vib_vibrance ?? 0,
              ...(a.vib_saturation !== undefined ? { saturation: a.vib_saturation } : {}),
            })
          : undefined;
      case 'brightness_contrast':
        return only(a, ['type', 'name', 'brightness', 'contrast'])
          ? to('add_adjustment', { ...a })
          : undefined;
      case 'hue_saturation':
        return only(a, ['type', 'name', 'hue', 'saturation', 'lightness'])
          ? to('add_adjustment', { ...a })
          : undefined;
      case 'invert':
        return only(a, ['type', 'name']) ? to('add_adjustment', { ...a }) : undefined;
      case 'color_balance': {
        // The verb moves one tonal range per call.
        const moves = Object.keys(a).filter((k) => a[k] !== undefined && COLOR_BALANCE.test(k));
        const ranges = new Set(moves.map((k) => COLOR_BALANCE.exec(k)![1]));
        const others = Object.keys(a).filter(
          (k) =>
            a[k] !== undefined &&
            !moves.includes(k) &&
            !['type', 'name', 'cb_preserve_luminosity'].includes(k)
        );
        if (ranges.size !== 1 || others.length) return undefined;
        const range = [...ranges][0];
        const out: Record<string, unknown> = { type: 'color_balance', ...name, range };
        for (const k of moves) out[COLOR_BALANCE.exec(k)![2]] = a[k];
        if (a.cb_preserve_luminosity !== undefined)
          out.preserve_luminosity = a.cb_preserve_luminosity;
        return to('add_adjustment', out);
      }
      case 'clarity_dehaze':
        return only(a, ['type', 'name', 'cd_clarity', 'cd_dehaze']) &&
          (a.cd_clarity !== undefined || a.cd_dehaze !== undefined)
          ? to('add_adjustment', {
              type: 'clarity',
              ...name,
              ...(a.cd_clarity !== undefined ? { clarity: a.cd_clarity } : {}),
              ...(a.cd_dehaze !== undefined ? { dehaze: a.cd_dehaze } : {}),
            })
          : undefined;
      case 'black_and_white': {
        if (
          !only(a, [
            'type',
            'name',
            ...BW_OLD_FIELDS,
            'bw_tint',
            'bw_tint_hue',
            'bw_tint_saturation',
          ])
        )
          return undefined;
        const weights = Object.fromEntries(
          Object.keys(BW_DEFAULTS)
            .filter((f) => a[`bw_${f}`] !== undefined)
            .map((f) => [f, a[`bw_${f}`]])
        );
        const tint =
          a.bw_tint === true
            ? hsbHex(Number(a.bw_tint_hue ?? 220), Number(a.bw_tint_saturation ?? 25))
            : undefined;
        return to('add_adjustment', {
          type: 'black_and_white',
          ...name,
          ...(Object.keys(weights).length ? { weights } : {}),
          ...(tint ? { tint } : {}),
        });
      }
      case 'channel_mixer': {
        const mono = a.cm_monochrome === true;
        const outs = mono ? ['gray'] : ['r', 'g', 'b'];
        const known = ['type', 'name', 'cm_monochrome'];
        const mix = (o: string) => {
          const m: Record<string, unknown> = {};
          for (const [k, name] of [
            ['from_r', 'red'],
            ['from_g', 'green'],
            ['from_b', 'blue'],
            ['constant', 'constant'],
          ] as const) {
            const key = `cm_${o}_${k}`;
            known.push(key);
            if (a[key] !== undefined) m[name] = a[key];
          }
          return m;
        };
        const mixes = Object.fromEntries(['r', 'g', 'b', 'gray'].map((o) => [o, mix(o)] as const));
        // Only the outputs the mode uses; the old tool ignored the others.
        if (!only(a, known)) return undefined;
        if (
          ['r', 'g', 'b', 'gray'].some((o) => !outs.includes(o) && Object.keys(mixes[o]).length)
        ) {
          return undefined;
        }
        const names = { r: 'red', g: 'green', b: 'blue', gray: 'gray' } as const;
        const sets = Object.fromEntries(
          outs
            .filter((o) => Object.keys(mixes[o]).length)
            .map((o) => [names[o as keyof typeof names], mixes[o]] as const)
        );
        return to('add_adjustment', {
          type: 'channel_mixer',
          ...name,
          ...(mono ? { monochrome: true } : {}),
          ...sets,
        });
      }
      case 'posterize':
        return only(a, ['type', 'name', 'pos_levels']) && a.pos_levels !== undefined
          ? to('add_adjustment', { type: 'posterize', ...name, levels_count: a.pos_levels })
          : undefined;
      case 'threshold':
        return only(a, ['type', 'name', 'thr_level']) && a.thr_level !== undefined
          ? to('add_adjustment', { type: 'threshold', ...name, level: a.thr_level })
          : undefined;
      case 'photo_filter': {
        // The old tool's preset won over its color; with neither, warming 85 (the verb's default).
        if (
          !only(a, [
            'type',
            'name',
            'pf_preset',
            'pf_color_hex',
            'pf_density',
            'pf_preserve_luminosity',
          ])
        )
          return undefined;
        const preset = typeof a.pf_preset === 'string' ? a.pf_preset : undefined;
        if (preset !== undefined && !(preset in FILTER_PRESETS)) return undefined;
        return to('add_adjustment', {
          type: 'photo_filter',
          ...name,
          ...(preset !== undefined
            ? { preset }
            : a.pf_color_hex !== undefined
              ? { color: a.pf_color_hex }
              : {}),
          ...(a.pf_density !== undefined ? { density: a.pf_density } : {}),
          ...(a.pf_preserve_luminosity !== undefined
            ? { preserve_luminosity: a.pf_preserve_luminosity }
            : {}),
        });
      }
      case 'gradient_map': {
        if (
          !only(a, [
            'type',
            'name',
            'gm_preset',
            'gm_stops',
            'gm_tint_color_hex',
            'gm_reverse',
            'gm_dither',
          ])
        )
          return undefined;
        const flags = {
          ...(a.gm_reverse !== undefined ? { reverse: a.gm_reverse } : {}),
          ...(a.gm_dither !== undefined ? { dither: a.gm_dither } : {}),
        };
        if (Array.isArray(a.gm_stops) && a.gm_stops.length) {
          const stops = (a.gm_stops as Record<string, unknown>[]).map((st) =>
            st && (st.midpoint === undefined || st.midpoint === 50)
              ? {
                  color: rgbHex(st.red, st.green, st.blue),
                  at: Number(st.location),
                }
              : undefined
          );
          return stops.every(Boolean)
            ? to('add_adjustment', { type: 'gradient_map', ...name, stops, ...flags })
            : undefined;
        }
        const preset = String(a.gm_preset ?? 'black_to_white');
        if (preset === 'tint') {
          return to('add_adjustment', {
            type: 'gradient_map',
            ...name,
            stops: [
              { color: '#000000', at: 0 },
              { color: String(a.gm_tint_color_hex ?? '#5588CC').toLowerCase(), at: 50 },
              { color: '#ffffff', at: 100 },
            ],
            ...flags,
          });
        }
        return preset in GRADIENT_PRESETS
          ? to('add_adjustment', { type: 'gradient_map', ...name, preset, ...flags })
          : undefined;
      }
      case 'color_lookup':
        // Only 3D LUTs (the default) are the verb's; abstract and device-link profiles are not.
        return only(a, ['type', 'name', 'cl_lut_name', 'cl_lut_type']) &&
          typeof a.cl_lut_name === 'string' &&
          (a.cl_lut_type === undefined || a.cl_lut_type === '3dlut')
          ? to('add_adjustment', { type: 'color_lookup', ...name, lut: a.cl_lut_name })
          : undefined;
    }
    return undefined;
  },
  ps_select_by_reference: (a) =>
    (a.target === 'sky' || a.target === 'subject') && only(a, ['target'])
      ? to('select', { mode: a.target })
      : undefined,
  ps_select_object(a) {
    const combine = a.selection_type !== undefined ? { combine: a.selection_type } : {};
    if (typeof a.label === 'string' && only(a, ['label', 'pick', 'selection_type'])) {
      return to('select', {
        mode: 'named_object',
        label: a.label,
        ...(a.pick !== undefined ? { which: a.pick } : {}),
        ...combine,
      });
    }
    if (Array.isArray(a.box) && a.box.length === 4 && only(a, ['box', 'selection_type'])) {
      const region = ltrbRegion(a.box[0], a.box[1], a.box[2], a.box[3]);
      return region ? to('select', { mode: 'object', region, ...combine }) : undefined;
    }
    return undefined;
  },
  ps_select_subject_instance: (a) =>
    only(a, ['label', 'which'])
      ? to('select', {
          mode: 'named_object',
          label: a.label ?? 'person',
          ...(a.which !== undefined ? { which: String(a.which) } : {}),
        })
      : undefined,
  ps_plan_edit: (a) => planEdit('photoshop', a),
  gimp_plan_edit: (a) => planEdit('gimp', a),
  ps_my_mindset: (a) => to('my_mindset', { ...a }),
  gimp_my_mindset: (a) => to('my_mindset', { ...a }),
  ps_edit_photo_set: (a) => to('edit_set', { ...a, editor: 'photoshop' }),
  gimp_edit_photo_set: (a) => to('edit_set', { ...a, editor: 'gimp' }),
  ps_warp_layer: (a) =>
    a.mode === 'style' || a.mode === 'mesh' ? to('warp_layer', { ...a }) : undefined,
  ps_delete_layer: (a) =>
    only(a, ['name'])
      ? to('layer', { op: 'delete', ...(a.name ? { layer: a.name } : {}) })
      : undefined,
  ps_create_layer: (a) =>
    only(a, ['name'])
      ? to('layer', { op: 'create', ...(a.name ? { name: a.name } : {}) })
      : undefined,
  ps_duplicate_layer: (a) =>
    only(a, ['new_name'])
      ? to('layer', { op: 'duplicate', ...(a.new_name ? { name: a.new_name } : {}) })
      : undefined,
  ps_move_layer_to_position(a) {
    if (!only(a, ['position', 'target_layer_name', 'layer_to_move'])) return undefined;
    const position = String(a.position).toLowerCase();
    const relative = position === 'above' || position === 'below';
    if (relative && typeof a.target_layer_name !== 'string') return undefined;
    return to('layer', {
      op: 'reorder',
      position,
      ...(a.layer_to_move !== undefined ? { layer: a.layer_to_move } : {}),
      ...(relative ? { relative_to: a.target_layer_name } : {}),
    });
  },
  ps_merge(a) {
    if (!only(a, ['mode'])) return undefined;
    const op = { down: 'merge_down', visible: 'merge_visible', flatten: 'flatten' }[String(a.mode)];
    return op ? to('layer', { op }) : undefined;
  },
  ps_document: (a) =>
    a.op === 'list' && only(a, ['op']) ? to('inspect', { what: 'documents' }) : undefined,

  gimp_close_document: (a) =>
    only(a, ['image']) ? to('close_photo', withDocument('gimp', a)) : undefined,
  gimp_get_preview: (a) =>
    only(a, ['image', 'max_px', 'region']) ? to('preview', withDocument('gimp', a)) : undefined,
  gimp_save_xcf: (a) =>
    only(a, ['image', 'file_path', 'overwrite']) && /\.xcf$/i.test(String(a.file_path))
      ? to('export_photo', withDocument('gimp', a))
      : undefined,
  gimp_checkpoint(a) {
    if (a.op === 'create' && only(a, ['op', 'image']))
      return to('history', withDocument('gimp', { ...a, op: 'checkpoint' }));
    if ((a.op === 'restore' || a.op === 'delete') && only(a, ['op', 'image', 'checkpoint_id']))
      return to('history', withDocument('gimp', a));
    return undefined;
  },
};

// The old adjustment tool's own placement and mask flags ride along on any exact conversion.
const adjustmentBody = HAND.ps_add_adjustment_layer;
HAND.ps_add_adjustment_layer = (a) => {
  // Nesting in the active group needs that group's name, which a call can't know.
  if (a.into_active_group !== undefined) return undefined;
  if (a.type === 'grain') {
    if (!only(a, ['type', 'grain_amount', 'grain_size', 'grain_roughness'])) return undefined;
    return to('add_effect', {
      type: 'grain',
      ...(a.grain_size !== undefined ? { grain_size: a.grain_size } : {}),
      ...(a.grain_amount !== undefined ? { amount: a.grain_amount } : {}),
      ...(a.grain_roughness !== undefined ? { roughness: a.grain_roughness } : {}),
    });
  }
  const { clip_to_below, mask_from_selection, mask_inverted, ...core } = a;
  const c = adjustmentBody(core);
  if (!c || !c.exact) return c;
  return to(c.verb, {
    ...c.args,
    ...(clip_to_below !== undefined ? { clip_to_below } : {}),
    ...(mask_from_selection !== undefined ? { mask_from_selection } : {}),
    ...(mask_inverted !== undefined ? { invert_mask: mask_inverted } : {}),
  });
};

/** Old tools with no exact verb call, and why. */
const NO_VERB: Record<string, string> = {
  ps_select_layer: 'verbs name their layer on each call (layer); it still runs as is',
  ps_undo: 'it counts history states, and history undo counts verb calls; it still runs as is',
  ps_redo: 'it counts history states, and history redo counts verb calls; it still runs as is',
};

/** The native source for an old tool and value, if the verb offers it as a native op. */
function nativeFor(
  tool: string,
  args: Record<string, unknown>
): { verb: string; field: string; op: string; src: NativeSource } | undefined {
  for (const v of CORE_VERBS) {
    for (const src of v.native ?? []) {
      if (src.tool !== tool || !v.opField) continue;
      if (!src.field) return { verb: v.name, field: v.opField, op: src.op!, src };
      const value = args[src.field];
      if (typeof value !== 'string' || src.exclude?.includes(value)) continue;
      const name = `${src.prefix ?? ''}${src.snake ? value.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`) : value}`;
      // A value the verb normalizes under the same name maps its fields its own way.
      if (v.ops.some((o) => o.name === name)) continue;
      return { verb: v.name, field: v.opField, op: name, src };
    }
  }
  return undefined;
}

/**
 * A conversion to a verb in the new form must be a call that verb takes: the same check a live
 * call meets. One that fails is kept under its old name instead of handed over broken.
 */
function checked(tool: string, c: Converted): Converted {
  if (!c.exact) return c;
  const verb = CORE_VERBS.find((v) => v.name === c.verb);
  if (!verb || !listsOpFields(verb)) return c;
  const op = verb.opField ? String(c.args[verb.opField]) : verb.ops[0]?.name;
  if (!verb.ops.some((o) => o.name === op)) {
    return keep(tool, 'the verb has no op for this; it still runs as is');
  }
  try {
    checkVerbArgs(verb, op!, c.args);
    return c;
  } catch {
    return keep(tool, 'its values fall outside what the verb takes; it still runs as is');
  }
}

export function convertCall(tool: string, args: Record<string, unknown> = {}): Converted {
  if (Object.hasOwn(RENAMED_TOOLS, tool)) return to(RENAMED_TOOLS[tool], { ...args });
  const editor = editorOf(tool);
  if (!editor) return keep(tool, 'not a per-editor tool');

  const hand = (FAMILY_CONVERSIONS[tool] ?? HAND[tool])?.(args);
  if (hand) return checked(tool, hand);
  if (NO_VERB[tool]) return keep(tool, NO_VERB[tool]);

  const native = nativeFor(tool, args);
  if (native) {
    const out = withDocument(editor, args);
    if (native.src.field) delete out[native.src.field];
    return to(native.verb, { [native.field]: native.op, ...out });
  }

  const g = GENERATED.find((x) => Object.values(x.from).includes(tool));
  if (g) {
    const out = withDocument(editor, args);
    const own = g.opFields?.[editor];
    const primary = g.opFields?.[Object.keys(g.from)[0] as EditorId];
    if (own && primary && own !== primary && own in out) {
      out[primary] = out[own];
      delete out[own];
    }
    return to(g.name, out);
  }

  if (HAND[tool] || FAMILY_CONVERSIONS[tool])
    return keep(tool, 'uses options the verb maps differently; it still runs as is');
  return keep(tool, 'no verb runs this exactly yet; it still runs as is');
}
