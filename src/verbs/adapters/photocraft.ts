/**
 * The PhotoCraft adapter, over PhotoCraft's own MCP server (the spike's pc_* tools). Documents are
 * addressed by index. The verbs in the new form bind in their family folders (verbs/families).
 */
import { familyBindings } from '../families/index.js';
import type { EditorAdapter } from '../types.js';
import { must, sc } from './util.js';

export { resetPhotoCraftSelections } from './photocraft-state.js';

const E = 'photocraft' as const;

export const photocraftAdapter: EditorAdapter = {
  editor: E,
  presenceTool: 'pc_ping',
  bindings: { ...familyBindings(E) },
  async listDocuments(ctx) {
    const r = await must(ctx, 'pc_ping', {});
    const s = sc(r);
    const docs = (s.documents as { index: number; name: string }[]) ?? [];
    return docs.map((d) => ({ id: String(d.index), name: d.name, active: d.index === s.active }));
  },
};
