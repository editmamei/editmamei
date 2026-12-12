/**
 * The retouch family in GIMP: heal, clone and spot_heal on gimp_retouch's round brush. GIMP's
 * retouch paints the whole layer whatever is selected, so a call made while a selection is current
 * is refused rather than run outside it. fill, patch and move have no GIMP tool.
 */
import { VerbError, type AdapterBindings, type BindContext, type Binding } from '../../types.js';
import { gimpSelection } from '../../adapters/gimp-state.js';
import { editorLabelFor, must, pick, sc } from '../../adapters/util.js';
import { flattenGimpLayers } from '../core/gimp-read.js';
import { namedLayer } from './photoshop.js';

type Args = Record<string, unknown>;

function image(ctx: BindContext): number {
  if (!ctx.doc) throw new VerbError(`No ${editorLabelFor(ctx, 'GIMP')} document.`, 'no_document');
  return Number(ctx.doc.id);
}

/** gimp_retouch's fields for one call of the verb. */
export function gimpRetouchArgs(method: string, a: Args, img: number): Args {
  const out: Args = {
    image: img,
    method,
    ...pick(a, 'layer'),
    ...(a.in_place !== undefined ? { target: a.in_place ? 'in_place' : 'retouch_layer' } : {}),
  };
  if (method === 'spot_heal') {
    out.spots = (a.spots as { x: number; y: number; radius_px: number }[]).map((s) => ({
      x: s.x,
      y: s.y,
      radius: s.radius_px,
    }));
    return out;
  }
  const [dx, dy] = a.offset_px as number[];
  out.points = a.points;
  out.source_offset = { dx, dy };
  if (a.size_px !== undefined) out.brush_size = a.size_px;
  if (a.hardness_pct !== undefined) out.hardness = Number(a.hardness_pct) / 100;
  return out;
}

/** The layer_id of the one pixel layer named `name`. */
async function sourceLayerId(ctx: BindContext, img: number, name: string): Promise<number> {
  const tree = sc(await must(ctx, 'gimp_inspect', { what: 'layers', image: img }));
  const hits = flattenGimpLayers(tree.layers).filter((n) => !n.is_group && n.name === name);
  if (hits.length !== 1) {
    throw new VerbError(
      hits.length
        ? `${hits.length} layers are named "${name}", so the name can't say which to sample: rename one first.`
        : `No pixel layer is named "${name}". inspect what=layers lists them.`,
      'bad_input',
      { fields: ['source_layer'] }
    );
  }
  return Number(hits[0].layer_id);
}

const retouch = (method: string): Binding => ({
  tool: 'gimp_retouch',
  needs: ['gimp_inspect'],
  async run(a, ctx) {
    const img = image(ctx);
    const lacking = ['opacity', 'flow', 'brush'].filter((k) => a[k] !== undefined);
    if (lacking.length) {
      throw new VerbError(
        `${lacking.join(', ')} isn’t available through Editmamei yet in ${editorLabelFor(ctx, 'GIMP')}'s retouch: leave ${lacking.length > 1 ? 'them' : 'it'} out.`,
        'unsupported_field',
        { editor: 'gimp', fields: lacking }
      );
    }
    if (gimpSelection(String(img))) {
      throw new VerbError(
        `${editorLabelFor(ctx, 'GIMP')}'s retouch paints the whole layer and can't be confined to the selection. Clear it with select mode=none first, or retouch in Photoshop.`,
        'unsupported_op',
        { editor: 'gimp' }
      );
    }
    const args = gimpRetouchArgs(method, a, img);
    if (typeof a.source_layer === 'string') {
      args.source_layer_id = await sourceLayerId(ctx, img, a.source_layer);
    }
    const r = await ctx.invoke('gimp_retouch', args);
    return namedLayer(r, 'layer_name');
  },
});

export const gimpRetouch: AdapterBindings = {
  retouch: {
    heal: retouch('heal'),
    clone: retouch('clone'),
    spot_heal: retouch('spot_heal'),
  },
};
