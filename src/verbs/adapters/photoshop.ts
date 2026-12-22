/**
 * The Photoshop adapter. Photoshop's own tools act on the ACTIVE document, so `focus` activates
 * the target first. Every verb binds in its family folder (verbs/families).
 */
import { familyBindings } from '../families/index.js';
import { focusDocument, photoshopHistory } from '../families/core/ps-history.js';
import type { DocumentNames, EditorAdapter } from '../types.js';
import { accentedNamesScript, script } from './photoshop-lib.js';
import { must, sc } from './util.js';

export { BW_LUMINANCE, temperatureCurves } from './photoshop-lib.js';

const E = 'photoshop' as const;

export const photoshopAdapter: EditorAdapter = {
  editor: E,
  presenceTool: 'ps_ping',
  bindings: familyBindings(E),
  history: photoshopHistory,
  async listDocuments(ctx) {
    const r = await must(ctx, 'ps_document', { op: 'list' });
    const docs = (sc(r).documents as { id: number; name: string; active: boolean }[]) ?? [];
    return docs.map((d) => ({ id: String(d.id), name: d.name, active: d.active }));
  },
  async documentNames(doc, ctx) {
    return (await script(ctx, accentedNamesScript(Number(doc.id)))) as DocumentNames;
  },
  async focus(doc, ctx) {
    await focusDocument(doc, ctx, false);
  },
};
