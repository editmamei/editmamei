/**
 * The PhotoCraft adapter. Its ops run PhotoCraft directly (src/editors/photocraft), so no tool
 * named by presenceTool is ever registered: PhotoCraft is present while the PhotoCraft module has
 * set the connection and this edition allows the editor. Documents are addressed by index. The verbs bind in their family
 * folders (verbs/families).
 */
import { familyBindings } from '../families/index.js';
import {
  asOneCall,
  asVerbError,
  inPhotoCraftScope,
  photoCraft,
  photoCraftPresent,
} from '../../editors/photocraft/connection.js';
import { listPaths } from '../../editors/photocraft/drawing.js';
import { readActive } from '../../editors/photocraft/inspect.js';
import { flatten, type RawLayer } from '../../editors/photocraft/layers.js';
import { withLimits } from '../limits.js';
import type { EditorAdapter } from '../types.js';
import { PHOTOCRAFT_LIMITS } from './photocraft-limits.js';
import { ok } from './util.js';

const E = 'photocraft' as const;

export const photocraftAdapter: EditorAdapter = {
  editor: E,
  presenceTool: 'pc_ping',
  present: photoCraftPresent,
  documentsPerConversation: inPhotoCraftScope,
  together: asOneCall,
  undoable: (doc) => photoCraft().undoable(Number(doc.id)),
  async ping() {
    try {
      const pc = photoCraft();
      await pc.connect();
      const s = await pc.session();
      return ok(`Connected to ${pc.version ?? 'PhotoCraft'} (${pc.config.mode}).`, {
        version: pc.version,
        mode: pc.config.mode,
        degraded: pc.missing.map((id) => `command ${id}`),
        documents: s.documents.length,
      });
    } catch (e) {
      throw asVerbError(e);
    }
  },
  bindings: withLimits(familyBindings(E), PHOTOCRAFT_LIMITS),
  documentNames(doc) {
    // One call, so another call can't make its own document active between the reads.
    return asOneCall(async () => {
      const pc = photoCraft();
      const paths = await listPaths(pc, Number(doc.id));
      const d = await readActive(pc);
      return {
        layers: flatten(d.layers as RawLayer[] | undefined).map((l) => l.name),
        selections: (d.channels?.alpha ?? []).map((c) => c.name),
        paths: paths.names,
      };
    });
  },
  async listDocuments() {
    try {
      const s = await photoCraft().session();
      return s.documents.map((d) => ({
        id: String(d.index),
        name: d.name,
        active: d.index === s.active,
      }));
    } catch (e) {
      throw asVerbError(e);
    }
  },
};
