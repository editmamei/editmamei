/**
 * The GIMP adapter. GIMP's tools take the image id directly (no active document). The verbs in
 * the new form bind in their family folders (verbs/families); what the adapter remembers about
 * selections is in gimp-state.ts.
 */
import { familyBindings } from '../families/index.js';
import type { EditorAdapter } from '../types.js';
import { must, sc } from './util.js';

export { gimpSelection, resetGimpSelections } from './gimp-state.js';

const E = 'gimp' as const;

export const gimpAdapter: EditorAdapter = {
  editor: E,
  presenceTool: 'gimp_ping',
  bindings: { ...familyBindings(E) },
  async listDocuments(ctx) {
    const r = await must(ctx, 'gimp_inspect', { what: 'documents' });
    const docs = (sc(r).documents as { image: number }[]) ?? [];
    return docs.map((d) => ({ id: String(d.image), name: `image ${d.image}`, active: false }));
  },
};
