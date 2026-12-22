/**
 * The GIMP adapter. GIMP's tools take the image id directly (no active document). The verbs in
 * the new form bind in their family folders (verbs/families); what the adapter remembers about
 * selections is in gimp-state.ts.
 */
import { familyBindings } from '../families/index.js';
import { flattenGimpLayers } from '../families/core/gimp-read.js';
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
  async documentNames(doc, ctx) {
    // `document` lists the channels without measuring them, which `channels` does.
    const r = sc(await must(ctx, 'gimp_inspect', { what: 'document', image: Number(doc.id) }));
    const channels = (r.channels as { name: string }[] | undefined) ?? [];
    return {
      layers: flattenGimpLayers(r.layers).map((l) => String(l.name)),
      selections: channels.map((c) => c.name),
      paths: [],
    };
  },
};
