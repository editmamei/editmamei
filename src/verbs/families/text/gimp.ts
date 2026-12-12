/**
 * The text and drawing family in GIMP: text only, as live text layers. GIMP's text tool takes
 * points, so `size_px` is converted with the image's own ppi, read first. Its `x`/`y` is already
 * the layer's top-left corner, and a restyle leaves that corner in place, as the verb means.
 * GIMP has no tools here for vector shapes, paths, guides or brush strokes.
 */
import { VerbError, type AdapterBindings, type BindContext, type Binding } from '../../types.js';
import { editorLabelFor, hexToRgb, must, sc, withFields } from '../../adapters/util.js';
import type { ToolResult } from '../../../core/tool-registry.js';

type Args = Record<string, unknown>;

const bind = (tool: string, run: Binding['run'], extra: Partial<Binding> = {}): Binding => ({
  tool,
  run,
  ...extra,
});

function image(ctx: BindContext): number {
  if (!ctx.doc) throw new VerbError(`No ${editorLabelFor(ctx, 'GIMP')} document.`, 'no_document');
  return Number(ctx.doc.id);
}

const ALIGNMENT: Record<string, string> = {
  left: 'LEFT',
  center: 'CENTER',
  right: 'RIGHT',
  justify: 'FULLYJUSTIFIED',
};

/** GIMP's largest type size, in points. */
const MAX_PT = 1296;

/** The image's vertical resolution in ppi; 72 when GIMP reports none. */
async function imagePpi(ctx: BindContext, img: number): Promise<number> {
  const r = await must(ctx, 'gimp_inspect', { what: 'document', image: img });
  const y = (sc(r).resolution as { y?: unknown } | undefined)?.y;
  return typeof y === 'number' && y > 0 ? y : 72;
}

/** A pixel size as GIMP's points at `ppi`, refused past GIMP's largest. */
export function pointsAt(px: number, ppi: number, label = 'GIMP'): number {
  const pt = Math.round(((px * 72) / ppi) * 100) / 100;
  if (pt > MAX_PT) {
    throw new VerbError(
      `size_px ${px} is more than ${label} allows here: at most ${Math.floor((MAX_PT * ppi) / 72)} px at ${ppi} ppi.`,
      'bad_input'
    );
  }
  return Math.max(1, pt);
}

function colorArgs(color: unknown): Args {
  const [red, green, blue] = hexToRgb(color);
  return { red, green, blue };
}

/** The layer a result names, under the shared key. */
function named(r: ToolResult): ToolResult {
  const name = sc(r).name;
  return typeof name === 'string' ? withFields(r, { layer: name }) : r;
}

/** The box fields for gimp_text: the box, whether to fit it, and the smallest size to try. */
function boxArgs(a: Args): Args {
  if (a.box === undefined) {
    const lone = ['fit', 'min_size_px'].filter((k) => a[k] !== undefined);
    if (lone.length) {
      throw new VerbError(`${lone.join(' and ')} go with box.`, 'bad_input', { fields: lone });
    }
    return {};
  }
  const box = a.box as { width: number; height?: number };
  if (a.fit === true && box.height === undefined) {
    throw new VerbError('fit needs a box with width and height.', 'bad_input', {
      fields: ['box'],
    });
  }
  return {
    box: { width: box.width, ...(box.height !== undefined ? { height: box.height } : {}) },
    ...(a.fit !== undefined ? { fit: a.fit } : {}),
    ...(a.min_size_px !== undefined ? { min_size: a.min_size_px } : {}),
  };
}

/** Refuse the Photoshop-only text fields: GIMP has no object finder and no Warp Text. */
function photoshopOnly(a: Args, ctx: BindContext): void {
  const fields = ['on_object', 'warp'].filter((k) => a[k] !== undefined);
  if (fields.length) {
    throw new VerbError(
      `${fields.join(' and ')} ${fields.length > 1 ? 'are' : 'is'} Photoshop only: leave ${fields.length > 1 ? 'them' : 'it'} out in ${editorLabelFor(ctx, 'GIMP')}${a.on_object !== undefined ? ', and give at' : ''}.`,
      'unsupported_field',
      { editor: 'gimp', fields }
    );
  }
}

const textOps: Record<string, Binding> = {
  create: bind(
    'gimp_text',
    async (a, ctx) => {
      photoshopOnly(a, ctx);
      if (a.at === undefined) throw new VerbError('text create needs at.', 'bad_input');
      const img = image(ctx);
      const [x, y] = (a.at as number[]).map((v) => Math.round(v));
      const pt = pointsAt(
        Number(a.size_px ?? 48),
        await imagePpi(ctx, img),
        editorLabelFor(ctx, 'GIMP')
      );
      const r = await ctx.invoke('gimp_text', {
        image: img,
        op: 'create',
        text: a.text,
        x,
        y,
        font_size: pt,
        ...(a.font !== undefined ? { font_name: a.font } : {}),
        ...colorArgs(a.color ?? '#000000'),
        alignment: ALIGNMENT[String(a.align ?? 'left')],
        ...boxArgs(a),
      });
      return r.isError ? r : named(r);
    },
    { needs: ['gimp_inspect'], unsupportedFields: ['on_object', 'warp'] }
  ),
  set: bind(
    'gimp_text',
    async (a, ctx) => {
      photoshopOnly(a, ctx);
      const img = image(ctx);
      const target: Args = {
        image: img,
        ...(typeof a.layer === 'string' ? { layer: a.layer } : {}),
      };
      // One gimp_text call per change, the font first: a font name that matches nothing is the
      // likeliest refusal, and it then stops the call before anything else changed.
      const steps: Args[] = [];
      if (a.font !== undefined || a.size_px !== undefined) {
        steps.push({
          op: 'set_font',
          ...(a.font !== undefined ? { font_name: a.font } : {}),
          ...(a.size_px !== undefined
            ? {
                font_size: pointsAt(
                  Number(a.size_px),
                  await imagePpi(ctx, img),
                  editorLabelFor(ctx, 'GIMP')
                ),
              }
            : {}),
        });
      }
      if (a.text !== undefined) steps.push({ op: 'set_content', text: a.text });
      if (a.color !== undefined) steps.push({ op: 'set_color', ...colorArgs(a.color) });
      if (a.align !== undefined) {
        steps.push({ op: 'set_alignment', alignment: ALIGNMENT[String(a.align)] });
      }
      // Last, so a fit works from the new size and wraps the new words.
      if (a.box !== undefined) steps.push({ op: 'set_box', ...boxArgs(a) });
      else boxArgs(a);
      if (!steps.length) {
        throw new VerbError(
          'text set needs something to change: text, font, size_px, color, align or box.',
          'bad_input'
        );
      }
      // GIMP renames a text layer after its new words: later steps find it by id, and the result
      // names the layer as it is now.
      let last: ToolResult | undefined;
      let at: Args = target;
      for (const s of steps) {
        last = await must(ctx, 'gimp_text', { ...at, ...s });
        const id = sc(last).layer_id;
        if (typeof id === 'number') at = { image: img, layer_id: id };
      }
      return named(last!);
    },
    { needs: ['gimp_inspect'] }
  ),
};

export const gimpText: AdapterBindings = { text: textOps };
