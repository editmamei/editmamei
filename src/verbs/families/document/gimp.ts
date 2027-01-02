/**
 * The document family in GIMP. GIMP's tools take the image id directly and each returns the new
 * size. A new canvas returns its document id. GIMP has no undo here, and refuses to resize, rotate
 * or flip, or move content in a canvas change, while a live filter is masked (its mask would no
 * longer line up); those refusals come back as GIMP words them.
 */
import { VerbError, type AdapterBindings, type BindContext, type Binding } from '../../types.js';
import {
  docIdFor,
  editorLabelFor,
  must,
  ok,
  pick,
  refuseFields,
  sc,
  withFields,
} from '../../adapters/util.js';
import {
  aspectFrame,
  checkConvert,
  checkCropForm,
  checkCropRegion,
  checkResize,
  parseAspect,
  type Box,
} from './shared.js';
import { platformOf, platformReport, platformScale, scaleAfterCrop } from './platforms.js';

const E = 'gimp' as const;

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

/** The fills a new GIMP image starts with. */
const NEW_FILL: Record<string, string> = {
  '#ffffff': 'white',
  '#000000': 'black',
  transparent: 'transparent',
};

/** The first field of a new_canvas call that GIMP can't make, if there is one. */
export function notForGimpCanvas(
  a: Record<string, unknown>
): 'name' | 'color_mode' | 'fill' | undefined {
  if (a.name !== undefined) return 'name';
  if (a.color_mode !== undefined && !['rgb', 'grayscale'].includes(String(a.color_mode)))
    return 'color_mode';
  return fillOf(a) ? undefined : 'fill';
}

const fillOf = (a: Record<string, unknown>): string | undefined =>
  NEW_FILL[String(a.fill ?? '#ffffff').toLowerCase()];

const newCanvas = bind('gimp_create_document', async (a, ctx) => {
  const refused = notForGimpCanvas(a);
  if (refused === 'name') {
    throw new VerbError(
      `${editorLabelFor(ctx, 'GIMP')} names a new image only when it is saved: leave out name, and give the file name to export_photo.`,
      'unsupported_field',
      { editor: E, fields: ['name'] }
    );
  }
  if (refused === 'color_mode') {
    throw new VerbError(
      `${editorLabelFor(ctx, 'GIMP')} makes rgb or grayscale images only.`,
      'unsupported_field',
      {
        editor: E,
        fields: ['color_mode'],
      }
    );
  }
  if (refused) {
    throw new VerbError(
      `${editorLabelFor(ctx, 'GIMP')} starts a new image white ("#ffffff"), black ("#000000") or transparent only.`,
      'unsupported_field',
      { editor: E, fields: ['fill'] }
    );
  }
  const r = await ctx.invoke('gimp_create_document', {
    width: a.width,
    height: a.height,
    ...(a.color_mode !== undefined ? { mode: a.color_mode } : {}),
    fill: fillOf(a),
    ...(a.bit_depth === 16 || a.bit_depth === 32 ? { precision: String(a.bit_depth) } : {}),
    ...(a.ppi !== undefined ? { ppi: a.ppi } : {}),
  });
  if (r.isError) return r;
  const id = sc(r).image;
  return typeof id === 'number' ? withFields(r, { document: docIdFor(ctx, 'gimp', id) }) : r;
});

const crop = bind(
  'gimp_crop_document',
  async (a, ctx) => {
    checkCropForm(a);
    const platform = a.platform !== undefined ? platformOf(a.platform) : undefined;
    const framed = a.aspect !== undefined || platform !== undefined;
    let r = a.region as Region;
    if (framed) {
      const ratio = platform ? platform.aspect : parseAspect(a.aspect);
      const doc = sc(await must(ctx, 'gimp_inspect', { what: 'document', image: image(ctx) }));
      const width = Number(doc.width);
      const height = Number(doc.height);
      if (!(width > 0 && height > 0)) {
        throw new VerbError(
          `Couldn't read the image size for ${platform ? 'platform' : 'aspect'}.`,
          'edit_failed'
        );
      }
      r = aspectFrame({ width, height }, ratio, a.keep as Box[]);
    }
    checkCropRegion(r);
    const res = await ctx.invoke('gimp_crop_document', {
      image: image(ctx),
      left: r.x,
      top: r.y,
      width: r.width,
      height: r.height,
    });
    if (res.isError || !framed) return res;
    if (!platform) return withFields(res, { region: r });
    let final = { width: r.width, height: r.height };
    const to = platformScale(final, platform);
    if (to) {
      await scaleAfterCrop(r, to, () =>
        must(ctx, 'gimp_resize_image', { image: image(ctx), ...to })
      );
      final = to;
    }
    const report = platformReport(platform, final);
    return ok(report.text, { ...report.fields, region: r });
  },
  { needs: ['gimp_inspect'] }
);

const resize = bind(
  'gimp_resize_image',
  (a, ctx) => {
    refuseFields([E, editorLabelFor(ctx, 'GIMP')], 'resize', a, [
      'long_edge_px',
      'width',
      'height',
    ]);
    checkResize(a);
    return ctx.invoke('gimp_resize_image', {
      image: image(ctx),
      ...pick(a, 'width', 'height'),
      ...(a.long_edge_px !== undefined ? { long_edge: a.long_edge_px } : {}),
    });
  },
  { unsupportedFields: ['resample'] }
);

const canvasSize = bind(
  'gimp_canvas',
  async (a, ctx) => {
    const img = image(ctx);
    const fill = a.fill === undefined ? undefined : String(a.fill).toLowerCase();
    if (a.offset !== undefined && a.anchor !== undefined) {
      throw new VerbError('Give anchor or offset, not both.', 'bad_input');
    }
    const [ox, oy] = (a.offset as number[] | undefined) ?? [];
    const r = await ctx.invoke('gimp_canvas', {
      image: img,
      width: a.width,
      height: a.height,
      ...pick(a, 'anchor'),
      ...(a.offset !== undefined ? { offset_x: ox, offset_y: oy } : {}),
      ...(fill !== undefined ? { fill } : {}),
    });
    if (r.isError || fill === undefined || fill === 'transparent') return r;
    // GIMP names the new bottom layer itself ("Canvas Fill", numbered when taken): read it back.
    const tree = await ctx.invoke('gimp_inspect', { what: 'layers', image: img });
    const layers = (sc(tree).layers ?? []) as { name?: string }[];
    const name = layers[layers.length - 1]?.name;
    return typeof name === 'string' ? withFields(r, { fill_layer: name }) : r;
  },
  { needs: ['gimp_inspect'] }
);

const rotate = bind('gimp_transform_canvas', (a, ctx) =>
  // The rotated image takes the rotated size (a quarter turn swaps the sides), as in Photoshop.
  ctx.invoke('gimp_transform_canvas', {
    image: image(ctx),
    op: 'rotate',
    degrees: a.angle_degrees,
    expand: a.expand !== false,
  })
);

const flip = bind('gimp_transform_canvas', (a, ctx) =>
  ctx.invoke('gimp_transform_canvas', {
    image: image(ctx),
    op: 'flip',
    orientation: a.direction,
  })
);

const convertMode = bind(
  'gimp_convert_image_mode',
  async (a, ctx) => {
    checkConvert(a);
    if (a.bit_depth !== undefined) {
      throw new VerbError(
        `${editorLabelFor(ctx, 'GIMP')} can’t change bits per channel here. Open the photo with open_photo bit_depth 16 instead.`,
        'unsupported_field',
        { editor: E, fields: ['bit_depth'] }
      );
    }
    if (!['rgb', 'grayscale'].includes(String(a.color_mode))) {
      throw new VerbError(
        `${editorLabelFor(ctx, 'GIMP')} converts between rgb and grayscale only.`,
        'unsupported_field',
        {
          editor: E,
          fields: ['color_mode'],
        }
      );
    }
    const r = await ctx.invoke('gimp_convert_image_mode', {
      image: image(ctx),
      mode: a.color_mode,
    });
    if (r.isError) return r;
    // GIMP's mode change never merges layers.
    return withFields(r, { color_mode: a.color_mode, flattened: false });
  },
  { unsupportedFields: ['bit_depth', 'screen_lpi', 'screen_angle_degrees', 'dot_shape'] }
);

export const gimpDocument: AdapterBindings = {
  new_canvas: { default: newCanvas },
  crop: { default: crop },
  resize: { default: resize },
  canvas_size: { default: canvasSize },
  transform_image: { rotate, flip },
  convert_mode: { default: convertMode },
};
