/**
 * The layers family in GIMP: moving and reshaping a layer, and placing an image. GIMP transforms
 * turn, flip and skew a layer around its own center only, and have no four-corner distort; layer
 * styles, smart objects and channel blends are Photoshop's. A transform takes the whole layer,
 * as in Photoshop: GIMP's own tool never looks at the selection.
 */
import { VerbError, type AdapterBindings, type BindContext, type Binding } from '../../types.js';
import { editorLabelFor, must, sc, withFields } from '../../adapters/util.js';
import { gimpLayerStyle } from './gimp-style.js';
import { flattenGimpLayers } from '../core/gimp-read.js';
import { placeCutOut } from './cut-out.js';
import { GIMP_CUT_OUT, gimpCutOut } from './cut-out-gimp.js';
import { anchorFraction, freeParts, scalePercents } from './fields.js';

const E = 'gimp' as const;

type Args = Record<string, unknown>;
type Box = { x: number; y: number; width: number; height: number };

const T = 'gimp_transform_layer';

const bind = (tool: string, run: Binding['run'], extra: Partial<Binding> = {}): Binding => ({
  tool,
  run,
  ...extra,
});

function image(ctx: BindContext): number {
  if (!ctx.doc) throw new VerbError(`No ${editorLabelFor(ctx, 'GIMP')} document.`, 'no_document');
  return Number(ctx.doc.id);
}

const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;

const xy = (v: unknown) => {
  const [x, y] = v as number[];
  return { x, y };
};

/** The image and the layer a transform call targets. */
const target = (a: Args, ctx: BindContext): Args => ({
  image: image(ctx),
  ...(typeof a.layer === 'string' ? { layer: a.layer } : {}),
});

function boxOf(r: { structuredContent?: unknown }): Box | undefined {
  const b = (r.structuredContent as { bounds?: Partial<Box> } | undefined)?.bounds;
  if (num(b?.x) === undefined || num(b?.y) === undefined || !num(b?.width) || !num(b?.height))
    return undefined;
  return b as Box;
}

/** The layer's box now: GIMP reports it after any transform, so a move by nothing reads it. */
async function layerBox(ctx: BindContext, t: Args): Promise<Box> {
  const b = boxOf(await must(ctx, T, { ...t, op: 'move', delta: { x: 0, y: 0 } }));
  if (!b) throw new VerbError("Couldn't read the layer's size.", 'edit_failed');
  return b;
}

/** GIMP turns, flips and skews a layer around its own center only. */
function centerOnly(a: Args, op: string, ctx: BindContext): void {
  if (a.anchor !== undefined && a.anchor !== 'center') {
    throw new VerbError(
      `${editorLabelFor(ctx, 'GIMP')} ${op}s a layer around its own center only: leave out anchor, or use another editor.`,
      'unsupported_field',
      { editor: E, fields: ['anchor'] }
    );
  }
}

/** The resampling filter, when the call names one: GIMP's own default is cubic. */
const resample = (a: Args): Args =>
  a.interpolation !== undefined ? { interpolation: a.interpolation } : {};

const transformOps: Record<string, Binding> = {
  move: bind(T, async (a, ctx) => {
    const t = target(a, ctx);
    if ((a.to === undefined) === (a.by === undefined)) {
      throw new VerbError('move takes to or by: one of them.', 'bad_input');
    }
    if (a.by !== undefined) {
      if (a.anchor !== undefined) throw new VerbError('anchor goes with to, not by.', 'bad_input');
      return ctx.invoke(T, { ...t, op: 'move', delta: xy(a.by) });
    }
    const to = xy(a.to);
    const anchor = String(a.anchor ?? 'top_left');
    if (anchor === 'top_left') return ctx.invoke(T, { ...t, op: 'move', absolute: to });
    if (anchor === 'center') return ctx.invoke(T, { ...t, op: 'move', center_on: to });
    const b = await layerBox(ctx, t);
    const [fx, fy] = anchorFraction(anchor);
    return ctx.invoke(T, {
      ...t,
      op: 'move',
      absolute: { x: to.x - fx * b.width, y: to.y - fy * b.height },
    });
  }),
  scale: bind(T, async (a, ctx) => {
    const t = target(a, ctx);
    const { x, y } = scalePercents(a);
    const scale = x === y ? { scale_percent: x } : { scale_x_percent: x, scale_y_percent: y };
    if (a.anchor === undefined || a.anchor === 'center') {
      return ctx.invoke(T, { ...t, op: 'scale', ...scale, ...resample(a) });
    }
    // GIMP scales around the center: scale, then put the anchor point back where it was.
    const before = await layerBox(ctx, t);
    const r = await must(ctx, T, { ...t, op: 'scale', ...scale, ...resample(a) });
    const after = boxOf(r) ?? {
      ...before,
      width: (before.width * x) / 100,
      height: (before.height * y) / 100,
    };
    const [fx, fy] = anchorFraction(a.anchor);
    return ctx.invoke(T, {
      ...t,
      op: 'move',
      absolute: {
        x: before.x + fx * before.width - fx * after.width,
        y: before.y + fy * before.height - fy * after.height,
      },
    });
  }),
  fit: bind(T, async (a, ctx) => {
    const t = target(a, ctx);
    if (a.region === undefined) {
      return ctx.invoke(T, {
        ...t,
        op: 'fit',
        mode: a.cover === true ? 'fill' : 'fit',
        ...resample(a),
      });
    }
    const region = a.region as Box;
    const b = await layerBox(ctx, t);
    const pick = a.cover === true ? Math.max : Math.min;
    const percent = pick(region.width / b.width, region.height / b.height) * 100;
    if (percent < 1 || percent > 10000) {
      throw new VerbError(
        `Fitting needs a scale of ${percent.toFixed(1)}%, outside ${editorLabelFor(ctx, 'GIMP')}'s 1-10000%.`,
        'bad_input'
      );
    }
    await must(ctx, T, { ...t, op: 'scale', scale_percent: percent, ...resample(a) });
    return ctx.invoke(T, {
      ...t,
      op: 'move',
      center_on: { x: region.x + region.width / 2, y: region.y + region.height / 2 },
    });
  }),
  rotate: bind(T, async (a, ctx) => {
    centerOnly(a, 'rotate', ctx);
    return ctx.invoke(T, {
      ...target(a, ctx),
      op: 'rotate',
      degrees: a.angle_degrees,
      ...resample(a),
    });
  }),
  flip: bind(T, async (a, ctx) => {
    centerOnly(a, 'flip', ctx);
    return ctx.invoke(T, { ...target(a, ctx), op: 'flip', axis: a.direction });
  }),
  skew: bind(T, async (a, ctx) => {
    centerOnly(a, 'skew', ctx);
    const h = num(a.horizontal_degrees);
    const v = num(a.vertical_degrees);
    if (h === undefined && v === undefined) {
      throw new VerbError('skew needs horizontal_degrees or vertical_degrees.', 'bad_input');
    }
    return ctx.invoke(T, {
      ...target(a, ctx),
      op: 'skew',
      ...resample(a),
      ...(h !== undefined ? { skew_h_degrees: h } : {}),
      ...(v !== undefined ? { skew_v_degrees: v } : {}),
    });
  }),
  free: bind(T, async (a, ctx) => {
    if (a.anchor !== undefined && a.anchor !== 'center') {
      throw new VerbError(
        `${editorLabelFor(ctx, 'GIMP')} free-transforms a layer around its own center only: leave out anchor, or use another editor.`,
        'unsupported_field',
        { editor: E, fields: ['anchor'] }
      );
    }
    const f = freeParts(a);
    return ctx.invoke(T, {
      ...target(a, ctx),
      op: 'free',
      scale_x_percent: f.x,
      scale_y_percent: f.y,
      degrees: f.angle,
      offset_x: f.dx,
      offset_y: f.dy,
      ...resample(a),
    });
  }),
};

const placeImage = bind(
  'gimp_place_image',
  async (a, ctx) => {
    if ((a.width_px !== undefined || a.height_px !== undefined) && a.scale_percent !== undefined) {
      throw new VerbError('Give width_px and height_px, or scale_percent, not both.', 'bad_input');
    }
    const img = image(ctx);
    let parent: number | undefined;
    if (typeof a.group === 'string') {
      const tree = sc(await must(ctx, 'gimp_inspect', { what: 'layers', image: img })).layers;
      const found = flattenGimpLayers(tree).find((n) => n.is_group && n.name === a.group);
      if (typeof found?.layer_id !== 'number') {
        throw new VerbError(`No group named "${a.group}".`, 'bad_input', { fields: ['group'] });
      }
      parent = found.layer_id;
    }
    const [x, y] = (a.at as number[] | undefined) ?? [0, 0];
    const at = { x: Math.round(x), y: Math.round(y) };
    const r = await must(ctx, 'gimp_place_image', {
      image: img,
      file_path: a.file_path,
      ...at,
      ...(a.width_px !== undefined ? { width: Math.round(Number(a.width_px)) } : {}),
      ...(a.height_px !== undefined ? { height: Math.round(Number(a.height_px)) } : {}),
      ...(typeof a.name === 'string' ? { name: a.name } : {}),
      ...(parent !== undefined ? { parent_group: parent, position: 0 } : {}),
    });
    const placed = sc(r);
    const layer = typeof placed.name === 'string' ? placed.name : undefined;
    if (a.scale_percent !== undefined) {
      if (typeof placed.layer_id !== 'number') {
        throw new VerbError(
          "Placed the image, but couldn't find its layer to scale.",
          'edit_failed'
        );
      }
      const t = { image: img, layer_id: placed.layer_id };
      // GIMP scales around the center: scale, then put the top-left corner back on at.
      await must(ctx, T, { ...t, op: 'scale', scale_percent: a.scale_percent });
      await must(ctx, T, { ...t, op: 'move', absolute: at });
    }
    return layer !== undefined ? withFields(r, { layer }) : r;
  },
  { needs: [T, 'gimp_inspect'] }
);

export const gimpLayers: AdapterBindings = {
  layer_style: gimpLayerStyle,
  transform_layer: transformOps,
  place_image: {
    file: placeImage,
    cut_out: bind(GIMP_CUT_OUT, (a, ctx) => placeCutOut(a, ctx, gimpCutOut), {
      needs: ['gimp_inspect', 'gimp_close_document'],
    }),
  },
};
