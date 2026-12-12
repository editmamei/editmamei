/**
 * The scene family in PhotoCraft: read_scene measured on this computer from the document's
 * composite, with the same detectors and facets as Photoshop's.
 */
import { photoCraft } from '../../../editors/photocraft/connection.js';
import { readSceneIn } from '../../../editors/photocraft/scene.js';
import { direct, docIndex } from '../../adapters/photocraft-lib.js';
import type { AdapterBindings } from '../../types.js';
import { measuredScene } from './photoshop.js';

const readScene = direct(async (a, ctx) => {
  // Every call measures afresh, so refresh has nothing to change.
  const r = await readSceneIn(photoCraft(), docIndex(ctx), {
    ...(a.max_px !== undefined ? { maxPx: Number(a.max_px) } : {}),
    annotate: a.show_boxes === true,
  });
  return measuredScene({
    content: r.image ? [{ type: 'image', data: r.image, mimeType: 'image/jpeg' }] : [],
    structuredContent: r.structured,
  });
});

export const photocraftScene: AdapterBindings = {
  read_scene: { default: readScene },
};
