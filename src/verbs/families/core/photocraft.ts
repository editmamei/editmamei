/**
 * The verbs of core/spec.ts in PhotoCraft. Each binding runs PhotoCraft directly through the typed
 * functions in src/editors/photocraft (no tool in between): it turns the verb's fields into that
 * function's arguments, and its data into the verb's result. Documents are addressed by index
 * (`pc:<index>`). An adjustment is confined to the selection when this session made one in that
 * document.
 */
import { existsSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import type { ToolResult } from '../../../core/tool-registry.js';
import { asVerbError, photoCraft } from '../../../editors/photocraft/connection.js';
import { openPhoto } from '../../../editors/photocraft/open-photo.js';
import { closePhoto } from '../../../editors/photocraft/close-photo.js';
import { inspectDocument } from '../../../editors/photocraft/inspect.js';
import { previewImage } from '../../../editors/photocraft/preview.js';
import {
  deselect,
  selectAll,
  selectClassical,
  type Modifiers,
} from '../../../editors/photocraft/select.js';
import { addAdjustment } from '../../../editors/photocraft/add-adjustment.js';
import { exportPhoto } from '../../../editors/photocraft/export-photo.js';
import type { AdjustmentKind, Combine } from '../../../editors/photocraft/steps.js';
import { VerbError, type AdapterBindings, type BindContext, type Binding } from '../../types.js';
import { curvePoints, hexToRgb, refuseFields } from '../../adapters/util.js';
import { pcHasSelection, setPcSelection } from '../../adapters/photocraft-state.js';

const E = 'photocraft' as const;

type Args = Record<string, unknown>;

/**
 * A binding that runs PhotoCraft directly; its failures come back as the verb layer's refusals.
 * The body checks the call's fields first and reaches for the connection (`photoCraft()`) only to
 * run it, so a call PhotoCraft can't honour is refused the same way connected or not.
 */
const direct = (run: (a: Args, ctx: BindContext) => Promise<ToolResult>): Binding => ({
  async run(a, ctx) {
    try {
      return await run(a, ctx);
    } catch (e) {
      throw asVerbError(e);
    }
  },
});

function result(
  text: string,
  structured: Record<string, unknown>,
  image?: { data: string; mimeType: string }
): ToolResult {
  return {
    content: [{ type: 'text', text }, ...(image ? [{ type: 'image' as const, ...image }] : [])],
    structuredContent: structured,
  };
}

function docIndex(ctx: BindContext): number {
  if (!ctx.doc) throw new VerbError('No PhotoCraft document.', 'no_document');
  return Number(ctx.doc.id);
}

const select = (mode: 'all' | 'none' | 'subject' | 'sky'): Binding =>
  direct(async (a, ctx) => {
    if (a.sample_all_layers !== undefined) {
      throw new VerbError(
        "PhotoCraft's subject and sky read the whole image: leave out sample_all_layers.",
        'unsupported_field',
        { editor: E, fields: ['sample_all_layers'] }
      );
    }
    if (a.invert === true && a.combine !== undefined && a.combine !== 'replace') {
      throw new VerbError(
        'PhotoCraft inverts the whole result, not the new shape alone: use invert with combine replace.',
        'unsupported_field',
        { editor: E, fields: ['invert'] }
      );
    }
    const index = docIndex(ctx);
    const m: Modifiers = {
      ...(a.combine !== undefined ? { combine: a.combine as Combine } : {}),
      ...(a.invert === true ? { invert: true } : {}),
      // The shared default is a hard edge.
      ...(mode === 'subject' || mode === 'sky' ? { featherPx: Number(a.feather_px ?? 0) } : {}),
    };
    const t = Date.now();
    const s =
      mode === 'none'
        ? await deselect(photoCraft(), index)
        : mode === 'all'
          ? await selectAll(photoCraft(), index)
          : await selectClassical(photoCraft(), index, mode, m);
    setPcSelection(String(index), mode !== 'none');
    if (mode === 'none') return result('Selection cleared.', { has_selection: false });
    const pct = s.coverage !== undefined ? `, ${(s.coverage * 100).toFixed(1)}% of the image` : '';
    return result(
      `Selected (${mode}${pct}${m.invert ? ', inverted' : ''}) in ${Date.now() - t} ms. Bounds ${JSON.stringify(s.bounds)}.`,
      {
        method: mode,
        has_selection: s.hasSelection,
        selection_bounds: s.bounds,
        ...(s.coverage !== undefined
          ? { coverage: s.coverage, engine: 'photocraft (classical)' }
          : {}),
      }
    );
  });

/** Shared fields PhotoCraft has no control for, by type: refused rather than dropped. */
const NO_PC_FIELD: Record<string, string[]> = {
  exposure: ['offset', 'gamma'],
  vibrance: ['saturation'],
  photo_filter: ['preserve_luminosity'],
  black_and_white: ['weights', 'tint'],
};

/** add_adjustment onto a PhotoCraft adjustment kind and its settings. */
function adjustment(a: Args): { kind: AdjustmentKind; settings: Args } {
  const no = (NO_PC_FIELD[String(a.type)] ?? []).filter((k) => a[k] !== undefined);
  if (no.length) {
    throw new VerbError(
      `PhotoCraft can't honour ${no.join(', ')} on add_adjustment ${String(a.type)}. Leave ${no.length === 1 ? 'it' : 'them'} out, or use another editor.`,
      'unsupported_field',
      { editor: E, fields: no }
    );
  }
  const n = (v: unknown, d: number) => (v === undefined ? d : Number(v));
  switch (a.type) {
    case 'curves': {
      const pts = curvePoints(a.points);
      const ch = String(a.channel ?? 'value');
      return { kind: 'curves', settings: ch === 'value' ? { points: pts } : { [ch]: pts } };
    }
    case 'levels':
      refuseFields(E, 'add_adjustment levels', a, [
        'type',
        'name',
        'in_low',
        'in_high',
        'gamma',
        'out_low',
        'out_high',
      ]);
      return {
        kind: 'levels',
        settings: {
          inBlack: n(a.in_low, 0),
          inWhite: n(a.in_high, 255),
          gamma: n(a.gamma, 1),
          outBlack: n(a.out_low, 0),
          outWhite: n(a.out_high, 255),
        },
      };
    case 'exposure':
      return { kind: 'exposure', settings: { exposure: n(a.exposure, 0) } };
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
      refuseFields(E, 'add_adjustment color_balance', a, [
        'type',
        'name',
        'range',
        'cyan_red',
        'magenta_green',
        'yellow_blue',
      ]);
      const range = String(a.range ?? 'midtones');
      return {
        kind: 'colorBalance',
        settings: { [range]: [n(a.cyan_red, 0), n(a.magenta_green, 0), n(a.yellow_blue, 0)] },
      };
    }
    case 'vibrance':
      return { kind: 'vibrance', settings: { vibrance: n(a.vibrance, 0) } };
    case 'black_and_white':
      return { kind: 'blackWhite', settings: {} };
    case 'photo_filter': {
      const color = String(a.color ?? '#ec8a00');
      hexToRgb(color);
      return { kind: 'photoFilter', settings: { color, density: n(a.density, 25) } };
    }
    case 'invert':
      return { kind: 'invert', settings: {} };
  }
  throw new VerbError(`PhotoCraft can't add ${String(a.type)} here.`, 'unsupported_op', {
    editor: E,
  });
}

const ADJUSTMENTS = [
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
];

const addAdjustmentLayer = direct(async (a, ctx) => {
  const no = ['invert_mask', 'clip_to_below', 'group'].filter((k) => a[k] !== undefined);
  if (no.length) {
    throw new VerbError(
      `PhotoCraft can't honour ${no.join(', ')} on add_adjustment. Leave ${no.length === 1 ? 'it' : 'them'} out, or use another editor.`,
      'unsupported_field',
      { editor: E, fields: no }
    );
  }
  if (a.edit !== undefined) {
    throw new VerbError(
      "PhotoCraft can't re-tune an adjustment yet: add a new one.",
      'unsupported_field',
      { editor: E, fields: ['edit'] }
    );
  }
  if (a.layer !== undefined) {
    throw new VerbError(
      'PhotoCraft adds the adjustment above the selected layer; leave out layer.',
      'unsupported_field',
      { editor: E, fields: ['layer'] }
    );
  }
  const index = docIndex(ctx);
  const { kind, settings } = adjustment(a);
  const mask =
    a.mask_from_selection !== false && pcHasSelection(String(index)) ? 'selection' : 'none';
  const r = await addAdjustment(photoCraft(), index, {
    kind,
    settings,
    mask,
    ...(typeof a.name === 'string' ? { name: a.name } : {}),
  });
  return result(
    `Added ${r.name ?? kind} (layer ${r.layerId})${mask === 'selection' ? ', masked to the selection' : ''}.`,
    {
      layer_id: r.layerId,
      name: r.name,
      kind,
      masked: r.masked,
      applied_settings: r.applied,
    }
  );
});

const inspectDoc = direct(async (_a, ctx) => {
  const d = await inspectDocument(photoCraft(), docIndex(ctx));
  return result(
    `${d.name}: ${d.width}x${d.height} ${d.mode} ${d.depth}-bit, ${d.layers.length} layer(s): ` +
      d.layers
        .map(
          (l) => `${l.name} [${l.adjustment ?? l.kind}${l.mask && !l.adjustment ? ', mask' : ''}]`
        )
        .join(' / ') +
      `. Selection: ${d.hasSelection ? `yes ${JSON.stringify(d.selectionBounds)}` : 'none'}.`,
    {
      name: d.name,
      width: d.width,
      height: d.height,
      mode: d.mode,
      depth: d.depth,
      layers: d.layers,
      has_selection: d.hasSelection,
      selection_bounds: d.selectionBounds,
      history: d.history,
    }
  );
});

export const photocraftCore: AdapterBindings = {
  open_photo: {
    default: direct(async (a, _ctx) => {
      refuseFields(E, 'open_photo', a, ['file_path']);
      const d = await openPhoto(photoCraft(), String(a.file_path));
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
      refuseFields(E, 'close_photo', a, []);
      const index = docIndex(ctx);
      const { name } = await closePhoto(photoCraft(), index);
      setPcSelection(String(index), false);
      return result(`Closed ${name}.`, { closed: index });
    }),
  },
  inspect: {
    document: inspectDoc,
    layers: inspectDoc,
    history: inspectDoc,
    selection: inspectDoc,
  },
  preview: {
    default: direct(async (a, ctx) => {
      refuseFields(E, 'preview', a, ['max_px']);
      const maxSide =
        a.max_px !== undefined ? Math.min(2048, Math.max(256, Number(a.max_px))) : undefined;
      const p = await previewImage(photoCraft(), docIndex(ctx), maxSide);
      return result(
        `${p.name}, flattened, ${p.width}x${p.height}.`,
        { view: 'image', width: p.width, height: p.height },
        { data: p.jpeg, mimeType: 'image/jpeg' }
      );
    }),
  },
  select: {
    all: select('all'),
    none: select('none'),
    subject: select('subject'),
    sky: select('sky'),
  },
  add_adjustment: Object.fromEntries(ADJUSTMENTS.map((t) => [t, addAdjustmentLayer])),
  export_photo: {
    default: direct(async (a, ctx) => {
      refuseFields(E, 'export_photo', a, ['file_path', 'quality', 'overwrite']);
      const path = String(a.file_path);
      // PhotoCraft replaces a file without asking: check here, as the other editors do.
      if (a.overwrite !== true && isAbsolute(path) && existsSync(path)) {
        throw new VerbError(
          `${path} exists. Pass overwrite true to replace it, or pick another name.`,
          'bad_input'
        );
      }
      const quality = typeof a.quality === 'number' ? a.quality : undefined;
      const r = await exportPhoto(photoCraft(), docIndex(ctx), path, quality);
      return result(
        `Saved ${r.name} to ${r.path}.` + (r.warnings.length ? ` (${r.warnings.join('; ')})` : ''),
        { path: r.path, warnings: r.warnings }
      );
    }),
  },
};
