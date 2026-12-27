/** The scene family in GIMP: a new sky, which GIMP has no tool of its own for. */
import { VerbError, type AdapterBindings } from '../../types.js';
import { GIMP_CUT_OUT, gimpCutOut } from '../layers/cut-out-gimp.js';
import { placeSkyFile, RELIT, type OwnSkyKit } from './own-sky.js';

const ownSky: OwnSkyKit = {
  measure: gimpCutOut.measure,
  pick: async (ctx) => {
    const r = await ctx.beside!.run('select', 'sky', {}, ctx.doc);
    if (!r.isError) return;
    const said = r.content?.find((c) => c.type === 'text');
    throw new VerbError(said?.type === 'text' ? said.text : 'No sky was found.', 'edit_failed');
  },
};

export const gimpScene: AdapterBindings = {
  replace_sky: {
    replace: {
      needs: ['gimp_select_object', GIMP_CUT_OUT],
      unsupportedFields: ['sky', ...RELIT],
      run: (a, ctx) => placeSkyFile(a, ctx, ownSky, 'gimp', 'GIMP'),
    },
  },
};
