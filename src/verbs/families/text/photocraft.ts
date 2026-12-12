/**
 * The text and drawing family in PhotoCraft. Each binding runs PhotoCraft directly.
 */
import { photoCraft } from '../../../editors/photocraft/connection.js';
import { guides } from '../../../editors/photocraft/steps.js';
import { changeGuides } from '../../../editors/photocraft/transform.js';
import { direct, docIndex, result } from '../../adapters/photocraft-lib.js';
import { VerbError, type AdapterBindings } from '../../types.js';

export const photocraftText: AdapterBindings = {
  guides: {
    add: direct(async (a, ctx) => {
      const orientation = a.orientation === 'horizontal' ? 'horizontal' : 'vertical';
      await changeGuides(
        photoCraft(),
        docIndex(ctx),
        guides.add(orientation, Number(a.position_px))
      );
      return result(`Added a ${orientation} guide at ${Number(a.position_px)} px.`, {
        orientation,
        position_px: Number(a.position_px),
      });
    }),
    layout: direct(async (a, ctx) => {
      const columns = Number(a.columns ?? 0);
      const rows = Number(a.rows ?? 0);
      if (!(columns > 0) && !(rows > 0)) {
        throw new VerbError('guides layout needs columns or rows of 1 or more.', 'bad_input');
      }
      await changeGuides(photoCraft(), docIndex(ctx), guides.layout(columns, rows));
      return result(`Laid out ${columns} column(s) and ${rows} row(s) of guides.`, {
        columns,
        rows,
      });
    }),
    clear: direct(async (_a, ctx) => {
      await changeGuides(photoCraft(), docIndex(ctx), guides.clear());
      return result('Cleared every guide.', { cleared: true });
    }),
  },
};
