/**
 * The verbs of core/spec.ts in PhotoCraft. Each binding runs PhotoCraft directly through the typed
 * functions in src/editors/photocraft (no tool in between): it turns the verb's fields into that
 * function's arguments, and its data into the verb's result. Documents are addressed by index
 * (`pc:<index>`); layers by name. An adjustment is confined to the selection when this session
 * made one in that document.
 */
import { resolve } from 'node:path';
import { previewScale } from '../../../core/preview-scale.js';
import { localPathProblem, requireLocalPath } from '../../../utils/local-path.js';
import { photoCraft } from '../../../editors/photocraft/connection.js';
import { openPhoto } from '../../../editors/photocraft/open-photo.js';
import { openDeveloped } from '../../../editors/photocraft/develop.js';
import { rawExtension } from '../../../raw/libraw.js';
import { developAndOpen } from '../../raw-develop.js';
import { closePhoto } from '../../../editors/photocraft/close-photo.js';
import { inspectDocument } from '../../../editors/photocraft/inspect.js';
import { previewImage } from '../../../editors/photocraft/preview.js';
import {
  deselect,
  selectAll,
  selectClassical,
  selectObject,
  selectSubject,
  selectWith,
  type Modifiers,
  type ObjectPrompt,
  type ObjectSelected,
} from '../../../editors/photocraft/select.js';
import { addAdjustment, retuneAdjustment } from '../../../editors/photocraft/add-adjustment.js';
import { exportPhoto } from '../../../editors/photocraft/export-photo.js';
import {
  copySelection,
  createLayer,
  deleteLayer,
  duplicateLayer,
  findEditLayer,
  flattenImage,
  groupLayers,
  layerState,
  mergeDown,
  mergeVisible,
  pick as pickLayer,
  rasterizeLayer,
  reorderLayer,
  setLayer,
  stampVisible,
  ungroupLayers,
  type Changed,
  type Position,
} from '../../../editors/photocraft/layers.js';
import {
  applyMask,
  createMask,
  deleteMask,
  gradientMask,
  invertMask,
  radialMask,
  setMask,
  type MaskSource,
} from '../../../editors/photocraft/layer-mask.js';
import {
  checkpoint,
  deleteCheckpoint,
  redo,
  restore,
  undo,
} from '../../../editors/photocraft/history.js';
import {
  select as selectSteps,
  type AdjustmentKind,
  type Combine,
  type LayerProps,
} from '../../../editors/photocraft/steps.js';
import type { ToolResult } from '../../../core/tool-registry.js';
import { VerbError, type AdapterBindings, type Binding } from '../../types.js';
import { PC_CURVE_POINTS } from '../../../editors/curve-points.js';
import {
  ANOTHER_SINCE,
  allThereWas,
  curvePoints,
  hexToRgb,
  refuseFields,
} from '../../adapters/util.js';
import {
  saturationSlider,
  temperatureFilter,
  temperatureOfFilter,
} from '../../adapters/photoshop-lib.js';
import {
  applyEffect,
  assertOwnMask,
  listEffects,
  retuneEffect,
  verbBlend,
} from '../../../editors/photocraft/effects.js';
import { listFonts, readLayer, readMetadata } from '../../../editors/photocraft/read.js';
import { listStyles } from '../../../editors/photocraft/styles.js';
import { readFilter, UNNAMED } from '../adjust/photocraft-effects.js';
import { BW_DEFAULTS } from '../fields.js';

import {
  inWords,
  namedBox,
  E,
  direct,
  docIndex,
  blendName,
  openReadable,
  refuseUnsupported,
  result,
  str,
  type Args,
} from '../../adapters/photocraft-lib.js';

// ── select ──

type SelectMode =
  | 'all'
  | 'none'
  | 'invert'
  | 'subject'
  | 'sky'
  | 'rectangle'
  | 'ellipse'
  | 'polygon'
  | 'color_range'
  | 'luminance_range'
  | 'magic_wand'
  | 'layer_pixels'
  | 'skin_tones'
  | 'focus_area'
  | 'out_of_gamut'
  | 'object'
  | 'named_object';

function modifiers(mode: SelectMode, a: Args): Modifiers {
  if (a.invert === true && a.combine !== undefined && a.combine !== 'replace') {
    throw new VerbError(
      'PhotoCraft inverts the whole result, not the new shape alone: use invert with combine replace.',
      'unsupported_field',
      { editor: E, fields: ['invert'] }
    );
  }
  return {
    ...(a.combine !== undefined ? { combine: a.combine as Combine } : {}),
    ...(a.invert === true ? { invert: true } : {}),
    // The shared default is a hard edge.
    ...(mode === 'subject' || mode === 'sky'
      ? { featherPx: Number(a.feather_px ?? 0) }
      : a.feather_px !== undefined
        ? { featherPx: Number(a.feather_px) }
        : {}),
  };
}

function region(a: Args): { x: number; y: number; width: number; height: number } {
  const r = a.region as { x?: number; y?: number; width?: number; height?: number } | undefined;
  if (!r || [r.x, r.y, r.width, r.height].some((v) => typeof v !== 'number')) {
    throw new VerbError('region needs {x, y, width, height} in document pixels.', 'bad_input');
  }
  return r as { x: number; y: number; width: number; height: number };
}

/** The tonal range Color Range takes for a luminance range, from the verb's limits. */
function tonal(a: Args): number | [number, number] | undefined {
  const range = String(a.range ?? '');
  if (range === 'shadows') {
    refuseUnsupported(a, ['lower_limit'], 'shadows has an upper limit only');
    return a.upper_limit === undefined ? undefined : Number(a.upper_limit);
  }
  if (range === 'highlights') {
    refuseUnsupported(a, ['upper_limit'], 'highlights has a lower limit only');
    return a.lower_limit === undefined ? undefined : Number(a.lower_limit);
  }
  if (range === 'midtones') {
    if (a.lower_limit === undefined && a.upper_limit === undefined) return undefined;
    return [Number(a.lower_limit ?? 105), Number(a.upper_limit ?? 150)];
  }
  throw new VerbError('luminance_range needs range: shadows, midtones or highlights.', 'bad_input');
}

/** What the local AI's selection says about itself. */
const aiFound = (o: Partial<ObjectSelected>) => ({
  found: o.found,
  mask_quality: o.maskQuality,
  coverage: o.coverage,
  ...(o.hairPx === undefined ? {} : { hair_edge_px: o.hairPx }),
});

const selectOp = (mode: SelectMode): Binding =>
  direct(async (a, ctx) => {
    if (a.sample_all_layers === false && mode !== 'magic_wand') {
      throw new VerbError(
        `PhotoCraft's ${mode} always reads the whole image, every visible layer: leave out sample_all_layers.`,
        'unsupported_field',
        { editor: E, fields: ['sample_all_layers'] }
      );
    }
    if (mode === 'skin_tones' && a.faces === true) {
      refuseUnsupported(a, ['faces'], "can't refine skin tones by face yet");
    }
    if (mode === 'focus_area') {
      refuseUnsupported(a, ['in_focus_px', 'soft_edge'], 'sets its own focus range');
    }
    const index = docIndex(ctx);
    const m = modifiers(mode, a);
    const how = m.combine;
    const t = Date.now();
    let extra: Record<string, unknown> = {};
    const pc = () => photoCraft();
    let s;
    switch (mode) {
      case 'none':
        await deselect(pc(), index);
        return result('Selection cleared.', { has_selection: false });
      case 'all':
        s = await selectAll(pc(), index);
        break;
      case 'invert':
        if (!(await hasSelection(index))) {
          throw new VerbError('Nothing is selected to invert.', 'bad_input');
        }
        s = await selectWith(pc(), index, 'inverse', selectSteps.inverse());
        break;
      case 'subject': {
        const o = await selectSubject(pc(), index, { ...m, hair: true });
        s = o;
        extra = o.found ? aiFound(o) : { coverage: o.coverage, engine: 'photocraft (classical)' };
        break;
      }
      case 'sky':
        s = await selectClassical(pc(), index, mode, m);
        if (s.coverage !== undefined)
          extra = { coverage: s.coverage, engine: 'photocraft (classical)' };
        break;
      case 'rectangle':
      case 'ellipse':
        s = await selectWith(
          pc(),
          index,
          mode,
          selectSteps.rect(region(a), {
            mode: how,
            ellipse: mode === 'ellipse',
            antiAlias: a.anti_alias as boolean | undefined,
          }),
          { ...m, combine: undefined }
        );
        break;
      case 'polygon': {
        const pts = a.points;
        if (!Array.isArray(pts) || pts.length < 3) {
          throw new VerbError('polygon needs points: three or more [x, y].', 'bad_input');
        }
        s = await selectWith(
          pc(),
          index,
          'polygon',
          selectSteps.polygon(pts as number[][], {
            mode: how,
            antiAlias: a.anti_alias as boolean | undefined,
          }),
          { ...m, combine: undefined }
        );
        break;
      }
      case 'magic_wand': {
        const pt = a.point as number[] | undefined;
        if (!Array.isArray(pt) || pt.length !== 2) {
          throw new VerbError('magic_wand needs point: [x, y].', 'bad_input');
        }
        s = await selectWith(
          pc(),
          index,
          'magic wand',
          selectSteps.magicWand(pt[0], pt[1], {
            tolerance: a.tolerance as number | undefined,
            contiguous: a.contiguous as boolean | undefined,
            antiAlias: a.anti_alias as boolean | undefined,
            sampleAllLayers: a.sample_all_layers as boolean | undefined,
            mode: how,
          }),
          { ...m, combine: undefined }
        );
        break;
      }
      case 'color_range': {
        const color = str(a.color);
        if (!color) throw new VerbError('color_range needs color: "#rrggbb".', 'bad_input');
        hexToRgb(color);
        s = await selectWith(
          pc(),
          index,
          'color range',
          selectSteps.colorRange({
            select: 'sampledColors',
            color,
            fuzziness: a.fuzziness as number | undefined,
            mode: how,
          }),
          { ...m, combine: undefined }
        );
        break;
      }
      case 'luminance_range':
        s = await selectWith(
          pc(),
          index,
          `${String(a.range)}`,
          selectSteps.colorRange({
            select: String(a.range) as 'shadows' | 'midtones' | 'highlights',
            tonalRange: tonal(a),
            mode: how,
          }),
          { ...m, combine: undefined }
        );
        break;
      case 'skin_tones':
        s = await selectWith(
          pc(),
          index,
          'skin tones',
          selectSteps.colorRange({
            select: 'skinTones',
            fuzziness: a.fuzziness as number | undefined,
            mode: how,
          }),
          { ...m, combine: undefined }
        );
        break;
      case 'out_of_gamut':
        s = await selectWith(
          pc(),
          index,
          'out-of-gamut',
          selectSteps.colorRange({ select: 'outOfGamut', mode: how }),
          { ...m, combine: undefined }
        );
        break;
      case 'focus_area':
        s = await selectWith(pc(), index, 'focus area', selectSteps.focusArea(how), {
          ...m,
          combine: undefined,
        });
        break;
      case 'layer_pixels': {
        const name = str(a.layer);
        if (!name) throw new VerbError('layer_pixels needs layer: a layer name.', 'bad_input');
        const st = await (async () => {
          await pc().editing(index);
          return layerState(pc());
        })();
        const l = pickLayer(st.all, st.active, name);
        s = await selectWith(pc(), index, 'layer pixels', selectSteps.layerPixels(l.id, how), {
          ...m,
          combine: undefined,
        });
        break;
      }
      case 'object':
      case 'named_object': {
        let prompt: ObjectPrompt;
        if (mode === 'object') {
          const r = region(a);
          prompt = { box: [r.x, r.y, r.x + r.width, r.y + r.height] };
        } else {
          const label = str(a.label);
          if (!label) throw new VerbError('named_object needs label: what to select.', 'bad_input');
          prompt = { label, ...(str(a.which) ? { which: str(a.which) } : {}) };
        }
        const o = await selectObject(pc(), index, prompt, { ...m, hair: true });
        s = o;
        extra = aiFound(o);
        break;
      }
    }
    // The share is of what was found: combined or inverted, the selection covers something else.
    const whole = m.combine === undefined || m.combine === 'replace';
    const pct =
      s.coverage !== undefined && whole && !m.invert
        ? `, ${(s.coverage * 100).toFixed(1)}% of the image`
        : '';
    return result(
      `Selected (${mode.replace(/_/g, ' ')}${pct}${m.invert ? ', inverted' : ''}) in ${Date.now() - t} ms. Its box: ${inWords(s.bounds)}.`,
      {
        method: mode,
        has_selection: s.hasSelection,
        selection_bounds: namedBox(s.bounds),
        ...extra,
      }
    );
  });

async function hasSelection(index: number): Promise<boolean> {
  await photoCraft().editing(index);
  return (await layerState(photoCraft())).hasSelection;
}

// ── add_adjustment ──

/** The verb's TIFF compressions onto PhotoCraft's. */
const TIFF_COMPRESSION: Record<string, 'none' | 'lzw' | 'zip'> = {
  none: 'none',
  lzw: 'lzw',
  adobe_deflate: 'zip',
};

/** PhotoCraft's built-in color lookups. */
const PC_LUTS = [
  'warm',
  'cool',
  'tealOrange',
  'bleachBypass',
  'fadedFilm',
  'dayForNight',
  'monoContrast',
  'crossProcess',
];

function mix(v: unknown): number[] {
  const m = (v ?? {}) as Record<string, unknown>;
  return [Number(m.red ?? 0), Number(m.green ?? 0), Number(m.blue ?? 0), Number(m.constant ?? 0)];
}

/**
 * add_adjustment onto a PhotoCraft adjustment kind and its settings. With `current` (a re-tune),
 * only the fields given are set: PhotoCraft keeps the rest.
 */
function adjustment(a: Args, current?: Args): { kind: AdjustmentKind; settings: Args } {
  const retune = current !== undefined;
  const n = (v: unknown, d: number) => (v === undefined ? (retune ? undefined : d) : Number(v));
  switch (a.type) {
    case 'curves': {
      if (retune && a.points === undefined) return { kind: 'curves', settings: {} };
      const pts = curvePoints(a.points, PC_CURVE_POINTS);
      const ch = String(a.channel ?? 'value');
      return { kind: 'curves', settings: ch === 'value' ? { points: pts } : { [ch]: pts } };
    }
    case 'levels': {
      const [low, high] = retune ? [a.in_low, a.in_high] : [a.in_low ?? 0, a.in_high ?? 255];
      if (low !== undefined && high !== undefined && Number(low) >= Number(high)) {
        throw new VerbError('in_low must stay below in_high.', 'bad_input', {
          fields: ['in_low', 'in_high'],
        });
      }
      const levels = {
        inBlack: n(a.in_low, 0),
        inWhite: n(a.in_high, 255),
        gamma: n(a.gamma, 1),
        outBlack: n(a.out_low, 0),
        outWhite: n(a.out_high, 255),
      };
      const ch = String(a.channel ?? 'value');
      return { kind: 'levels', settings: ch === 'value' ? levels : { [ch]: levels } };
    }
    case 'exposure':
      return {
        kind: 'exposure',
        settings: {
          exposure: n(a.exposure, 0),
          offset: n(a.offset, 0),
          gamma: n(a.gamma, 1),
        },
      };
    case 'brightness_contrast':
      return {
        kind: 'brightnessContrast',
        settings: { brightness: n(a.brightness, 0), contrast: n(a.contrast, 0) },
      };
    case 'hue_saturation':
      return {
        kind: 'hueSaturation',
        settings: {
          hue: n(a.hue, 0),
          saturation: n(a.saturation, 0),
          lightness: n(a.lightness, 0),
        },
      };
    case 'color_balance': {
      const range = String(a.range ?? 'midtones');
      // A range is one [cyan-red, magenta-green, yellow-blue] triple: a re-tune keeps the parts left out.
      const was = (Array.isArray(current?.[range]) ? current[range] : [0, 0, 0]) as number[];
      const part = (v: unknown, i: number) => (v === undefined ? Number(was[i] ?? 0) : Number(v));
      return {
        kind: 'colorBalance',
        settings: {
          [range]: [part(a.cyan_red, 0), part(a.magenta_green, 1), part(a.yellow_blue, 2)],
          preserveLuminosity: a.preserve_luminosity as boolean | undefined,
        },
      };
    }
    case 'vibrance':
      return {
        kind: 'vibrance',
        settings: { vibrance: n(a.vibrance, 0), saturation: n(a.saturation, 0) },
      };
    case 'black_and_white': {
      // PhotoCraft's families, ranges and defaults are Photoshop's, under the verb's own names.
      const tint = str(a.tint);
      return {
        kind: 'blackWhite',
        settings: {
          ...((a.weights ?? {}) as Args),
          ...(tint === undefined
            ? {}
            : tint === 'none'
              ? { tint: false }
              : { tint: true, tintColor: tint }),
        },
      };
    }
    case 'photo_filter': {
      const color = a.color === undefined && retune ? undefined : String(a.color ?? '#ec8a00');
      if (color !== undefined) hexToRgb(color);
      return {
        kind: 'photoFilter',
        settings: {
          color,
          density: n(a.density, 25),
          preserveLuminosity: a.preserve_luminosity as boolean | undefined,
        },
      };
    }
    case 'saturation':
      return {
        kind: 'hueSaturation',
        settings: {
          ...(retune ? {} : { hue: 0, lightness: 0 }),
          saturation: saturationSlider(Number(a.scale)),
        },
      };
    case 'color_temperature': {
      // Photoshop's own Warming (85) or Cooling (82) filter, as add_adjustment makes there.
      if (current?.color !== undefined) {
        const was = temperatureOfFilter(String(current.color), Number(current.density ?? 0));
        if (was === undefined) {
          throw new VerbError(
            `That Photo Filter is ${String(current.color)}, not a Warming (85) or Cooling (82) one, so re-tuning it as a color temperature would replace its color. Re-tune it with type photo_filter.`,
            'bad_input'
          );
        }
      }
      const f = temperatureFilter(Number(a.from_kelvin ?? 6500), Number(a.to_kelvin));
      return {
        kind: 'photoFilter',
        settings: { color: f.color, density: f.density, preserveLuminosity: true },
      };
    }
    case 'invert':
      return { kind: 'invert', settings: {} };
    case 'posterize':
      return { kind: 'posterize', settings: { levels: n(a.levels_count, 4) } };
    case 'threshold':
      return { kind: 'threshold', settings: { level: n(a.level, 128) } };
    case 'gradient_map': {
      const stops = Array.isArray(a.stops)
        ? (a.stops as Array<{ color: string; at: number }>).map((s) => {
            hexToRgb(s.color);
            return [Number(s.at) / 100, s.color];
          })
        : undefined;
      if (!stops && !retune) {
        throw new VerbError('gradient_map needs stops or a preset.', 'bad_input');
      }
      return {
        kind: 'gradientMap',
        settings: {
          stops,
          reverse: a.reverse as boolean | undefined,
          dither: a.dither as boolean | undefined,
        },
      };
    }
    case 'channel_mixer': {
      const settings: Args = {
        monochrome: a.monochrome as boolean | undefined,
        red: a.red !== undefined ? mix(a.red) : undefined,
        green: a.green !== undefined ? mix(a.green) : undefined,
        blue: a.blue !== undefined ? mix(a.blue) : undefined,
        gray: a.gray !== undefined ? mix(a.gray) : undefined,
      };
      if (a.preserve_luminosity === true) {
        if (a.monochrome !== true || a.gray === undefined) {
          throw new VerbError(
            'preserve_luminosity scales the gray weights: it needs monochrome true and gray.',
            'bad_input'
          );
        }
        const g = settings.gray as number[];
        const sum = g[0] + g[1] + g[2];
        if (sum !== 0) settings.gray = [...g.slice(0, 3).map((v) => (v * 100) / sum), g[3]];
      }
      return { kind: 'channelMixer', settings };
    }
    case 'selective_color': {
      const settings: Args = {};
      if (a.method !== undefined) settings.method = String(a.method);
      for (const [family, v] of Object.entries((a.colors ?? {}) as Record<string, Args>)) {
        const was = (Array.isArray(current?.[family]) ? current[family] : [0, 0, 0, 0]) as number[];
        const ink = (k: string, i: number) =>
          v[k] === undefined ? Number(was[i] ?? 0) : Number(v[k]);
        settings[family] = [ink('cyan', 0), ink('magenta', 1), ink('yellow', 2), ink('black', 3)];
      }
      return { kind: 'selectiveColor', settings };
    }
    case 'color_lookup': {
      const lut = str(a.lut);
      if (!lut) {
        if (retune) return { kind: 'colorLookup', settings: {} };
        throw new VerbError('color_lookup needs lut.', 'bad_input');
      }
      if (/\.look$/i.test(lut)) {
        throw new VerbError('.look files are refused: use a .cube or .3dl LUT.', 'bad_input');
      }
      if (PC_LUTS.includes(lut)) return { kind: 'colorLookup', settings: { lut } };
      // A file named with its folder takes the local-path rule; a bare name is refused below.
      if (/\.(cube|3dl)$/i.test(lut) && /[\\/]/.test(lut)) {
        return { kind: 'colorLookup', settings: { file: requireLocalPath('lut', lut) } };
      }
      throw new VerbError(
        `PhotoCraft takes an absolute path to a .cube or .3dl file, or one of its own looks: ${PC_LUTS.join(', ')}. Photoshop's listed LUT names aren't in PhotoCraft.`,
        'bad_input'
      );
    }
  }
  throw new VerbError(`PhotoCraft can't add ${String(a.type)} here.`, 'unsupported_op', {
    editor: E,
  });
}

const ADJUSTMENTS = [
  'saturation',
  'color_temperature',
  'curves',
  'levels',
  'exposure',
  'brightness_contrast',
  'hue_saturation',
  'color_balance',
  'vibrance',
  'black_and_white',
  'photo_filter',
  'invert',
  'posterize',
  'threshold',
  'gradient_map',
  'channel_mixer',
  'selective_color',
  'color_lookup',
];

/** Default names, as Photoshop gives the layers these types make. */
const DEFAULT_NAME: Record<string, string> = {
  saturation: 'Saturation',
  color_temperature: 'Color Temperature',
};

/** Camera Raw settings that make a clarity filter, and not grain or a vignette. */
const isClarity = (p: Record<string, unknown>) =>
  !('grainAmount' in p) && !('vignetteAmount' in p) && ('clarity' in p || 'dehaze' in p);

/**
 * clarity in PhotoCraft: it has no Clarity adjustment layer, so clarity and dehaze go on the layer
 * as a Camera Raw Smart Filter, editable, the layer becoming a smart object if it isn't one.
 */
const addClarity = direct(async (a, ctx) => {
  const index = docIndex(ctx);
  const pc = photoCraft();
  const params: Record<string, unknown> = {};
  if (a.clarity !== undefined) params.clarity = Number(a.clarity);
  if (a.dehaze !== undefined) params.dehaze = Number(a.dehaze);
  const edit = str(a.edit);
  if (edit !== undefined) {
    refuseUnsupported(
      a,
      ['layer', 'group', 'clip_to_below', 'invert_mask', 'mask_from_selection', 'name'],
      're-tunes the settings only'
    );
    const { filters } = await listEffects(pc, index, edit);
    const at = filters
      .map((f, i) => ({ f, i }))
      .filter(({ f }) => f.command === 'filter.cameraRaw' && isClarity(f.params));
    const last = at[at.length - 1];
    if (!last) {
      throw new VerbError(
        `"${edit}" has no clarity Smart Filter. Nothing was changed.`,
        'bad_input'
      );
    }
    const r = await retuneEffect(pc, index, edit, last.i + 1, () => params);
    return result(`Re-tuned the clarity Smart Filter on "${r.layer}".`, {
      layer: r.layer,
      filter_id: r.filterId,
      kind: 'clarity',
      applied_settings: { ...last.f.params, ...params },
    });
  }
  refuseUnsupported(a, ['group'], 'puts clarity on the layer itself, as a Camera Raw Smart Filter');
  const selected = await hasSelection(index);
  const masked = a.mask_from_selection !== false && selected;
  if (a.invert_mask === true && !masked) {
    throw new VerbError('invert_mask needs a selection to mask from.', 'bad_input');
  }
  const on = await findEditLayer(pc, index, str(a.layer));
  await assertOwnMask(pc, on, masked, 'clarity', {
    unmasked:
      ', or put clarity on the whole layer (mask_from_selection false, and no on or not_on)',
  });
  if (!Object.keys(params).length) params.clarity = 0;
  const r = await applyEffect(pc, index, on, {
    command: 'filter.cameraRaw',
    params,
    smart: true,
    area: !masked ? 'whole' : a.invert_mask === true ? 'rest' : 'selection',
  });
  const where = masked ? `, on ${a.invert_mask === true ? 'all but ' : ''}the selection` : '';
  return result(
    `Added clarity to "${r.layer}" as a Camera Raw Smart Filter (filter_id ${r.filterId})${where}; PhotoCraft has no Clarity adjustment layer. Re-tune it with edit "${r.layer}".`,
    {
      layer: r.layer,
      filter_id: r.filterId,
      kind: 'clarity',
      masked,
      applied_settings: params,
      ...(a.name !== undefined ? { note: UNNAMED } : {}),
    }
  );
});

const addAdjustmentLayer = direct(async (a, ctx) => {
  const index = docIndex(ctx);
  const edit = str(a.edit);
  if (edit !== undefined) {
    refuseUnsupported(
      a,
      ['layer', 'group', 'clip_to_below', 'invert_mask', 'mask_from_selection', 'name'],
      're-tunes the settings only; its layer, place and mask stay as they are'
    );
    const { kind } = adjustment(a, {});
    const r = await retuneAdjustment(
      photoCraft(),
      index,
      edit,
      kind,
      (cur) => adjustment(a, cur).settings
    );
    return result(`Re-tuned ${r.name} (layer ${r.layerId}).`, {
      layer_id: r.layerId,
      name: r.name,
      kind,
      applied_settings: r.applied,
    });
  }
  const { kind, settings } = adjustment(a);
  // The live selection, wherever it was made. It stays selected afterwards.
  const mask =
    a.mask_from_selection !== false && (await hasSelection(index)) ? 'selection' : 'none';
  if (a.invert_mask === true && mask !== 'selection') {
    throw new VerbError('invert_mask needs a selection to mask the adjustment to.', 'bad_input');
  }
  const name = typeof a.name === 'string' ? a.name : DEFAULT_NAME[String(a.type)];
  const r = await addAdjustment(photoCraft(), index, {
    kind,
    settings,
    mask,
    ...(name !== undefined ? { name } : {}),
    ...(a.clip_to_below !== undefined ? { clipToPrevious: a.clip_to_below === true } : {}),
    ...(a.invert_mask === true ? { invertMask: true } : {}),
    ...(str(a.layer) !== undefined ? { layer: str(a.layer) } : {}),
    ...(str(a.group) ? { group: str(a.group) } : {}),
  });
  const masked =
    mask === 'selection'
      ? `, masked to ${a.invert_mask === true ? 'all but ' : ''}the selection`
      : '';
  const names = (list: string[]) => list.map((n) => `"${n}"`).join(', ');
  const on =
    r.on === undefined
      ? ''
      : r.also
        ? `, on "${r.on}"; it is clipped, so where it doesn't cover ${names(r.also)}, that changes too`
        : `, on "${r.on}" alone`;
  return result(`Added ${r.name ?? kind} (layer ${r.layerId})${on}${masked}.`, {
    layer_id: r.layerId,
    name: r.name,
    kind,
    masked: r.masked,
    ...(r.on !== undefined && !r.also ? { adjusts_only: r.on } : {}),
    ...(r.also ? { adjusts: [r.on, ...r.also] } : {}),
    applied_settings: r.applied,
  });
});

// ── inspect ──

const inspectDoc = direct(async (_a, ctx) => {
  const d = await inspectDocument(photoCraft(), docIndex(ctx));
  return result(
    `${d.name}: ${d.width}x${d.height} ${d.mode} ${d.depth}-bit, ${d.layers.length} layer(s): ` +
      d.layers
        .map(
          (l) =>
            `${l.group ? `${l.group} > ` : ''}${l.name} [${l.adjustment ?? l.kind}${l.mask && !l.adjustment ? ', mask' : ''}]`
        )
        .join(' / ') +
      `. Selection: ${d.hasSelection ? `yes, ${inWords(d.selectionBounds)}` : 'none'}.`,
    {
      name: d.name,
      width: d.width,
      height: d.height,
      mode: d.mode,
      depth: d.depth,
      layers: d.layers,
      ...(d.activeLayer !== undefined ? { activeLayer: d.activeLayer } : {}),
      has_selection: d.hasSelection,
      selection_bounds: namedBox(d.selectionBounds),
      history: d.history,
    }
  );
});

/** The document, with the checkpoints history can go back to. */
const inspectHistory = direct(async (a, ctx) => {
  const r = await inspectDoc.run(a, ctx);
  const kept = photoCraft().checkpointsOf({
    index: docIndex(ctx),
    name: String(r.structuredContent?.name),
  });
  if (!kept.length) return r;
  const ids = kept.map((c) => c.checkpoint_id);
  return {
    ...r,
    content: [
      ...r.content,
      { type: 'text', text: `Checkpoints, oldest first: ${ids.join(', ')}.` },
    ],
    structuredContent: { ...r.structuredContent, checkpoints: [...kept] },
  };
});

// ── inspect: one layer, metadata, smart object, fonts ──

const COLOR_RANGES = ['shadows', 'midtones', 'highlights'];
const INKS = ['cyan', 'magenta', 'yellow', 'black'];
const unmix = (v: unknown) => {
  const m = Array.isArray(v) ? (v as number[]) : [];
  return { red: m[0] ?? 0, green: m[1] ?? 0, blue: m[2] ?? 0, constant: m[3] ?? 0 };
};

/** PhotoCraft keeps settings as 32-bit floats: without the digits those add. */
const fine = (v: unknown) => (typeof v === 'number' ? Math.round(v * 1e4) / 1e4 : v);

const NEUTRAL_LEVELS: Args = { in_low: 0, in_high: 255, gamma: 1, out_low: 0, out_high: 255 };

const levelsRead = (p: Args): Args =>
  Object.fromEntries(
    Object.entries({
      in_low: p.inBlack,
      in_high: p.inWhite,
      gamma: fine(p.gamma),
      out_low: p.outBlack,
      out_high: p.outWhite,
    }).filter(([, v]) => v !== undefined)
  );

/** Whether a curve is the straight line from black to white, which changes nothing. */
const straight = (points: unknown): boolean => {
  const p = points as number[][];
  return p[0]?.[0] === 0 && p.at(-1)?.[0] === 255 && p.every(([from, to]) => from === to);
};

/** A PhotoCraft adjustment layer's settings in add_adjustment's own type and fields. */
export function readAdjustment(
  kind: string,
  p: Record<string, unknown>
): { type: string; settings: Args } {
  const has = (o: Args) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
  switch (kind) {
    case 'curves': {
      // One curve per call in add_adjustment: points for the composite, channel + points for one.
      // PhotoCraft keeps a curve for every color, straight until it is set.
      const settings: Args = {};
      if (p.points !== undefined) settings.points = p.points;
      const channels = Object.fromEntries(
        ['red', 'green', 'blue'].flatMap((ch) =>
          p[ch] !== undefined && !straight(p[ch]) ? [[ch, p[ch]]] : []
        )
      );
      if (Object.keys(channels).length) settings.channels = channels;
      return { type: 'curves', settings };
    }
    case 'levels': {
      // As curves: the composite's levels, and each color's own when it has any.
      const channels = Object.fromEntries(
        ['red', 'green', 'blue'].flatMap((ch) => {
          const own = levelsRead((p[ch] ?? {}) as Args);
          return Object.entries(own).some(([k, v]) => v !== NEUTRAL_LEVELS[k]) ? [[ch, own]] : [];
        })
      );
      return {
        type: 'levels',
        settings: { ...levelsRead(p), ...(Object.keys(channels).length ? { channels } : {}) },
      };
    }
    case 'exposure':
      return {
        type: 'exposure',
        settings: has({ exposure: fine(p.exposure), offset: fine(p.offset), gamma: fine(p.gamma) }),
      };
    case 'brightnessContrast':
      return {
        type: 'brightness_contrast',
        settings: has({ brightness: p.brightness, contrast: p.contrast }),
      };
    case 'hueSaturation':
      return {
        type: 'hue_saturation',
        settings: has({ hue: p.hue, saturation: p.saturation, lightness: p.lightness }),
      };
    case 'colorBalance': {
      const ranges: Args = {};
      for (const r of COLOR_RANGES) {
        const t = Array.isArray(p[r]) ? (p[r] as number[]) : undefined;
        if (t)
          ranges[r] = { cyan_red: t[0] ?? 0, magenta_green: t[1] ?? 0, yellow_blue: t[2] ?? 0 };
      }
      return {
        type: 'color_balance',
        settings: { ranges, ...has({ preserve_luminosity: p.preserveLuminosity }) },
      };
    }
    case 'vibrance':
      return {
        type: 'vibrance',
        settings: has({ vibrance: p.vibrance, saturation: p.saturation }),
      };
    case 'blackWhite': {
      const weights = has(Object.fromEntries(Object.keys(BW_DEFAULTS).map((f) => [f, p[f]])));
      return {
        type: 'black_and_white',
        settings: {
          ...(Object.keys(weights).length ? { weights } : {}),
          ...(p.tint === undefined ? {} : { tint: p.tint === true ? p.tintColor : 'none' }),
        },
      };
    }
    case 'photoFilter': {
      const settings = has({
        color: p.color,
        density: p.density,
        preserve_luminosity: p.preserveLuminosity,
      });
      const k =
        typeof p.color === 'string'
          ? temperatureOfFilter(p.color, Number(p.density ?? 0))
          : undefined;
      return k === undefined
        ? { type: 'photo_filter', settings }
        : {
            type: 'photo_filter',
            settings: { ...settings, as_color_temperature: { from_kelvin: 6500, to_kelvin: k } },
          };
    }
    case 'invert':
      return { type: 'invert', settings: {} };
    case 'posterize':
      return { type: 'posterize', settings: has({ levels_count: p.levels }) };
    case 'threshold':
      return { type: 'threshold', settings: has({ level: p.level }) };
    case 'gradientMap': {
      const stops = Array.isArray(p.stops)
        ? (p.stops as Array<[number, string]>).map(([at, color]) => ({
            color,
            at: Math.round(Number(at) * 1000) / 10,
          }))
        : undefined;
      return {
        type: 'gradient_map',
        settings: has({ stops, reverse: p.reverse, dither: p.dither }),
      };
    }
    case 'channelMixer':
      return {
        type: 'channel_mixer',
        settings: has({
          monochrome: p.monochrome,
          red: p.red !== undefined ? unmix(p.red) : undefined,
          green: p.green !== undefined ? unmix(p.green) : undefined,
          blue: p.blue !== undefined ? unmix(p.blue) : undefined,
          gray: p.gray !== undefined ? unmix(p.gray) : undefined,
        }),
      };
    case 'selectiveColor': {
      const colors: Args = {};
      for (const [k, v] of Object.entries(p)) {
        if (k === 'method' || !Array.isArray(v)) continue;
        colors[k] = Object.fromEntries(INKS.map((ink, i) => [ink, (v as number[])[i] ?? 0]));
      }
      return { type: 'selective_color', settings: has({ method: p.method, colors }) };
    }
    case 'colorLookup':
      return { type: 'color_lookup', settings: has({ lut: p.lut ?? p.file }) };
  }
  return { type: kind, settings: { photocraft: p } };
}

/** A layer's Smart Filters in add_effect's terms, filter_id 1 at the bottom. */
function filtersRead(raw: unknown, size: { width: number; height: number }) {
  const list = Array.isArray(raw) ? (raw as Array<Record<string, unknown>>) : [];
  return list.map((f, i) => {
    const r = readFilter(String(f.command), (f.params ?? {}) as Record<string, unknown>, size);
    return {
      filter_id: i + 1,
      ...(r
        ? { type: r.type, ...(r.style ? { style: r.style } : {}), settings: r.settings }
        : { command: f.command, params: f.params }),
      visible: f.visible !== false,
      opacity: Math.round(Number(f.opacity ?? 1) * 100),
      blend_mode: verbBlend(String(f.blend ?? 'Normal')),
    };
  });
}

function smartObjectRead(raw: Record<string, unknown>, size: { width: number; height: number }) {
  const source = (raw.smartSource ?? {}) as { kind?: string; fileName?: string };
  const contents = (raw.smartContents ?? {}) as { instances?: number };
  return {
    source: source.kind ?? 'embedded',
    ...(source.fileName ? { file_name: source.fileName } : {}),
    ...(contents.instances !== undefined ? { instances: contents.instances } : {}),
    smart_filters_enabled: raw.smartFiltersEnabled !== false,
    smart_filters: filtersRead(raw.smartFilters, size),
  };
}

const inspectLayer = direct(async (a, ctx) => {
  const index = docIndex(ctx);
  const pc = photoCraft();
  const { layer: l, width, height } = await readLayer(pc, index, str(a.layer));
  const raw = l.raw;
  const out: Args = {
    layer: l.name,
    layer_id: l.id,
    kind: l.adjustment
      ? 'adjustment'
      : l.group
        ? 'group'
        : String(l.kind).toLowerCase().replace(/ /g, '_'),
    visible: l.visible,
    opacity: Math.round(Number(raw.opacity ?? 1) * 100),
    fill_opacity: Math.round(Number(raw.fill ?? 1) * 100),
    blend_mode: verbBlend(String(raw.blend ?? 'Normal')),
    bounds: l.bounds && {
      left: l.bounds[0],
      top: l.bounds[1],
      width: l.bounds[2],
      height: l.bounds[3],
    },
    clipped: l.clipped,
    has_mask: l.hasMask,
  };
  if (l.adjustment)
    out.adjustment = readAdjustment(l.adjustment, (l.settings ?? {}) as Record<string, unknown>);
  if (l.kind === 'Smart Object') out.smart_object = smartObjectRead(raw, { width, height });
  if (raw.text && typeof raw.text === 'object') {
    const t = raw.text as { text?: string; font?: string; sizePt?: number };
    out.text = { text: t.text, font: t.font, size_pt: t.sizePt };
  }
  if (raw.effects) {
    const st = await listStyles(pc, index, l.name);
    out.styles = st.styles.map((x) => ({
      style: x.style,
      enabled: x.enabled,
      ...(x.settings ?? {}),
    }));
    if (st.other.length) out.other_styles = st.other;
  }
  const parts = [
    `${l.name}: ${String(out.kind)}${l.adjustment ? ` (${(out.adjustment as Args).type})` : ''}`,
    l.visible ? 'visible' : 'hidden',
    `opacity ${String(out.opacity)}%`,
    String(out.blend_mode),
    ...(l.bounds ? [`box ${inWords(l.bounds)}`] : []),
  ];
  return result(`${parts.join(', ')}.`, out);
});

const inspectMetadata = direct(async (a, ctx) => {
  refuseUnsupported(a, ['sections'], 'reads everything it has in one go');
  const m = await readMetadata(photoCraft(), docIndex(ctx));
  const camera = (m.info.camera ?? {}) as Record<string, unknown>;
  const cam = [camera.make, camera.model].filter(Boolean).join(' ');
  return result(
    `${m.width}x${m.height}${m.resolution ? ` at ${m.resolution} ppi` : ''}${cam ? `, ${cam}` : ''}${m.path ? `, ${m.path}` : ''}.`,
    {
      // `document` is the router's: the id.
      file: {
        width: m.width,
        height: m.height,
        resolution: m.resolution,
        mode: m.mode,
        depth: m.depth,
        path: m.path,
      },
      iptc: {
        title: m.info.title,
        author: m.info.author,
        author_title: m.info.authorTitle,
        description: m.info.description,
        keywords: m.info.keywords,
        copyright: m.info.copyright,
        copyright_status: m.info.copyrightStatus,
        copyright_url: m.info.copyrightUrl,
      },
      camera,
      ...(m.info.history ? { history: m.info.history } : {}),
    }
  );
});

const inspectSmartObject = direct(async (a, ctx) => {
  const { layer: l, width, height } = await readLayer(photoCraft(), docIndex(ctx), str(a.layer));
  if (l.kind !== 'Smart Object') {
    return result(`${l.name} is not a smart object.`, { layer: l.name, is_smart_object: false });
  }
  const so = smartObjectRead(l.raw, { width, height });
  return result(
    `${l.name} is an ${so.source} smart object with ${so.smart_filters.length} Smart Filter${so.smart_filters.length === 1 ? '' : 's'}.`,
    { layer: l.name, is_smart_object: true, ...so }
  );
});

const inspectFonts = direct(async (a) => {
  const fonts = await listFonts(photoCraft(), str(a.filter));
  return result(
    fonts.length
      ? `${fonts.length} font famil${fonts.length === 1 ? 'y' : 'ies'}${a.filter ? ` matching "${String(a.filter)}"` : ''}: ${fonts
          .slice(0, 30)
          .map((f) => f.family)
          .join(', ')}${fonts.length > 30 ? ', …' : ''}.`
      : `No installed font matches "${String(a.filter)}".`,
    { fonts, count: fonts.length }
  );
});

// ── layer ──

const pct = (v: unknown) => (v === undefined ? undefined : Number(v) / 100);

function changed(text: string, c: Changed, more: Record<string, unknown> = {}): ToolResult {
  return result(text, { layer: c.name, layer_id: c.id, ...more });
}

const layerOp = (op: string, run: (a: Args, index: number) => Promise<ToolResult>): Binding =>
  direct(async (a, ctx) => {
    refuseUnsupported(
      a,
      ['blend_space'],
      'blends every layer the same way (no per-layer blend_space)'
    );
    refuseUnsupported(a, ['width_px', 'height_px'], 'makes a new layer the size of the canvas');
    if (op !== 'group' && op !== 'copy_selection') {
      refuseUnsupported(a, ['group'], `takes group only on layer group and copy_selection`);
    }
    return run(a, docIndex(ctx));
  });

const layerBindings: Record<string, Binding> = {
  create: layerOp('create', async (a, index) => {
    const c = await createLayer(photoCraft(), index, {
      name: str(a.name),
      fill: a.fill as 'transparent' | 'white' | 'black' | undefined,
      opacity: pct(a.opacity),
      blend: blendName(a.blend_mode, 'layer'),
    });
    return changed(`Added layer ${c.name}.`, c);
  }),
  duplicate: layerOp('duplicate', async (a, index) => {
    const c = await duplicateLayer(photoCraft(), index, str(a.layer), str(a.name));
    return changed(`Duplicated to ${c.name}.`, c);
  }),
  delete: layerOp('delete', async (a, index) => {
    const c = await deleteLayer(photoCraft(), index, str(a.layer));
    return changed(`Deleted ${c.name}.`, c);
  }),
  set: layerOp('set', async (a, index) => {
    const p: LayerProps = {
      name: str(a.name),
      visible: a.visible as boolean | undefined,
      opacity: pct(a.opacity),
      fill: pct(a.fill_opacity),
      blend: undefined,
      clipped: a.clipped as boolean | undefined,
      locked: a.locked as boolean | undefined,
    };
    if (a.blend_mode !== undefined) {
      const pc = photoCraft();
      await pc.editing(index);
      const s = await layerState(pc);
      const target = pickLayer(s.all, s.active, str(a.layer));
      p.blend = blendName(a.blend_mode, target.group ? 'group' : 'layer');
    }
    if (Object.values(p).every((v) => v === undefined)) {
      throw new VerbError('layer set needs something to set.', 'bad_input');
    }
    const c = await setLayer(photoCraft(), index, str(a.layer), p);
    return changed(`Set ${c.name}.`, c);
  }),
  reorder: layerOp('reorder', async (a, index) => {
    const c = await reorderLayer(
      photoCraft(),
      index,
      str(a.layer),
      String(a.position) as Position,
      str(a.relative_to)
    );
    return changed(`Moved ${c.name} (${String(a.position)}).`, c);
  }),
  merge_down: layerOp('merge_down', async (a, index) => {
    const c = await mergeDown(photoCraft(), index, str(a.layer));
    return changed(`Merged down into ${c.name}.`, c);
  }),
  merge_visible: layerOp('merge_visible', async (_a, index) => {
    const c = await mergeVisible(photoCraft(), index);
    return changed(`Merged the visible layers into ${c.name}.`, c);
  }),
  stamp_visible: layerOp('stamp_visible', async (a, index) => {
    const c = await stampVisible(photoCraft(), index, str(a.name));
    return changed(`Stamped the visible layers into ${c.name}.`, c);
  }),
  flatten: layerOp('flatten', async (a, index) => {
    const c = await flattenImage(photoCraft(), index, a.discard_hidden === false);
    return changed(`Flattened into ${c.name}.`, c);
  }),
  group: layerOp('group', async (a, index) => {
    const names = Array.isArray(a.layers) ? (a.layers as unknown[]).map(String) : undefined;
    const c = await groupLayers(photoCraft(), index, names, str(a.name), str(a.group));
    return changed(`Grouped into ${c.name}.`, c);
  }),
  ungroup: layerOp('ungroup', async (a, index) => {
    const c = await ungroupLayers(photoCraft(), index, str(a.layer));
    return changed(`Ungrouped ${c.name}.`, c);
  }),
  rasterize: layerOp('rasterize', async (a, index) => {
    const c = await rasterizeLayer(photoCraft(), index, str(a.layer));
    return changed(`Rasterized ${c.name}.`, c);
  }),
  copy_selection: layerOp('copy_selection', async (a, index) => {
    const c = await copySelection(photoCraft(), index, str(a.layer), str(a.group), str(a.name));
    return changed(`Copied the selection to ${c.name}.`, c);
  }),
};

// ── layer_mask ──

const maskOp = (run: (a: Args, index: number) => Promise<ToolResult>): Binding =>
  direct(async (a, ctx) => {
    if (a.kind === 'vector') {
      throw new VerbError(
        'PhotoCraft layer masks here are pixel masks: leave out kind, or use kind pixel.',
        'unsupported_field',
        { editor: E, fields: ['kind'] }
      );
    }
    return run(a, docIndex(ctx));
  });

const maskBindings: Record<string, Binding> = {
  create: maskOp(async (a, index) => {
    if (a.source === 'path') {
      throw new VerbError(
        'source path makes a vector mask, which PhotoCraft does not make here.',
        'unsupported_field',
        {
          editor: E,
          fields: ['source'],
        }
      );
    }
    const c = await createMask(
      photoCraft(),
      index,
      str(a.layer),
      a.source as MaskSource | undefined
    );
    return changed(`Added a mask to ${c.name} (${c.source.replace('_', ' ')}).`, c, {
      source: c.source,
    });
  }),
  invert: maskOp(async (a, index) => {
    const c = await invertMask(photoCraft(), index, str(a.layer));
    return changed(`Inverted the mask of ${c.name}.`, c);
  }),
  delete: maskOp(async (a, index) => {
    const c = await deleteMask(photoCraft(), index, str(a.layer));
    return changed(
      c.had
        ? `Deleted the mask of ${c.name}.`
        : `${c.name} has no mask: it covers the whole canvas. Nothing was changed.`,
      c,
      { deleted: c.had }
    );
  }),
  apply: maskOp(async (a, index) => {
    const c = await applyMask(photoCraft(), index, str(a.layer));
    return changed(`Applied the mask of ${c.name} to its pixels.`, c);
  }),
  gradient: maskOp(async (a, index) => {
    refuseUnsupported(
      a,
      ['fade_to', 'fade_start', 'fade_end', 'fade_extent'],
      'draws the fade from from and to, or round from center and radius_px'
    );
    if (a.center !== undefined || a.radius_px !== undefined) {
      const r = await radialMask(
        photoCraft(),
        index,
        str(a.layer),
        a.center as number[] | undefined,
        a.radius_px === undefined ? undefined : Number(a.radius_px)
      );
      return changed(`Faded the mask of ${r.name} round from the center.`, r, {
        center: r.center,
        radius_px: r.radius,
      });
    }
    const from = a.from as number[] | undefined;
    const to = a.to as number[] | undefined;
    if (!Array.isArray(from) || !Array.isArray(to)) {
      throw new VerbError('gradient needs from and to: [x, y] each.', 'bad_input');
    }
    const c = await gradientMask(photoCraft(), index, str(a.layer), from, to);
    return changed(`Faded the mask of ${c.name}.`, c);
  }),
  set: maskOp(async (a, index) => {
    const c = await setMask(photoCraft(), index, str(a.layer), {
      enabled: a.enabled as boolean | undefined,
      linked: a.linked as boolean | undefined,
    });
    return changed(`Set the mask of ${c.name}.`, c);
  }),
};

// ── history ──

const historyBindings: Record<string, Binding> = {
  undo: direct(async (a, ctx) => {
    const asked = Number(a.steps ?? 1);
    if (ctx.undoableIs !== undefined && photoCraft().undoable(docIndex(ctx)) !== ctx.undoableIs) {
      throw new VerbError(ANOTHER_SINCE, 'bad_input');
    }
    const r = await undo(photoCraft(), docIndex(ctx), asked);
    return result(`Undid ${r.count} step(s); now at "${r.state}".${allThereWas(asked, r.count)}`, {
      undone: r.count,
      state: r.state,
    });
  }),
  redo: direct(async (a, ctx) => {
    const asked = Number(a.steps ?? 1);
    const r = await redo(photoCraft(), docIndex(ctx), asked);
    return result(`Redid ${r.count} step(s); now at "${r.state}".${allThereWas(asked, r.count)}`, {
      redone: r.count,
      state: r.state,
    });
  }),
  checkpoint: direct(async (_a, ctx) => {
    const r = await checkpoint(photoCraft(), docIndex(ctx));
    return result(`Checkpoint ${r.id} saved.`, { checkpoint_id: r.id });
  }),
  restore: direct(async (a, ctx) => {
    const id = str(a.checkpoint_id);
    if (!id) throw new VerbError('restore needs checkpoint_id.', 'bad_input');
    await restore(photoCraft(), docIndex(ctx), id);
    return result(`Restored checkpoint ${id}.`, { checkpoint_id: id });
  }),
  delete: direct(async (a, ctx) => {
    const id = str(a.checkpoint_id);
    if (!id) throw new VerbError('delete needs checkpoint_id.', 'bad_input');
    await deleteCheckpoint(photoCraft(), docIndex(ctx), id);
    return result(`Deleted checkpoint ${id}.`, { checkpoint_id: id });
  }),
};

const SELECT_MODES: SelectMode[] = [
  'all',
  'none',
  'invert',
  'subject',
  'sky',
  'rectangle',
  'ellipse',
  'polygon',
  'color_range',
  'luminance_range',
  'magic_wand',
  'layer_pixels',
  'skin_tones',
  'focus_area',
  'out_of_gamut',
  'object',
  'named_object',
];

/** A raw file, which PhotoCraft can't read: developed first, then opened. */
async function openRaw(a: Record<string, unknown>): Promise<ToolResult> {
  refuseFields(E, 'open_photo', a, ['file_path', 'bit_depth']);
  if (a.bit_depth === 32) {
    throw new VerbError(
      'A raw file develops at 8 or 16 bits: use bit_depth 8 or 16.',
      'unsupported_field',
      { editor: E, fields: ['bit_depth'] }
    );
  }
  const pc = photoCraft();
  await pc.connect();
  // One spelling for the check and the read: the system follows a link before a `..` after it.
  const file_path = resolve(requireLocalPath('file_path', a.file_path));
  // PhotoCraft holds this line only for the files that it opens itself.
  if (!pc.insideReadRoots(file_path)) {
    throw new VerbError(pc.outsideReadRoots('Nothing was opened.'), 'bad_input', {
      editor: E,
      fields: ['file_path'],
    });
  }
  return developAndOpen({ file_path, bit_depth: a.bit_depth }, E, {
    openTiff: async (tiff) => {
      const d = await openDeveloped(pc, tiff);
      return result(`Opened ${d.name}.`, {
        document: `pc:${d.index}`,
        name: d.name,
        width: d.width,
        height: d.height,
      });
    },
  });
}

export const photocraftCore: AdapterBindings = {
  open_photo: {
    default: direct(async (a, _ctx) => {
      if (typeof a.file_path === 'string' && rawExtension(a.file_path) !== undefined)
        return openRaw(a);
      refuseFields(E, 'open_photo', a, ['file_path', 'bit_depth']);
      const pc = photoCraft();
      const path = requireLocalPath('file_path', a.file_path);
      const depth = a.bit_depth === undefined ? undefined : (Number(a.bit_depth) as 8 | 16 | 32);
      const d = await openReadable(pc, path, 'Nothing was opened.', () =>
        openPhoto(pc, path, depth)
      );
      return result(
        `Opened ${d.name} (${d.width}x${d.height}).` +
          (d.warnings.length ? ` Warnings: ${d.warnings.join('; ')}` : ''),
        {
          document: `pc:${d.index}`,
          name: d.name,
          width: d.width,
          height: d.height,
          warnings: d.warnings,
        }
      );
    }),
  },
  close_photo: {
    default: direct(async (a, ctx) => {
      refuseUnsupported(
        a.save === true || a.overwrite === true ? a : {},
        ['save', 'overwrite'],
        'closes without saving: use export_photo first'
      );
      const index = docIndex(ctx);
      const { name } = await closePhoto(photoCraft(), index);
      return result(`Closed ${name}.`, { closed: index });
    }),
  },
  inspect: {
    document: inspectDoc,
    layers: inspectDoc,
    history: inspectHistory,
    selection: inspectDoc,
    layer: inspectLayer,
    metadata: inspectMetadata,
    smart_object: inspectSmartObject,
    fonts: inspectFonts,
  },
  preview: {
    default: direct(async (a, ctx) => {
      refuseFields(E, 'preview', a, ['max_px', 'region', 'quality']);
      const maxSide =
        a.max_px !== undefined ? Math.min(2048, Math.max(256, Number(a.max_px))) : undefined;
      const region = a.region as
        { x: number; y: number; width: number; height: number } | undefined;
      const p = await previewImage(
        photoCraft(),
        docIndex(ctx),
        maxSide,
        region,
        a.quality === undefined ? undefined : Number(a.quality)
      );
      const { x, y, width, height } = p.area;
      const scale = previewScale({
        document: p.document,
        picture: p,
        ...(region ? { shown: { left: x, top: y, right: x + width, bottom: y + height } } : {}),
      });
      return result(
        `${p.name}, ${region ? 'a region, ' : ''}flattened, ${p.width}x${p.height}.${scale ? ` ${scale.positions}` : ''}`,
        { view: 'image', width: p.width, height: p.height, ...scale },
        { data: p.jpeg, mimeType: 'image/jpeg' }
      );
    }),
  },
  select: Object.fromEntries(SELECT_MODES.map((m) => [m, selectOp(m)])),
  add_adjustment: {
    ...Object.fromEntries(ADJUSTMENTS.map((t) => [t, addAdjustmentLayer])),
    clarity: addClarity,
  },
  layer: layerBindings,
  layer_mask: maskBindings,
  history: historyBindings,
  export_photo: {
    default: direct(async (a, ctx) => {
      refuseFields(E, 'export_photo', a, [
        'file_path',
        'quality',
        'long_edge_px',
        'color_profile',
        'transparent',
        'ppi',
        'tiff_compression',
        'bit_depth',
        'lossless',
        'overwrite',
      ]);
      // A bare name lands in the output folder; anything else must be on this computer's drives,
      // checked before any file system call touches it.
      const raw = a.file_path;
      const bareName =
        typeof raw === 'string' && !raw.startsWith('~') && localPathProblem(raw) === 'relative';
      const path = bareName ? raw : requireLocalPath('file_path', raw);
      const only = (field: string, given: boolean, ext: RegExp, what: string) => {
        if (given && !ext.test(path)) {
          throw new VerbError(`${field} is for ${what} files: this file is not one.`, 'bad_input', {
            fields: [field],
          });
        }
      };
      only('transparent', a.transparent === true, /\.(png|webp)$/i, '.png and .webp');
      only('lossless', a.lossless !== undefined, /\.webp$/i, '.webp');
      only('bit_depth', a.bit_depth !== undefined, /\.(png|tiff?|psd)$/i, '.png, .tif and .psd');
      only('tiff_compression', a.tiff_compression !== undefined, /\.tiff?$/i, '.tif');
      const tiff = a.tiff_compression;
      if (tiff !== undefined && TIFF_COMPRESSION[String(tiff)] === undefined) {
        throw new VerbError(
          `PhotoCraft writes a .tif with tiff_compression ${Object.keys(TIFF_COMPRESSION).join(', ')}, not ${String(tiff)}.`,
          'unsupported_field',
          { editor: E, fields: ['tiff_compression'] }
        );
      }
      const quality = typeof a.quality === 'number' ? a.quality : undefined;
      const r = await exportPhoto(photoCraft(), docIndex(ctx), path, quality, {
        overwrite: a.overwrite === true,
        transparent: a.transparent === true,
        lossless: a.lossless === true,
        ...(a.bit_depth !== undefined ? { bitDepth: Number(a.bit_depth) as 8 | 16 } : {}),
        ...(a.long_edge_px !== undefined ? { longEdge: Number(a.long_edge_px) } : {}),
        ...(a.ppi !== undefined ? { ppi: Number(a.ppi) } : {}),
        ...(a.color_profile === 'srgb' ? { srgb: true } : {}),
        ...(tiff !== undefined ? { tiffCompression: TIFF_COMPRESSION[String(tiff)] } : {}),
      });
      return result(
        `Saved ${r.name} to ${r.path}.` + (r.warnings.length ? ` (${r.warnings.join('; ')})` : ''),
        {
          path: r.path,
          width: r.width,
          height: r.height,
          warnings: r.warnings,
          ...(r.facts.alpha !== undefined ? { transparent: r.facts.alpha } : {}),
          ...(r.facts.depth !== undefined ? { bit_depth: r.facts.depth } : {}),
          ...(r.facts.lossless !== undefined ? { lossless: r.facts.lossless } : {}),
        }
      );
    }),
  },
};
