/**
 * The verbs of core/spec.ts in GIMP. GIMP's tools take the image id directly, and a selection is a saved
 * channel (adapters/gimp-state.ts): each select writes a fresh one, and adjustments and masks made
 * while it is current are confined to it, the way Photoshop confines them to its live selection.
 */
import type { ToolResult } from '../../../core/tool-registry.js';
import { VerbError, type AdapterBindings, type BindContext, type Binding } from '../../types.js';
import { brightnessContrastPoints, colorBalanceCurves } from '../../adapters/tone-curves.js';
import {
  docIdFor,
  editorLabelFor,
  extOf,
  must,
  ok,
  pick,
  refuseFields,
  sc,
  withFields,
} from '../../adapters/util.js';
import {
  channelUsed,
  freshSelectionChannel,
  gimpSelection,
  markChannelUsed,
  moveGimpImage,
  setGimpSelection,
} from '../../adapters/gimp-state.js';
import { BW_DEFAULTS } from '../fields.js';
import { describeGimpLayer, flattenGimpLayers } from './gimp-read.js';
import { developAndOpen } from '../../raw-develop.js';
import { rawExtension } from '../../../raw/libraw.js';
import { RAW_DEVELOP_CALL_BUDGET_MS } from '../../../utils/operation-timeouts.js';

const E = 'gimp' as const;

type Args = Record<string, unknown>;
type Region = { x: number; y: number; width: number; height: number };

const bind = (tool: string, run: Binding['run'], extra: Partial<Binding> = {}): Binding => ({
  tool,
  run,
  ...extra,
});

function image(ctx: BindContext): number {
  if (!ctx.doc) throw new VerbError(`No ${editorLabelFor(ctx, 'GIMP')} document.`, 'no_document');
  return Number(ctx.doc.id);
}

/** Delete a selection channel nothing depends on any more. Never fails the call. */
async function dropChannel(ctx: BindContext, img: number, channel: string | undefined) {
  if (!channel || channelUsed(String(img), channel)) return;
  await ctx.invoke('gimp_modify_selection', { image: img, channel, op: 'delete' });
}

// ── select ──────────────────────────────────────────────────────────────────

/** The shape fields of one select call, in gimp_select's terms. */
function shapeArgs(a: Args, ctx: BindContext): Args {
  const label = editorLabelFor(ctx, 'GIMP');
  switch (a.mode) {
    case 'all':
      return { mode: 'all' };
    case 'rectangle':
    case 'ellipse': {
      const r = a.region as Region;
      return { mode: a.mode, x: r.x, y: r.y, width: r.width, height: r.height };
    }
    case 'polygon':
      return { mode: 'polygon', points: a.points };
    case 'color_range':
      // Photoshop's fuzziness 0-200 onto GIMP's threshold 0-255: calibrated, not exact.
      return {
        mode: 'color_range',
        color: a.color,
        threshold: Math.round((Number(a.fuzziness ?? 40) * 255) / 200),
      };
    case 'magic_wand': {
      if (a.contiguous === false) {
        throw new VerbError(
          `${label}'s magic wand takes connected pixels only. For every similar pixel, use mode color_range.`,
          'unsupported_field',
          { editor: E, fields: ['contiguous'] }
        );
      }
      const [x, y] = a.point as number[];
      return {
        mode: 'magic_wand',
        x,
        y,
        threshold: Number(a.tolerance ?? 32),
        ...(a.sample_all_layers !== undefined ? { sample_merged: a.sample_all_layers } : {}),
      };
    }
    case 'layer_pixels':
      return { mode: 'alpha', layer: a.layer };
  }
  throw new VerbError(`${label} can't select mode ${String(a.mode)} here.`, 'unsupported_op', {
    editor: E,
  });
}

/** The tool a mode is offered through, where it is not gimp_select. */
const SELECT_TOOL: Record<string, string> = {
  invert: 'gimp_modify_selection',
  object: 'gimp_select_object',
  named_object: 'gimp_select_object',
  subject: 'gimp_select_object',
  sky: 'gimp_select_object',
};

const select = (mode: string): Binding =>
  bind(
    SELECT_TOOL[mode] ?? 'gimp_select',
    async (a, ctx) => {
      if (a.anti_alias !== undefined) {
        throw new VerbError(
          `${editorLabelFor(ctx, 'GIMP')}'s selections have no anti-alias switch: leave anti_alias out.`,
          'unsupported_field',
          { editor: E, fields: ['anti_alias'] }
        );
      }
      if ((mode === 'sky' || mode === 'subject') && a.sample_all_layers === false) {
        throw new VerbError(
          `${editorLabelFor(ctx, 'GIMP')} finds the ${mode} in the whole photo: leave sample_all_layers out.`,
          'unsupported_field',
          { editor: E, fields: ['sample_all_layers'] }
        );
      }
      const img = image(ctx);
      const key = String(img);
      const prev = gimpSelection(key);
      if (mode === 'none') {
        setGimpSelection(key, undefined);
        await dropChannel(ctx, img, prev);
        return ok('Selection cleared: later edits apply to the whole layer.', {
          has_selection: false,
        });
      }
      if (mode === 'invert' && !prev) {
        throw new VerbError('Nothing is selected to invert.', 'bad_input');
      }
      const fresh = freshSelectionChannel();
      // An object comes as a channel of its own first, then meets the current selection like any shape.
      const cut = SELECT_TOOL[mode] === 'gimp_select_object' ? freshSelectionChannel() : undefined;
      let found;
      if (cut) {
        const o = await ctx.invoke('gimp_select_object', {
          image: img,
          name: cut,
          ...(mode === 'object'
            ? { region: a.region }
            : mode === 'sky' || mode === 'subject'
              ? { [mode]: true }
              : pick(a, 'label', 'which')),
        });
        if (o.isError) return o;
        found = pick(sc(o), 'found', 'mask_quality', 'hair_edge_px');
      }
      let r;
      try {
        if (mode === 'invert') {
          r = await ctx.invoke('gimp_modify_selection', {
            image: img,
            channel: prev,
            op: 'invert',
            output: fresh,
          });
        } else {
          const combine = String(a.combine ?? 'replace');
          // The new shape meets a copy of the current selection, never the channel a filter may use.
          if (combine !== 'replace' && prev) {
            await must(ctx, 'gimp_select', {
              image: img,
              mode: 'channel',
              source: prev,
              name: fresh,
            });
          }
          r = await ctx.invoke('gimp_select', {
            image: img,
            name: fresh,
            ...(cut ? { mode: 'channel', source: cut } : shapeArgs(a, ctx)),
            ...(combine !== 'replace' ? { combine } : {}),
            ...pick(a, 'feather_px', 'invert'),
          });
        }
      } finally {
        await dropChannel(ctx, img, cut);
      }
      if (r.isError) {
        await dropChannel(ctx, img, fresh);
        return r;
      }
      setGimpSelection(key, fresh);
      await dropChannel(ctx, img, prev);
      return withFields(r, { has_selection: true, ...found });
    },
    mode in SELECT_TOOL ? { needs: ['gimp_select', 'gimp_modify_selection'] } : {}
  );

// ── add_adjustment ──────────────────────────────────────────────────────────

const ADJ_FIELDS: Record<string, string[]> = {
  curves: ['channel', 'points'],
  levels: ['channel', 'in_low', 'in_high', 'gamma', 'out_low', 'out_high'],
  exposure: ['exposure'],
  hue_saturation: ['hue', 'saturation', 'lightness'],
  vibrance: ['vibrance'],
  saturation: ['scale'],
  color_temperature: ['from_kelvin', 'to_kelvin'],
  clarity: ['clarity'],
  invert: [],
  black_and_white: [],
  photo_filter: ['color', 'density', 'preserve_luminosity'],
};

/** Shared fields GIMP has no control for, by type: refused rather than dropped. */
const NO_GIMP_FIELD: Record<string, string[]> = { exposure: ['gamma'], clarity: ['dehaze'] };

/**
 * The call's fields in gimp_add_adjustment's own terms. Photoshop's exposure offset is added after
 * the exposure scales the light; GIMP subtracts its black level before, so black level is
 * -offset / 2^exposure, within GIMP's ±0.1. Vibrance's saturation, a -100..100 slider in Photoshop,
 * is a multiplier in GIMP (1 leaves it).
 */
function gimpAdjustmentArgs(type: string, a: Args, ctx: BindContext): Args {
  const no = (NO_GIMP_FIELD[type] ?? []).filter((k) => a[k] !== undefined);
  if (no.length) {
    throw new VerbError(
      `${editorLabelFor(ctx, 'GIMP')} has no ${no.join(' or ')} for ${type}: leave ${no.length > 1 ? 'them' : 'it'} out.`,
      'unsupported_field',
      { editor: E, fields: no }
    );
  }
  // Clarity is a high-pass there, which can only add contrast.
  if (type === 'clarity' && Number(a.clarity) < 0) {
    throw new VerbError(
      `${editorLabelFor(ctx, 'GIMP')} takes clarity 0 to 100: below 0, which softens, is not in it. To soften, use add_effect type=surface_blur.`,
      'unsupported_field',
      { editor: E, fields: ['clarity'] }
    );
  }
  const out = pick(a, ...ADJ_FIELDS[type]);
  if (type === 'exposure' && a.offset !== undefined) {
    const black = -Number(a.offset) / 2 ** Number(a.exposure ?? 0);
    out.black_level = Math.round(Math.max(-0.1, Math.min(0.1, black)) * 1e6) / 1e6;
  }
  if (type === 'vibrance' && a.saturation !== undefined) {
    out.saturation = Math.max(0, 1 + Number(a.saturation) / 100);
  }
  return out;
}

const LUMINANCE = [0.2126, 0.7152, 0.0722];

/**
 * Photoshop's six black-and-white weights as GIMP's mono mixer's three channel weights. A pure hue
 * grays to the sum of the channels in it (yellow = red + green), so the three are the least-squares
 * fit to the six; the fit's change from Photoshop's defaults is added to luminance, where the
 * defaults land (GIMP's desaturate).
 */
export function monoMixerWeights(w: Record<string, number>): [number, number, number] {
  const fit = (v: Record<string, number>) => {
    const p = (k: string) => (v[k] ?? BW_DEFAULTS[k]) / 100;
    const s = [
      p('reds') + p('yellows') + p('magentas'),
      p('greens') + p('yellows') + p('cyans'),
      p('blues') + p('cyans') + p('magentas'),
    ];
    const sum = s[0] + s[1] + s[2];
    return s.map((x) => (5 * x - sum) / 10);
  };
  const now = fit(w);
  const base = fit(BW_DEFAULTS);
  const out = LUMINANCE.map((l, i) => Math.round((l + now[i] - base[i]) * 10000) / 10000);
  return out as [number, number, number];
}

const isDefaultBw = (w: Record<string, number>) =>
  Object.entries(w).every(([k, v]) => BW_DEFAULTS[k] === v);

/**
 * black_and_white in GIMP: desaturate (luminance) for Photoshop's default weights, the mono mixer
 * fitted to the weights otherwise. GIMP has no tint for it.
 */
async function blackAndWhite(a: Args, ctx: BindContext) {
  const label = editorLabelFor(ctx, 'GIMP');
  if (a.tint !== undefined && a.tint !== 'none') {
    throw new VerbError(
      `${label} has no tint for black_and_white: leave it out, then add a photo_filter for the tone.`,
      'unsupported_field',
      { editor: E, fields: ['tint'] }
    );
  }
  const w = (a.weights ?? {}) as Record<string, number>;
  const [red_weight, green_weight, blue_weight] = monoMixerWeights(w);
  const mixer = { type: 'black_white', red_weight, green_weight, blue_weight };
  if (a.edit !== undefined) {
    if (Object.keys(w).length < 6) {
      throw new VerbError(
        `In ${label}, a black_and_white re-tune takes all six weights: ${label} keeps three channel weights, so the ones left out cannot be kept.`,
        'bad_input'
      );
    }
    if (a.layer !== undefined || a.name !== undefined) {
      throw new VerbError('edit names the filter itself; leave out layer and name.', 'bad_input');
    }
    return ctx.invoke('gimp_add_effect', {
      image: image(ctx),
      filter_id: Number(a.edit),
      ...mixer,
    });
  }
  const t = target(a, ctx);
  if (isDefaultBw(w)) {
    return ctx.invoke('gimp_add_adjustment', { ...t, type: 'black_and_white', ...pick(a, 'name') });
  }
  const r = await must(ctx, 'gimp_add_effect', {
    ...t,
    ...mixer,
    preserve_luminosity: false,
    name: typeof a.name === 'string' ? a.name : 'Black & White',
  });
  return withFields(r, {
    note: `${label} approximates Photoshop's six color weights with its mono mixer's three channel weights.`,
  });
}

/** Where a new filter goes: the image, the layer, and the current selection as its mask. */
function target(a: Args, ctx: BindContext): Args {
  const img = image(ctx);
  const mask = a.mask_from_selection === false ? undefined : gimpSelection(String(img));
  if (mask) markChannelUsed(String(img), mask);
  return { image: img, ...pick(a, 'layer'), ...(mask ? { mask } : {}) };
}

/**
 * Re-tune the filter `edit` in place: GIMP keeps every field the call leaves out. A GIMP curves or
 * levels filter holds one channel, so a call naming another channel is refused rather than
 * turning the filter into that channel (Photoshop's one layer holds every channel).
 */
async function editAdjustment(type: string, a: Args, ctx: BindContext) {
  const label = editorLabelFor(ctx, 'GIMP');
  const id = Number(a.edit);
  if (!Number.isInteger(id) || id < 1) {
    throw new VerbError(
      `In ${label}, edit is the filter's filter_id, as manage_filters list gives it.`,
      'bad_input'
    );
  }
  if (a.layer !== undefined) {
    throw new VerbError('edit names the filter itself; leave out layer.', 'bad_input');
  }
  if (type === 'brightness_contrast' || type === 'color_balance') {
    throw new VerbError(
      `In ${label}, ${type} is made of curves filters for now: re-tune each with type curves and its own filter_id.`,
      'unsupported_op',
      { editor: E }
    );
  }
  if (a.name !== undefined) {
    throw new VerbError(
      `${label} keeps a filter’s name when it is re-tuned; leave out name.`,
      'unsupported_field',
      { editor: E, fields: ['name'] }
    );
  }
  if ((type === 'curves' || type === 'levels') && a.channel !== undefined) {
    const listed = await must(ctx, 'gimp_filter', { image: image(ctx), op: 'list' });
    const found = ((sc(listed).filters ?? []) as Args[]).find(
      (f) => Number(f.filter_id ?? f.id) === id
    );
    const params = (found?.params ?? {}) as Args;
    const has = String(params.channel ?? 'value');
    if (found && has !== String(a.channel)) {
      throw new VerbError(
        `Filter ${id} is the ${has} ${type}; in ${label} each channel is its own filter. Leave out channel to re-tune it, or add a new ${type} for ${String(a.channel)}.`,
        'bad_input'
      );
    }
  }
  return ctx.invoke('gimp_add_adjustment', {
    image: image(ctx),
    filter_id: id,
    type,
    ...gimpAdjustmentArgs(type, a, ctx),
  });
}

/**
 * channel_mixer in GIMP is its monochrome mixer (the black_white filter): three weights on
 * Photoshop's percent scale, as fractions. preserve_luminosity is done here, so both editors get
 * the same weights; GIMP's own switch stays off. GIMP has no constant.
 */
async function channelMixer(a: Args, ctx: BindContext) {
  const label = editorLabelFor(ctx, 'GIMP');
  if (a.monochrome !== true) {
    throw new VerbError(
      `${label}'s channel mixer is the monochrome one: set monochrome true and give gray. red, green and blue aren't available through Editmamei yet.`,
      'unsupported_field',
      {
        editor: E,
        fields: ['red', 'green', 'blue'].filter((k) => a[k] !== undefined).concat(['monochrome']),
      }
    );
  }
  const gray = (a.gray ?? {}) as Record<string, number | undefined>;
  if (gray.constant !== undefined && gray.constant !== 0) {
    throw new VerbError(
      `${label}'s mixer has no constant in gray: it isn't available through Editmamei yet.`,
      'unsupported_field',
      { editor: E, fields: ['gray'] }
    );
  }
  const editing = a.edit !== undefined;
  const given = ['red', 'green', 'blue'].filter((k) => gray[k] !== undefined);
  if (editing && a.layer !== undefined) {
    throw new VerbError('edit names the filter itself; leave out layer.', 'bad_input');
  }
  let weights: Record<string, number> = {};
  if (a.preserve_luminosity === true) {
    if (editing && given.length < 3) {
      throw new VerbError(
        'preserve_luminosity needs all three of gray red, green and blue on a re-tune.',
        'bad_input',
        { fields: ['gray'] }
      );
    }
    const w = { red: gray.red ?? 40, green: gray.green ?? 40, blue: gray.blue ?? 20 };
    const sum = w.red + w.green + w.blue;
    if (Math.abs(sum) < 1e-6) {
      throw new VerbError(
        'preserve_luminosity scales the gray weights to total 100 percent; these total 0.',
        'bad_input',
        { fields: ['gray'] }
      );
    }
    weights = { red: w.red / sum, green: w.green / sum, blue: w.blue / sum };
  } else {
    for (const k of editing ? given : ['red', 'green', 'blue']) {
      const dflt = k === 'blue' ? 20 : 40;
      weights[k] = (gray[k] ?? dflt) / 100;
    }
  }
  const mixer = {
    type: 'black_white',
    ...Object.fromEntries(
      Object.entries(weights).map(([k, v]) => [`${k}_weight`, Math.round(v * 1e4) / 1e4])
    ),
    ...(editing ? {} : { preserve_luminosity: false }),
  };
  if (editing) {
    return ctx.invoke('gimp_add_effect', {
      image: image(ctx),
      filter_id: Number(a.edit),
      ...mixer,
    });
  }
  return ctx.invoke('gimp_add_effect', {
    ...target(a, ctx),
    ...mixer,
    name: typeof a.name === 'string' ? a.name : 'Channel Mixer',
  });
}

const adjustment = (type: string): Binding =>
  bind('gimp_add_adjustment', async (a, ctx) => {
    const no = ['invert_mask', 'clip_to_below', 'group'].filter((k) => a[k] !== undefined);
    if (no.length) {
      throw new VerbError(
        `${editorLabelFor(ctx, 'GIMP')}'s adjustments are filters on a layer: leave out ${no.join(', ')}${no.includes('invert_mask') ? ' (select mode=invert makes the same mask)' : ''}.`,
        'unsupported_field',
        { editor: E, fields: no }
      );
    }
    if (type === 'black_and_white') return blackAndWhite(a, ctx);
    if (type === 'channel_mixer') return channelMixer(a, ctx);
    if (a.edit !== undefined) return editAdjustment(type, a, ctx);
    const t = target(a, ctx);
    const name = typeof a.name === 'string' ? a.name : undefined;
    // GIMP's own brightness/contrast lifts the black point and its color balance leaves the
    // shadows alone, so neither reaches the shared look: both go in as curves drawn from it.
    if (type === 'brightness_contrast') {
      const n = (k: string) => (typeof a[k] === 'number' ? (a[k] as number) : 0);
      return ctx.invoke('gimp_add_adjustment', {
        ...t,
        type: 'curves',
        channel: 'value',
        points: brightnessContrastPoints(n('brightness'), n('contrast')),
        name: name ?? 'Brightness/Contrast',
      });
    }
    if (type === 'color_balance') {
      const curves = colorBalanceCurves({ type: 'color_balance', ...a });
      if (!curves.length) return ok('Color balance at zero: nothing changed.', { filter_ids: [] });
      let last;
      const ids: unknown[] = [];
      for (const c of curves) {
        last = await must(ctx, 'gimp_add_adjustment', {
          ...t,
          type: 'curves',
          channel: c.channel,
          points: c.points,
          name: `${name ?? 'Color Balance'} (${c.channel})`,
        });
        ids.push(sc(last).filter_id);
      }
      return withFields(last!, { filter_ids: ids });
    }
    if (type === 'hue_saturation') {
      return ctx.invoke('gimp_add_adjustment', {
        ...t,
        type,
        range: 'all',
        ...pick(a, 'name'),
        ...gimpAdjustmentArgs(type, a, ctx),
      });
    }
    return ctx.invoke('gimp_add_adjustment', {
      ...t,
      type,
      ...pick(a, 'name'),
      ...gimpAdjustmentArgs(type, a, ctx),
    });
  });

// ── layer ───────────────────────────────────────────────────────────────────

/** The layer a gimp_layer result names, for a follow-up call on it. */
function resultLayer(r: { structuredContent?: unknown }): Args {
  const s = (r.structuredContent ?? {}) as Args;
  if (typeof s.layer_id === 'number') return { layer_id: s.layer_id };
  if (typeof s.layer === 'string') return { layer: s.layer };
  if (typeof s.name === 'string') return { layer: s.name };
  return {};
}

/** The shared blend modes GIMP has, in its own names. */
export const GIMP_BLEND: Record<string, string> = {
  normal: 'normal',
  darken: 'darken',
  multiply: 'multiply',
  color_burn: 'burn',
  lighten: 'lighten',
  screen: 'screen',
  color_dodge: 'dodge',
  linear_dodge: 'addition',
  overlay: 'overlay',
  soft_light: 'soft_light',
  hard_light: 'hard_light',
  difference: 'difference',
  exclusion: 'exclusion',
  subtract: 'subtract',
  divide: 'divide',
  hue: 'hue',
  saturation: 'saturation',
  color: 'color',
  luminosity: 'luminosity',
  grain_extract: 'grain_extract',
  grain_merge: 'grain_merge',
};

function gimpBlend(mode: unknown, ctx: BindContext): string {
  const m = GIMP_BLEND[String(mode)];
  if (!m) {
    throw new VerbError(
      `${editorLabelFor(ctx, 'GIMP')} has no ${String(mode)} blend mode here.`,
      'unsupported_field',
      {
        editor: E,
        fields: ['blend_mode'],
      }
    );
  }
  return m;
}

const setFields = (a: Args, ctx: BindContext): Args => ({
  ...pick(a, 'opacity', 'visible', 'blend_space'),
  ...(a.blend_mode !== undefined ? { mode: gimpBlend(a.blend_mode, ctx) } : {}),
});

/** The layer_id of the group named `name`; refused when none or several are. */
/**
 * The named layers in stack order, top first, each with its parent group (null at the top level)
 * and its index among its siblings. Refuses a name no layer or two layers have, a name given
 * twice, and a layer listed with a group that already holds it.
 */
async function stackOrder(ctx: BindContext, img: number, names: string[]) {
  const tree = sc(await must(ctx, 'gimp_inspect', { what: 'layers', image: img }));
  type Node = { id: number; name: string; parent: number | null; index: number; path: number[] };
  const all: Node[] = [];
  const walk = (list: unknown, parent: number | null, path: number[]) => {
    if (!Array.isArray(list)) return;
    (list as Args[]).forEach((n, index) => {
      const id = Number(n.layer_id);
      all.push({ id, name: String(n.name), parent, index, path });
      walk(n.children, id, [...path, id]);
    });
  };
  walk(tree.layers, null, []);
  if (new Set(names).size !== names.length) {
    throw new VerbError('layers names a layer twice.', 'bad_input', { fields: ['layers'] });
  }
  const picked = names.map((n) => {
    const hits = all.filter((l) => l.name === n);
    if (hits.length !== 1) {
      throw new VerbError(
        hits.length
          ? `${hits.length} layers are named "${n}": rename one first.`
          : `No layer is named "${n}". inspect what=layers lists them.`,
        'bad_input',
        { fields: ['layers'] }
      );
    }
    return hits[0];
  });
  const ids = new Set(picked.map((l) => l.id));
  const nested = picked.find((l) => l.path.some((p) => ids.has(p)));
  if (nested) {
    throw new VerbError(
      `"${nested.name}" is already inside a group the list names: leave one of them out.`,
      'bad_input',
      { fields: ['layers'] }
    );
  }
  return all.filter((l) => ids.has(l.id));
}

async function groupId(ctx: BindContext, img: number, name: unknown, field: string) {
  const tree = sc(await must(ctx, 'gimp_inspect', { what: 'layers', image: img }));
  const hits = flattenGimpLayers(tree.layers).filter((l) => l.is_group && l.name === name);
  if (hits.length !== 1) {
    throw new VerbError(
      hits.length
        ? `${hits.length} groups are named "${String(name)}": rename one first.`
        : `No group is named "${String(name)}". inspect what=layers lists them.`,
      'bad_input',
      { fields: [field] }
    );
  }
  return hits[0].layer_id;
}

const layerOps: Record<string, Binding> = {
  create: bind('gimp_layer', async (a, ctx) => {
    const img = image(ctx);
    // Checked before anything is made: a refused blend mode must not leave a new layer behind.
    const set = setFields(a, ctx);
    const r = await must(ctx, 'gimp_layer', {
      image: img,
      op: 'create',
      ...pick(a, 'name', 'fill'),
      ...(a.width_px !== undefined ? { width: a.width_px } : {}),
      ...(a.height_px !== undefined ? { height: a.height_px } : {}),
    });
    if (!Object.keys(set).length) return r;
    await must(ctx, 'gimp_layer', { image: img, op: 'set', ...resultLayer(r), ...set });
    return r;
  }),
  duplicate: bind('gimp_layer', async (a, ctx) => {
    const img = image(ctx);
    const r = await must(ctx, 'gimp_layer', { image: img, op: 'duplicate', ...pick(a, 'layer') });
    if (a.name === undefined) return r;
    return must(ctx, 'gimp_layer', { image: img, op: 'set', ...resultLayer(r), name: a.name });
  }),
  delete: bind('gimp_layer', (a, ctx) =>
    ctx.invoke('gimp_layer', { image: image(ctx), op: 'delete', ...pick(a, 'layer') })
  ),
  set: bind('gimp_layer', (a, ctx) => {
    refuseFields([E, editorLabelFor(ctx, 'GIMP')], 'layer set', a, [
      'op',
      'layer',
      'name',
      'opacity',
      'blend_mode',
      'blend_space',
      'visible',
    ]);
    return ctx.invoke('gimp_layer', {
      image: image(ctx),
      op: 'set',
      ...pick(a, 'layer', 'name'),
      ...setFields(a, ctx),
    });
  }),
  reorder: bind('gimp_layer', async (a, ctx) => {
    if (a.position === 'inside') {
      refuseFields([E, editorLabelFor(ctx, 'GIMP')], 'layer reorder', a, [
        'op',
        'layer',
        'position',
        'relative_to',
      ]);
      if (typeof a.relative_to !== 'string') {
        throw new VerbError(
          'position inside needs relative_to: the group to go into.',
          'bad_input'
        );
      }
      const img = image(ctx);
      return ctx.invoke('gimp_layer', {
        image: img,
        op: 'reorder',
        ...pick(a, 'layer'),
        position: 0,
        parent_group: await groupId(ctx, img, a.relative_to, 'relative_to'),
      });
    }
    if (a.position !== 'top') {
      throw new VerbError(
        `${editorLabelFor(ctx, 'GIMP')} moves a layer to the top, or inside a group, here (position top or inside).`,
        'unsupported_field',
        { editor: E, fields: ['position'] }
      );
    }
    refuseFields([E, editorLabelFor(ctx, 'GIMP')], 'layer reorder', a, ['op', 'layer', 'position']);
    // Out of any group to the top of the document, as Photoshop's top does.
    return ctx.invoke('gimp_layer', {
      image: image(ctx),
      op: 'reorder',
      ...pick(a, 'layer'),
      position: 0,
      to_top_level: true,
    });
  }),
  merge_down: bind('gimp_layer', (a, ctx) =>
    ctx.invoke('gimp_layer', { image: image(ctx), op: 'merge_down', ...pick(a, 'layer') })
  ),
  flatten: bind('gimp_layer', (a, ctx) =>
    ctx.invoke('gimp_layer', {
      image: image(ctx),
      op: 'flatten',
      discard_hidden: a.discard_hidden ?? true,
    })
  ),
  group: bind('gimp_layer', async (a, ctx) => {
    refuseFields([E, editorLabelFor(ctx, 'GIMP')], 'layer group', a, [
      'op',
      'name',
      'group',
      'layers',
    ]);
    const img = image(ctx);
    const names = Array.isArray(a.layers) ? (a.layers as unknown[]).map(String) : [];
    if (!names.length) {
      return ctx.invoke('gimp_layer', {
        image: img,
        op: 'create_group',
        ...pick(a, 'name'),
        ...(a.group !== undefined
          ? { parent_group: await groupId(ctx, img, a.group, 'group') }
          : {}),
      });
    }
    const members = await stackOrder(ctx, img, names);
    // Like Photoshop: the group takes the topmost listed layer's place, unless group names a home.
    const top = members[0];
    const home =
      a.group !== undefined
        ? { parent_group: await groupId(ctx, img, a.group, 'group'), position: 0 }
        : { ...(top.parent !== null ? { parent_group: top.parent } : {}), position: top.index };
    const made = sc(
      await must(ctx, 'gimp_layer', { image: img, op: 'create_group', ...pick(a, 'name'), ...home })
    );
    const groupLayer = Number(made.layer_id);
    for (const [i, m] of members.entries()) {
      await must(ctx, 'gimp_layer', {
        image: img,
        op: 'reorder',
        layer_id: m.id,
        parent_group: groupLayer,
        position: i,
      });
    }
    return ok(`Grouped ${members.length} layers into "${String(made.name)}".`, {
      layer: made.name,
      layers: members.map((m) => m.name),
    });
  }),
};

// ── layer_mask ──────────────────────────────────────────────────────────────

/** GIMP has no vector masks. */
function noVectorMask(a: Args, ctx: BindContext): void {
  if (a.kind === 'vector' || a.source === 'path') {
    throw new VerbError(
      `${editorLabelFor(ctx, 'GIMP')} has no vector masks: make a selection from the path, then create a pixel mask from it.`,
      'unsupported_field',
      { editor: E, fields: a.kind === 'vector' ? ['kind'] : ['source'] }
    );
  }
}

const maskOps: Record<string, Binding> = {
  create: bind('gimp_layer_mask', (a, ctx) => {
    noVectorMask(a, ctx);
    const img = image(ctx);
    const channel = gimpSelection(String(img));
    const source = String(a.source ?? (channel ? 'selection' : 'reveal_all'));
    const from: Args =
      source === 'selection'
        ? { source: 'channel', channel }
        : { source: source === 'hide_all' ? 'black' : 'white' };
    if (source === 'selection' && !channel) {
      throw new VerbError(
        'Nothing is selected to make a mask from. select first, or use source reveal_all or hide_all.',
        'bad_input'
      );
    }
    return ctx.invoke('gimp_layer_mask', {
      image: img,
      op: 'create',
      ...pick(a, 'layer'),
      ...from,
    });
  }),
  invert: bind('gimp_layer_mask', (a, ctx) =>
    ctx.invoke('gimp_layer_mask', { image: image(ctx), op: 'invert', ...pick(a, 'layer') })
  ),
  delete: bind('gimp_layer_mask', (a, ctx) => {
    noVectorMask(a, ctx);
    return ctx.invoke('gimp_layer_mask', { image: image(ctx), op: 'delete', ...pick(a, 'layer') });
  }),
  apply: bind('gimp_layer_mask', (a, ctx) =>
    ctx.invoke('gimp_layer_mask', { image: image(ctx), op: 'apply', ...pick(a, 'layer') })
  ),
  gradient: bind(
    'gimp_layer_mask',
    async (a, ctx) => {
      const fade = ['fade_to', 'fade_start', 'fade_end', 'fade_extent'].filter(
        (k) => a[k] !== undefined
      );
      if (a.center !== undefined || a.radius_px !== undefined) {
        const img = image(ctx);
        const ramp = freshSelectionChannel();
        const [cx, cy] = (a.center as number[] | undefined) ?? [];
        // A round ramp, fully selected at the center and fading to nothing at the radius.
        await must(ctx, 'gimp_select', {
          image: img,
          mode: 'gradient_radial',
          name: ramp,
          ...(cx !== undefined ? { cx, cy } : {}),
          ...(a.radius_px !== undefined ? { radius: a.radius_px } : {}),
        });
        try {
          return await must(ctx, 'gimp_layer_mask', {
            image: img,
            op: 'create',
            ...pick(a, 'layer'),
            source: 'channel',
            channel: ramp,
          });
        } finally {
          await dropChannel(ctx, img, ramp);
        }
      }
      if (fade.length || a.from === undefined) {
        throw new VerbError(
          `${editorLabelFor(ctx, 'GIMP')} draws a gradient mask between two points: give from and to in document pixels.`,
          fade.length ? 'unsupported_field' : 'bad_input',
          fade.length ? { editor: E, fields: fade } : { fields: ['from', 'to'] }
        );
      }
      const img = image(ctx);
      const [fx, fy] = a.from as number[];
      const [tx, ty] = a.to as number[];
      const ramp = freshSelectionChannel();
      // The ramp starts unselected at (x1, y1): so to goes there, and the mask is fully shown at
      // from, fading to nothing at to.
      await must(ctx, 'gimp_select', {
        image: img,
        mode: 'gradient_linear',
        name: ramp,
        x1: tx,
        y1: ty,
        x2: fx,
        y2: fy,
      });
      try {
        return await must(ctx, 'gimp_layer_mask', {
          image: img,
          op: 'create',
          ...pick(a, 'layer'),
          source: 'channel',
          channel: ramp,
        });
      } finally {
        await dropChannel(ctx, img, ramp);
      }
    },
    { needs: ['gimp_select', 'gimp_modify_selection'] }
  ),
};

// ── export_photo ────────────────────────────────────────────────────────────

const baked = (label: string) =>
  `${label} filters are baked into the pixels of this file; only .xcf keeps them editable.`;

const exportPhoto = bind(
  'gimp_export',
  async (a, ctx) => {
    const img = image(ctx);
    const path = String(a.file_path);
    if (extOf(path) === 'xcf') {
      refuseFields([E, editorLabelFor(ctx, 'GIMP')], 'export_photo .xcf', a, [
        'file_path',
        'overwrite',
      ]);
      return ctx.invoke('gimp_save_xcf', { image: img, file_path: path, ...pick(a, 'overwrite') });
    }
    refuseFields([E, editorLabelFor(ctx, 'GIMP')], 'export_photo', a, [
      'file_path',
      'quality',
      'color_profile',
      'transparent',
      'ppi',
      'png_compression',
      'tiff_compression',
      'lossless',
      'bit_depth',
      'overwrite',
    ]);
    const only = (field: string, exts: string[], what: string) => {
      if (a[field] !== undefined && !exts.includes(extOf(path))) {
        throw new VerbError(`${field} is for ${what} files: this file is not one.`, 'bad_input', {
          fields: [field],
        });
      }
    };
    only('lossless', ['webp'], '.webp');
    only('bit_depth', ['png', 'tif', 'tiff', 'psd'], '.png, .tif and .psd');
    if (a.png_compression !== undefined && extOf(path) !== 'png') {
      throw new VerbError('png_compression is for .png files: this file is not one.', 'bad_input', {
        fields: ['png_compression'],
      });
    }
    if (a.tiff_compression !== undefined && !['tif', 'tiff'].includes(extOf(path))) {
      throw new VerbError(
        'tiff_compression is for .tif files: this file is not one.',
        'bad_input',
        { fields: ['tiff_compression'] }
      );
    }
    const r = await ctx.invoke('gimp_export', {
      image: img,
      file_path: path,
      ...pick(a, 'quality', 'color_profile', 'ppi', 'tiff_compression', 'overwrite'),
      ...pick(a, 'png_compression', 'lossless', 'bit_depth'),
      ...(a.transparent !== undefined ? { keep_alpha: a.transparent } : {}),
    });
    if (r.isError) return r;
    return {
      ...r,
      content: [...(r.content ?? []), { type: 'text', text: baked(editorLabelFor(ctx, 'GIMP')) }],
      structuredContent: { ...sc(r), filters_baked: true },
    };
  },
  {
    alsoTools: ['gimp_save_xcf'],
    needs: ['gimp_save_xcf'],
    fullSizeOnly: true,
  }
);

// ── the rest ────────────────────────────────────────────────────────────────

/** GIMP's preview takes 512, 1024 or 2048: the smallest that is at least what was asked. */
export function gimpPreviewSize(maxPx: unknown): number {
  const want = Number(maxPx ?? 1024);
  return [512, 1024, 2048].find((s) => s >= want) ?? 2048;
}

/** Open a file GIMP reads itself, and name its document. */
async function gimpOpen(ctx: BindContext, file: unknown, bits?: unknown): Promise<ToolResult> {
  const r = await ctx.invoke('gimp_open_document', {
    file_path: file,
    ...(bits === 16 || bits === 32 ? { precision: String(bits) } : {}),
  });
  if (r.isError) return r;
  const id = sc(r).image;
  return typeof id === 'number' ? withFields(r, { document: docIdFor(ctx, 'gimp', id) }) : r;
}

/**
 * Develop a raw file and open it in GIMP. GIMP's own raw loader hands the file to darktable's
 * window when darktable is installed, which a session without a screen waits on, so raw files
 * always go through a raw developer's command line instead.
 */
export async function gimpRawOpen(
  a: Record<string, unknown>,
  ctx: BindContext
): Promise<ToolResult> {
  if (a.bit_depth === 32) {
    throw new VerbError(
      'A raw file develops at 8 or 16 bits: use bit_depth 8 or 16.',
      'unsupported_field',
      { editor: E, fields: ['bit_depth'] }
    );
  }
  return developAndOpen(a, E, {
    openTiff: (tiff) => gimpOpen(ctx, tiff),
    label: editorLabelFor(ctx, 'GIMP'),
  });
}

export const gimpCore: AdapterBindings = {
  open_photo: {
    default: bind(
      'gimp_open_document',
      async (a, ctx) => {
        refuseFields([E, editorLabelFor(ctx, 'GIMP')], 'open_photo', a, ['file_path', 'bit_depth']);
        if (typeof a.file_path === 'string' && rawExtension(a.file_path) !== undefined) {
          return gimpRawOpen(pick(a, 'file_path', 'bit_depth'), ctx);
        }
        return gimpOpen(ctx, a.file_path, a.bit_depth);
      },
      { budgetMs: RAW_DEVELOP_CALL_BUDGET_MS }
    ),
  },
  close_photo: {
    default: bind('gimp_close_document', async (a, ctx) => {
      // GIMP never saves on close, so save false (the spec's own example) asks for what it does.
      const { save, ...rest } = a;
      refuseFields([E, editorLabelFor(ctx, 'GIMP')], 'close_photo', save === false ? rest : a, []);
      const img = image(ctx);
      const r = await ctx.invoke('gimp_close_document', { image: img });
      if (!r.isError) moveGimpImage(String(img));
      return r;
    }),
  },
  inspect: {
    document: bind('gimp_inspect', (_a, ctx) =>
      ctx.invoke('gimp_inspect', { what: 'document', image: image(ctx) })
    ),
    layers: bind('gimp_inspect', (_a, ctx) =>
      ctx.invoke('gimp_inspect', { what: 'layers', image: image(ctx) })
    ),
    layer: bind(
      'gimp_inspect',
      async (a, ctx) => {
        const img = image(ctx);
        const tree = sc(await must(ctx, 'gimp_inspect', { what: 'layers', image: img }));
        const all = flattenGimpLayers(tree.layers);
        let node: Args | undefined;
        if (typeof a.layer === 'string') {
          const hits = all.filter((l) => l.name === a.layer);
          if (!hits.length) {
            throw new VerbError(
              `No layer is named "${a.layer}". inspect what=layers lists them.`,
              'bad_input'
            );
          }
          if (hits.length > 1) {
            throw new VerbError(
              `${hits.length} layers are named "${a.layer}", so the name can't say which to read. ` +
                'Rename one with layer op=set, then call again.',
              'bad_input'
            );
          }
          node = hits[0];
        } else if (all.length === 1) {
          node = all[0];
        } else {
          // GIMP doesn't tell a plug-in which layer is selected.
          throw new VerbError(
            `This image has ${all.length} layers: name one with layer.`,
            'bad_input',
            { editor: E, fields: ['layer'] }
          );
        }
        const listed = sc(await must(ctx, 'gimp_filter', { image: img, op: 'list' }));
        let ppi = 72;
        if (node.is_text_layer) {
          // The type size reads at 72 ppi when the document read fails.
          const r = await ctx.invoke('gimp_inspect', { what: 'document', image: img });
          const y = r.isError ? undefined : (sc(r).resolution as { y?: unknown } | undefined)?.y;
          if (typeof y === 'number' && y > 0) ppi = y;
        }
        const d = describeGimpLayer(
          node,
          (listed.filters ?? []) as Args[],
          ppi,
          editorLabelFor(ctx, 'GIMP')
        );
        return ok(`Layer "${String(d.layer)}": ${String(d.kind)}.`, d);
      },
      { needs: ['gimp_filter'] }
    ),
    history: bind('gimp_checkpoint', (_a, ctx) =>
      ctx.invoke('gimp_checkpoint', { op: 'list', image: image(ctx) })
    ),
    selection: bind('gimp_select', async (_a, ctx) => {
      const channel = gimpSelection(String(image(ctx)));
      return channel
        ? ok(`A selection is current (saved as channel "${channel}").`, {
            has_selection: true,
            channel,
          })
        : ok('Nothing is selected.', { has_selection: false });
    }),
    fonts: bind('gimp_inspect', (a, ctx) =>
      ctx.invoke('gimp_inspect', { what: 'fonts', ...pick(a, 'filter') })
    ),
  },
  preview: {
    default: bind('gimp_get_preview', (a, ctx) => {
      refuseFields([E, editorLabelFor(ctx, 'GIMP')], 'preview', a, ['max_px', 'region']);
      return ctx.invoke('gimp_get_preview', {
        image: image(ctx),
        max_px: gimpPreviewSize(a.max_px),
        ...pick(a, 'region'),
      });
    }),
  },
  select: Object.fromEntries(
    [
      'all',
      'none',
      'invert',
      'rectangle',
      'ellipse',
      'polygon',
      'color_range',
      'magic_wand',
      'layer_pixels',
      'object',
      'named_object',
      'subject',
      'sky',
    ].map((m) => [m, select(m)])
  ),
  add_adjustment: Object.fromEntries(
    [...Object.keys(ADJ_FIELDS), 'brightness_contrast', 'color_balance', 'channel_mixer'].map(
      (t) => [
        t,
        t === 'black_and_white' || t === 'channel_mixer'
          ? { ...adjustment(t), alsoTools: ['gimp_add_effect'] }
          : adjustment(t),
      ]
    )
  ),
  layer: layerOps,
  layer_mask: maskOps,
  export_photo: { default: exportPhoto },
  history: {
    checkpoint: bind('gimp_checkpoint', (_a, ctx) =>
      ctx.invoke('gimp_checkpoint', { op: 'create', image: image(ctx) })
    ),
    restore: bind('gimp_checkpoint', async (a, ctx) => {
      const r = await ctx.invoke('gimp_checkpoint', { op: 'restore', ...pick(a, 'checkpoint_id') });
      const id = sc(r).image;
      if (r.isError || typeof id !== 'number') return r;
      // The restored image is a new document: the selection moves with it.
      if (ctx.doc) moveGimpImage(ctx.doc.id, String(id));
      return withFields(r, { document: docIdFor(ctx, 'gimp', id) });
    }),
    delete: bind('gimp_checkpoint', (a, ctx) =>
      ctx.invoke('gimp_checkpoint', { op: 'delete', ...pick(a, 'checkpoint_id') })
    ),
  },
};
