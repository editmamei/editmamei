/**
 * The verbs of core/spec.ts in PhotoCraft, over its own MCP server (the spike's pc_* tools). Documents are
 * addressed by index. An adjustment is confined to the selection when this session made one in
 * that document. No layer, mask or history ops yet: PhotoCraft's server has no tools for them.
 */
import { existsSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { VerbError, type AdapterBindings, type BindContext, type Binding } from '../../types.js';
import { curvePoints, hexToRgb, pick, refuseFields, sc, withFields } from '../../adapters/util.js';
import { pcHasSelection, setPcSelection } from '../../adapters/photocraft-state.js';

const E = 'photocraft' as const;

type Args = Record<string, unknown>;

const bind = (tool: string, run: Binding['run']): Binding => ({ tool, run });

function docIndex(ctx: BindContext): number {
  if (!ctx.doc) throw new VerbError('No PhotoCraft document.', 'no_document');
  return Number(ctx.doc.id);
}

const OPERATION: Record<string, string> = {
  replace: 'new',
  add: 'add',
  subtract: 'subtract',
  intersect: 'intersect',
};

const select = (mode: string): Binding =>
  bind('pc_select', async (a, ctx) => {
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
    const document = docIndex(ctx);
    const r = await ctx.invoke('pc_select', {
      document,
      method: mode,
      ...(a.combine !== undefined ? { operation: OPERATION[String(a.combine)] } : {}),
      // PhotoCraft feathers 1.5 px by default; the shared default is a hard edge.
      ...(mode === 'subject' || mode === 'sky' ? { feather: Number(a.feather_px ?? 0) } : {}),
      ...(a.invert === true ? { invert: true } : {}),
    });
    if (!r.isError) setPcSelection(String(document), mode !== 'none');
    return r;
  });

/** Shared fields PhotoCraft has no control for, by type: refused rather than dropped. */
const NO_PC_FIELD: Record<string, string[]> = {
  exposure: ['offset', 'gamma'],
  vibrance: ['saturation'],
  photo_filter: ['preserve_luminosity'],
  black_and_white: ['weights', 'tint'],
};

/** add_adjustment onto a PhotoCraft adjustment kind and its settings. */
function adjustment(a: Args): { kind: string; settings: Args } {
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

const addAdjustment = bind('pc_add_adjustment_layer', (a, ctx) => {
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
  const document = docIndex(ctx);
  const { kind, settings } = adjustment(a);
  return ctx.invoke('pc_add_adjustment_layer', {
    document,
    kind,
    settings,
    ...pick(a, 'name'),
    mask:
      a.mask_from_selection !== false && pcHasSelection(String(document)) ? 'selection' : 'none',
  });
});

const inspectDoc = bind('pc_inspect', (_a, ctx) =>
  ctx.invoke('pc_inspect', { document: docIndex(ctx) })
);

export const photocraftCore: AdapterBindings = {
  open_photo: {
    default: bind('pc_open_document', async (a, ctx) => {
      refuseFields(E, 'open_photo', a, ['file_path']);
      const r = await ctx.invoke('pc_open_document', { path: a.file_path });
      const idx = sc(r).document;
      return !r.isError && typeof idx === 'number' ? withFields(r, { document: `pc:${idx}` }) : r;
    }),
  },
  close_photo: {
    default: bind('pc_close_document', async (a, ctx) => {
      refuseFields(E, 'close_photo', a, []);
      const document = docIndex(ctx);
      const r = await ctx.invoke('pc_close_document', { document });
      if (!r.isError) setPcSelection(String(document), false);
      return r;
    }),
  },
  inspect: {
    document: inspectDoc,
    layers: inspectDoc,
    history: inspectDoc,
    selection: inspectDoc,
  },
  preview: {
    default: bind('pc_get_preview', (a, ctx) => {
      refuseFields(E, 'preview', a, ['max_px']);
      return ctx.invoke('pc_get_preview', {
        document: docIndex(ctx),
        ...(a.max_px !== undefined
          ? { max_side: Math.min(2048, Math.max(256, Number(a.max_px))) }
          : {}),
      });
    }),
  },
  select: Object.fromEntries(['all', 'none', 'subject', 'sky'].map((m) => [m, select(m)])),
  add_adjustment: Object.fromEntries(ADJUSTMENTS.map((t) => [t, addAdjustment])),
  export_photo: {
    default: bind('pc_export', (a, ctx) => {
      refuseFields(E, 'export_photo', a, ['file_path', 'quality', 'overwrite']);
      const path = String(a.file_path);
      // PhotoCraft replaces a file without asking: check here, as the other editors do.
      if (a.overwrite !== true && isAbsolute(path) && existsSync(path)) {
        throw new VerbError(
          `${path} exists. Pass overwrite true to replace it, or pick another name.`,
          'bad_input'
        );
      }
      return ctx.invoke('pc_export', { document: docIndex(ctx), path, ...pick(a, 'quality') });
    }),
  },
};
