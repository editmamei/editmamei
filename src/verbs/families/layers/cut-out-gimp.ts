/** place_image op=cut_out in GIMP: the bridge copies the part of the photo and its mask across. */
import { gimpSelection, moveGimpImage, setGimpSelection } from '../../adapters/gimp-state.js';
import { must, sc } from '../../adapters/util.js';
import { VerbError, type BindContext } from '../../types.js';
import { flattenGimpLayers } from '../core/gimp-read.js';
import type { Box, CutOutKit } from './cut-out.js';

export const GIMP_CUT_OUT = 'gimp_cut_out';

const image = (ctx: BindContext) => Number(ctx.doc!.id);
const four = (b: Box) => [b.x, b.y, b.width, b.height];

export const gimpCutOut: CutOutKit = {
  async copy(ctx, selected) {
    const r = sc(await must(ctx, GIMP_CUT_OUT, { op: 'copy', image: image(ctx) }));
    // The copy has the image's channels, and the selection is one of them.
    if (selected) setGimpSelection(String(r.image), gimpSelection(String(image(ctx))));
    return { editor: ctx.doc!.editor, id: String(r.image) };
  },
  async measure(ctx, strip) {
    const channel = gimpSelection(String(image(ctx)));
    const r = sc(
      await must(ctx, GIMP_CUT_OUT, {
        op: 'measure',
        image: image(ctx),
        ...(channel ? { channel } : {}),
        ...(strip ? { keep: four(strip) } : {}),
      })
    ) as { width: number; height: number; box?: number[] | null };
    const [x, y, width, height] = r.box ?? [];
    return {
      width: r.width,
      height: r.height,
      ...(width ? { box: { x: x!, y: y!, width, height: height! } } : {}),
    };
  },
  async put(ctx, from, how) {
    let parent: unknown;
    if (how.group !== undefined) {
      const tree = sc(await must(ctx, 'gimp_inspect', { what: 'layers', image: image(ctx) }));
      parent = flattenGimpLayers(tree.layers).find(
        (n) => n.is_group && n.name === how.group
      )?.layer_id;
      if (typeof parent !== 'number') {
        throw new VerbError(`No group named "${how.group}".`, 'bad_input', { fields: ['group'] });
      }
    }
    const r = sc(
      await must(ctx, GIMP_CUT_OUT, {
        op: 'place',
        image: image(ctx),
        from_image: Number(from.id),
        channel: gimpSelection(from.id),
        keep: four(how.keep),
        to: four(how.to),
        name: how.name,
        ...(parent !== undefined ? { parent_group: parent } : {}),
      })
    );
    return { layer: String(r.layer) };
  },
  async close(ctx) {
    await must(ctx, 'gimp_close_document', { image: image(ctx) });
    moveGimpImage(String(image(ctx)));
  },
};
