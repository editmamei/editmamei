/**
 * The Photoshop adapter. Photoshop's own tools act on the ACTIVE document, so `focus` activates
 * the target first. Every verb binds in its family folder (verbs/families).
 */
import { familyBindings } from '../families/index.js';
import { focusDocument, photoshopHistory, trackedHistory } from '../families/core/ps-history.js';
import { remoteDocuments } from '../../core/remote-documents.js';
import type { DocumentNames, EditorAdapter } from '../types.js';
import { accentedNamesScript, script } from './photoshop-lib.js';
import { must, sc } from './util.js';

export { BW_LUMINANCE, temperatureCurves } from './photoshop-lib.js';

const E = 'photoshop' as const;

type Listed = { id: number; name: string; active: boolean; saved?: boolean | null };

export const photoshopAdapter: EditorAdapter = {
  editor: E,
  presenceTool: 'ps_ping',
  bindings: familyBindings(E),
  history: photoshopHistory,
  undoable: (doc) => trackedHistory(doc)?.undo.length ?? 0,
  async listDocuments(ctx) {
    const open = async () =>
      (sc(await must(ctx, 'ps_document', { op: 'list' })).documents as Listed[]) ?? [];
    const remote = remoteDocuments();
    const docs = await (remote ? remote.listed(open) : open());
    return docs.map((d) => ({
      id: String(d.id),
      name: d.name,
      active: d.active,
      // Whoever closes one of these from another device has to know that something would be lost.
      ...(remote ? { unsaved: d.saved !== true } : {}),
    }));
  },
  async documentNames(doc, ctx) {
    return (await script(ctx, accentedNamesScript(Number(doc.id)))) as DocumentNames;
  },
  async focus(doc, ctx) {
    await focusDocument(doc, ctx, false);
  },
};
