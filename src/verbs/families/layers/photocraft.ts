/**
 * The layers family in PhotoCraft: transform_layer maps the layer's box onto corners worked out
 * from the verb's fields, place_image brings a file in as a smart object. Each binding runs
 * PhotoCraft directly (src/editors/photocraft/transform.ts).
 */
import {
  applyImage,
  calculations,
  type ChannelName,
  type ChannelSource,
} from '../../../editors/photocraft/apply-image.js';
import { photoCraft } from '../../../editors/photocraft/connection.js';
import { requireLocalPath } from '../../../utils/local-path.js';
import type { Interpolation, Point, Quad } from '../../../editors/photocraft/steps.js';
import {
  corners,
  mapBox,
  placeImage,
  scaleRotate,
  skew,
  transformLayer,
  type Box,
  type Plan,
} from '../../../editors/photocraft/transform.js';
import {
  inWords,
  namedBox,
  direct,
  docIndex,
  openReadable,
  refuseUnsupported,
  result,
  str,
  type Args,
} from '../../adapters/photocraft-lib.js';
import {
  addStyle,
  clearStyles,
  convertToSmartObject,
  copySmartObject,
  listStyles,
  removeStyle,
  setStyle,
  type Style,
} from '../../../editors/photocraft/styles.js';
import { VerbError, type AdapterBindings, type Binding } from '../../types.js';
import { placeCutOut } from './cut-out.js';
import { photocraftCutOut } from './cut-out-photocraft.js';
import { anchorFraction, freeParts, scalePercents } from './fields.js';
import { checkStyleFields, STYLE_DEFAULTS } from './photoshop.js';
import { STYLE_FIELDS } from './spec.js';

const INTERPOLATION: Record<string, Interpolation> = {
  none: 'nearest',
  linear: 'bilinear',
  cubic: 'bicubic',
};

function interpolation(a: Args): Interpolation | undefined {
  if (a.interpolation === undefined) return undefined;
  const i = INTERPOLATION[String(a.interpolation)];
  if (!i) {
    throw new VerbError(
      `PhotoCraft resamples with none, linear or cubic, not ${String(a.interpolation)}.`,
      'unsupported_field',
      { editor: 'photocraft', fields: ['interpolation'] }
    );
  }
  return i;
}

/** The anchor's point on box `b`. */
function anchorAt(b: Box, anchor: unknown): Point {
  const [fx, fy] = anchorFraction(anchor);
  return [b.x + fx * b.width, b.y + fy * b.height];
}

/** The plan for one op, from the verb's fields. */
function planOf(op: string, a: Args): (b: Box, canvas: { width: number; height: number }) => Plan {
  switch (op) {
    case 'move':
      return (b) => {
        if (a.to !== undefined && a.by !== undefined) {
          throw new VerbError('Give to or by, not both.', 'bad_input', { fields: ['to', 'by'] });
        }
        if (a.by !== undefined) {
          const by = a.by as number[];
          return { by: [by[0]!, by[1]!] };
        }
        if (a.to === undefined) throw new VerbError('move needs to or by.', 'bad_input');
        const to = a.to as number[];
        const from = anchorAt(b, a.anchor ?? 'top_left');
        return { by: [to[0]! - from[0], to[1]! - from[1]] };
      };
    case 'scale':
      return (b) => {
        const { x, y } = scalePercents(a);
        return { quad: mapBox(b, scaleRotate(x / 100, y / 100), anchorAt(b, a.anchor)) };
      };
    case 'rotate':
      return (b) => ({
        quad: mapBox(b, scaleRotate(1, 1, Number(a.angle_degrees)), anchorAt(b, a.anchor)),
      });
    case 'flip':
      return (b) => ({
        quad: mapBox(
          b,
          a.direction === 'vertical' ? [1, 0, 0, -1] : [-1, 0, 0, 1],
          anchorAt(b, a.anchor)
        ),
      });
    case 'skew':
      return (b) => {
        if (a.horizontal_degrees === undefined && a.vertical_degrees === undefined) {
          throw new VerbError('skew needs horizontal_degrees or vertical_degrees.', 'bad_input');
        }
        const m = skew(Number(a.horizontal_degrees ?? 0), Number(a.vertical_degrees ?? 0));
        return { quad: mapBox(b, m, anchorAt(b, a.anchor)) };
      };
    case 'free':
      return (b) => {
        const f = freeParts(a);
        const m = scaleRotate(f.x / 100, f.y / 100, f.angle);
        return { quad: mapBox(b, m, anchorAt(b, a.anchor), [f.dx, f.dy]) };
      };
    case 'fit':
      return (b, canvas) => {
        const r = (a.region as Box | undefined) ?? { x: 0, y: 0, ...canvas };
        const s = (a.cover === true ? Math.max : Math.min)(r.width / b.width, r.height / b.height);
        const w = b.width * s;
        const h = b.height * s;
        return {
          quad: corners({
            x: r.x + (r.width - w) / 2,
            y: r.y + (r.height - h) / 2,
            width: w,
            height: h,
          }),
        };
      };
    case 'distort':
      return () => {
        refuseUnsupported(
          a,
          ['from_selection'],
          'takes the corners as corners, not from the selection'
        );
        if (a.corners === undefined) throw new VerbError('distort needs corners.', 'bad_input');
        return { quad: (a.corners as number[][]).map((p) => [p[0]!, p[1]!]) as Quad };
      };
    default:
      throw new VerbError(`transform_layer has no op ${op}.`, 'bad_input');
  }
}

const LABEL: Record<string, string> = {
  move: 'Move',
  scale: 'Scale',
  fit: 'Fit',
  rotate: 'Rotate',
  flip: 'Flip',
  skew: 'Skew',
  free: 'Free Transform',
  distort: 'Distort',
};

const transformOp = (op: string): Binding =>
  direct(async (a, ctx) => {
    const interp = op === 'move' || op === 'flip' ? undefined : interpolation(a);
    if (op === 'move' || op === 'flip')
      refuseUnsupported(a, ['interpolation'], `${op}s without resampling`);
    const r = await transformLayer(
      photoCraft(),
      docIndex(ctx),
      str(a.layer),
      LABEL[op]!,
      planOf(op, a),
      interp
    );
    return result(`${LABEL[op]} "${r.name}". Its box now: ${inWords(r.bounds)}.`, {
      layer: r.name,
      bounds: namedBox(r.bounds),
    });
  });

/** place_image's size, from width_px, height_px or scale_percent. */
function sizeOf(a: Args): ((w: number, h: number) => Point) | undefined {
  const w = a.width_px !== undefined ? Number(a.width_px) : undefined;
  const h = a.height_px !== undefined ? Number(a.height_px) : undefined;
  const pct = a.scale_percent !== undefined ? Number(a.scale_percent) : undefined;
  if (pct !== undefined && (w !== undefined || h !== undefined)) {
    throw new VerbError('Give scale_percent, or width_px and height_px, not both.', 'bad_input', {
      fields: ['scale_percent'],
    });
  }
  if (pct !== undefined) return (iw, ih) => [(iw * pct) / 100, (ih * pct) / 100];
  if (w !== undefined && h !== undefined) return () => [w, h];
  if (w !== undefined) return (iw, ih) => [w, (ih * w) / iw];
  if (h !== undefined) return (iw, ih) => [(iw * h) / ih, h];
  return undefined;
}

// ── layer_style ──

const settingsOf = (a: Args): Args =>
  Object.fromEntries(
    Object.keys(STYLE_FIELDS).flatMap((f) => (a[f] === undefined ? [] : [[f, a[f]]]))
  );

const styleOps: Record<string, Binding> = {
  add: direct(async (a, ctx) => {
    const style = String(a.style) as Style;
    checkStyleFields(style, a);
    const settings = { ...STYLE_DEFAULTS[style], ...settingsOf(a) };
    const r = await addStyle(photoCraft(), docIndex(ctx), str(a.layer), style, settings);
    return result(`Added ${style} to "${r.layer}".`, { style, layer: r.layer, settings });
  }),
  set: direct(async (a, ctx) => {
    const style = String(a.style) as Style;
    checkStyleFields(style, a);
    const changes = settingsOf(a);
    if (!Object.keys(changes).length) {
      throw new VerbError(
        `Nothing to change: give a setting of ${style} (${Object.keys(STYLE_FIELDS)
          .filter((f) => STYLE_FIELDS[f]!.includes(style))
          .join(', ')}).`,
        'bad_input'
      );
    }
    const r = await setStyle(photoCraft(), docIndex(ctx), str(a.layer), style, changes);
    return result(`Changed ${style} on "${r.layer}".`, {
      style,
      layer: r.layer,
      settings: r.settings,
    });
  }),
  remove: direct(async (a, ctx) => {
    const style = String(a.style) as Style;
    const r = await removeStyle(photoCraft(), docIndex(ctx), str(a.layer), style);
    return result(`Removed ${style} from "${r.layer}".`, { removed: style, layer: r.layer });
  }),
  clear: direct(async (a, ctx) => {
    const r = await clearStyles(photoCraft(), docIndex(ctx), str(a.layer));
    return result(
      r.cleared ? `Removed every style from "${r.layer}".` : `"${r.layer}" has no styles.`,
      {
        cleared: r.cleared,
        layer: r.layer,
      }
    );
  }),
  list: direct(async (a, ctx) => {
    const r = await listStyles(photoCraft(), docIndex(ctx), str(a.layer));
    const names = [...r.styles.map((s) => s.style), ...r.other];
    const unread = r.styles.filter((s) => !s.settings).map((s) => s.style);
    return result(
      (names.length
        ? `${names.length} style${names.length === 1 ? '' : 's'} on "${r.layer}": ${names.join(', ')}.`
        : `No styles on "${r.layer}".`) +
        (unread.length
          ? ` PhotoCraft can't read the settings of ${unread.join(', ')} (added outside Editmamei).`
          : ''),
      {
        layer: r.layer,
        styles: r.styles.map((s) => ({
          style: s.style,
          enabled: s.enabled,
          ...(s.settings ?? {}),
        })),
        other_styles: r.other,
      }
    );
  }),
};

/** One channel of a source, checked: saved goes with a saved selection's name, and only it. */
function channelOf(
  source: unknown,
  channel: unknown,
  savedName: unknown,
  field: string
): ChannelSource {
  const c = String(channel) as ChannelName;
  if (c === 'saved' && typeof savedName !== 'string') {
    throw new VerbError(`${field} saved needs the saved selection's name.`, 'bad_input');
  }
  if (c !== 'saved' && savedName !== undefined) {
    throw new VerbError(`A saved selection's name goes with ${field} saved.`, 'bad_input');
  }
  return { layer: str(source), channel: c, ...(c === 'saved' ? { saved: String(savedName) } : {}) };
}

export const photocraftLayers: AdapterBindings = {
  layer_style: styleOps,
  smart_object: {
    convert: direct(async (a, ctx) => {
      const r = await convertToSmartObject(photoCraft(), docIndex(ctx), str(a.layer));
      return result(`Converted "${r.layer}" to a smart object.`, { layer: r.layer });
    }),
    copy: direct(async (a, ctx) => {
      const r = await copySmartObject(photoCraft(), docIndex(ctx), str(a.layer));
      return result(`Made "${r.layer}", a smart object with contents of its own.`, {
        layer: r.layer,
      });
    }),
  },
  transform_layer: Object.fromEntries(Object.keys(LABEL).map((op) => [op, transformOp(op)])),
  place_image: {
    cut_out: { run: (a, ctx) => placeCutOut(a, ctx, photocraftCutOut) },
    file: direct(async (a, ctx) => {
      const at = a.at as number[] | undefined;
      const pc = photoCraft();
      const index = docIndex(ctx);
      const path = requireLocalPath('file_path', a.file_path);
      const how = {
        ...(at ? { at: [at[0]!, at[1]!] as Point } : {}),
        ...(sizeOf(a) ? { size: sizeOf(a) } : {}),
        ...(str(a.name) !== undefined ? { name: str(a.name) } : {}),
        ...(str(a.group) !== undefined ? { group: str(a.group) } : {}),
      };
      const r = await openReadable(pc, path, 'Nothing was changed.', () =>
        placeImage(pc, index, path, how)
      );
      return result(
        `Placed "${r.name}" as a smart object. The part that shows: ${inWords(r.bounds)}.`,
        { layer: r.name, bounds: namedBox(r.bounds) }
      );
    }),
  },
  apply_image: {
    apply: direct(async (a, ctx) => {
      const r = await applyImage(photoCraft(), docIndex(ctx), {
        layer: str(a.layer),
        source: channelOf(a.source, a.channel ?? 'rgb', a.selection_name, 'channel'),
        blend: String(a.blend_mode),
        ...(a.opacity !== undefined ? { opacity: Number(a.opacity) } : {}),
        inPlace: a.in_place === true,
      });
      return result(
        `Applied ${String(a.channel ?? 'rgb')} of ${str(a.source) ?? 'merged'} (${String(a.blend_mode)}) ${r.copy ? `to a copy, "${r.layer}"` : `to "${r.layer}"`}.`,
        { layer: r.layer }
      );
    }),
    calculations: direct(async (a, ctx) => {
      if (a.channel === 'rgb') {
        throw new VerbError(
          'calculations reads one channel of each source: red, green, blue or saved.',
          'bad_input'
        );
      }
      const saved = await calculations(photoCraft(), docIndex(ctx), {
        one: channelOf(a.source, a.channel ?? 'red', a.selection_name, 'channel'),
        two: channelOf(a.source2, a.channel2 ?? 'red', a.selection_name2, 'channel2'),
        blend: String(a.blend_mode),
        ...(a.opacity !== undefined ? { opacity: Number(a.opacity) } : {}),
        ...(str(a.name) !== undefined ? { name: str(a.name) } : {}),
      });
      return result(`Saved the result as the selection "${saved}".`, { saved_selection: saved });
    }),
  },
};
