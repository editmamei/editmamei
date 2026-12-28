/** place_image op=cut_out in PhotoCraft (src/editors/photocraft/cut-out.ts). */
import { asOneCall, asVerbError, photoCraft } from '../../../editors/photocraft/connection.js';
import {
  closeTemporary,
  measureSelected,
  mergedCopy,
  putCutOut,
} from '../../../editors/photocraft/cut-out.js';
import { hasSegmenter } from '../../../detection/sam-segmenter.js';
import { docIndex } from '../../adapters/photocraft-lib.js';
import type { CutOutKit } from './cut-out.js';

const told = async <T>(work: () => Promise<T>): Promise<T> => {
  try {
    return await work();
  } catch (e) {
    throw asVerbError(e);
  }
};

export const photocraftCutOut: CutOutKit = {
  copy: (ctx, selected) =>
    told(async () => ({
      editor: ctx.doc!.editor,
      id: String(await mergedCopy(photoCraft(), docIndex(ctx), selected)),
    })),
  // PhotoCraft's own subject keeps some of what is around it, or leaves parts out: too rough to paste.
  findsThings: hasSegmenter,
  measure: (ctx, strip) => told(() => measureSelected(photoCraft(), docIndex(ctx), strip)),
  fileFor: (name) => photoCraft().writePath('.editmamei', name),
  // Only this part changes the photo: one call, so undo takes it back in one step.
  together: (work) => told(() => asOneCall(work)),
  put: (ctx, from, how) =>
    told(() => asOneCall(() => putCutOut(photoCraft(), docIndex(ctx), Number(from.id), how))),
  close: (ctx) => told(() => closeTemporary(photoCraft(), docIndex(ctx))),
};
