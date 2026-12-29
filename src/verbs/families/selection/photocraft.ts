/**
 * The selection family in PhotoCraft: Select > Modify and its neighbours on the live selection,
 * and saved selections as alpha channels. Each binding runs PhotoCraft directly
 * (src/editors/photocraft/selection.ts).
 */
import { photoCraft } from '../../../editors/photocraft/connection.js';
import { importSelection } from '../../../editors/photocraft/mask-file.js';
import { requireLocalPath } from '../../../utils/local-path.js';
import {
  deleteSelection,
  duplicateSelection,
  listSelections,
  loadSelection,
  modifySelection,
  refineClean,
  saveSelection,
} from '../../../editors/photocraft/selection.js';
import { select, type Combine, type Step } from '../../../editors/photocraft/steps.js';
import {
  inWords,
  namedBox,
  direct,
  docIndex,
  refuseUnsupported,
  result,
  str,
  type Args,
} from '../../adapters/photocraft-lib.js';
import { VerbError, type AdapterBindings, type Binding } from '../../types.js';

type Op =
  | 'feather'
  | 'expand'
  | 'contract'
  | 'border'
  | 'smooth'
  | 'harden'
  | 'grow'
  | 'similar'
  | 'refine_edge'
  | 'transform';

/** Whole pixels, at least 1, up to PhotoCraft's limit for the command. */
function wholePx(a: Args, op: string, max: number): number {
  const px = Math.round(Number(a.px));
  if (!(px >= 1)) {
    throw new VerbError(`PhotoCraft ${op}s by 1 px or more.`, 'bad_input', { fields: ['px'] });
  }
  if (px > max) {
    throw new VerbError(`PhotoCraft ${op}s by at most ${max} px.`, 'bad_input', {
      fields: ['px'],
    });
  }
  return px;
}

/** The steps for one op, from the verb's fields. */
function change(op: Op, a: Args): Step[] | 'harden' {
  const atBounds = a.at_canvas_bounds === undefined ? undefined : a.at_canvas_bounds === true;
  switch (op) {
    case 'feather':
      return [select.featherAt(Number(a.px))];
    case 'expand':
    case 'contract':
    case 'smooth':
      return [select.modify(op, wholePx(a, op, 500), atBounds)];
    case 'border':
      return [select.modify('border', wholePx(a, 'border', 200))];
    case 'harden':
      return 'harden';
    case 'grow':
    case 'similar': {
      if (a.anti_alias === false) {
        refuseUnsupported(a, ['anti_alias'], 'always smooths the added edge');
      }
      const t = a.tolerance === undefined ? undefined : Number(a.tolerance);
      return [op === 'grow' ? select.grow(t) : select.similar(t)];
    }
    case 'refine_edge':
      return [
        select.refineEdge({
          ...(a.edge_radius_px !== undefined ? { radius: Number(a.edge_radius_px) } : {}),
          ...(a.smoothness !== undefined ? { smooth: Number(a.smoothness) } : {}),
          ...(a.feather_px !== undefined ? { feather: Number(a.feather_px) } : {}),
          ...(a.contrast !== undefined ? { contrast: Number(a.contrast) } : {}),
          ...(a.shift_edge !== undefined ? { shiftEdge: Number(a.shift_edge) } : {}),
          ...(a.decontaminate !== undefined ? { decontaminate: a.decontaminate === true } : {}),
        }),
      ];
    case 'transform': {
      const by = a.by as number[] | undefined;
      return [
        select.transform({
          ...(a.width_percent !== undefined ? { scaleX: Number(a.width_percent) } : {}),
          ...(a.height_percent !== undefined ? { scaleY: Number(a.height_percent) } : {}),
          ...(a.angle_degrees !== undefined ? { rotate: Number(a.angle_degrees) } : {}),
          ...(by ? { dx: Number(by[0]), dy: Number(by[1]) } : {}),
        }),
      ];
    }
  }
}

const LABEL: Record<Op, string> = {
  feather: 'Feather',
  expand: 'Expand selection',
  contract: 'Contract selection',
  border: 'Border selection',
  smooth: 'Smooth selection',
  harden: 'Harden selection',
  grow: 'Grow',
  similar: 'Similar',
  refine_edge: 'Refine edge',
  transform: 'Transform selection',
};

const modify = (op: Op): Binding =>
  direct(async (a, ctx) => {
    const steps = change(op, a);
    if (op === 'refine_edge' && a.decontaminate === true) {
      const r = await refineClean(
        photoCraft(),
        docIndex(ctx),
        (steps as Step[])[0]!,
        str(a.save_as)
      );
      return result(
        `${r.savedAs !== undefined ? `Saved the refined edge as "${r.savedAs}".` : 'Refined the edge of the selection.'} The cut-out without the background's color along its edge is on a new masked layer, "${r.clean}": hide "${r.from}" to see it alone, or delete it if only the selection was wanted.`,
        {
          has_selection: r.hasSelection,
          selection_bounds: namedBox(r.bounds),
          clean_layer: r.clean,
          from_layer: r.from,
          ...(r.savedAs !== undefined ? { saved_selection: r.savedAs } : {}),
        }
      );
    }
    const s = await modifySelection(photoCraft(), docIndex(ctx), LABEL[op], steps, str(a.save_as));
    return result(
      s.savedAs !== undefined
        ? `Saved the ${op.replace('_', ' ')} result as "${s.savedAs}"; the current selection is as it was.`
        : `Selection changed (${op.replace('_', ' ')}). Its box: ${inWords(s.bounds)}.`,
      {
        has_selection: s.hasSelection,
        selection_bounds: namedBox(s.bounds),
        ...(s.savedAs !== undefined ? { saved_selection: s.savedAs } : {}),
      }
    );
  });

const OPS: Op[] = [
  'feather',
  'expand',
  'contract',
  'border',
  'smooth',
  'harden',
  'grow',
  'similar',
  'refine_edge',
  'transform',
];

export const photocraftSelection: AdapterBindings = {
  modify_selection: Object.fromEntries(OPS.map((op) => [op, modify(op)])),
  saved_selection: {
    save: direct(async (a, ctx) => {
      const r = await saveSelection(photoCraft(), docIndex(ctx), String(a.name));
      return result(`${r.replaced ? 'Replaced' : 'Saved'} the selection as "${r.name}".`, {
        saved_selection: r.name,
        replaced: r.replaced,
      });
    }),
    load: direct(async (a, ctx) => {
      const s = await loadSelection(
        photoCraft(),
        docIndex(ctx),
        String(a.name),
        a.combine as Combine | undefined
      );
      return result(`Loaded "${String(a.name)}". Its box: ${inWords(s.bounds)}.`, {
        has_selection: s.hasSelection,
        selection_bounds: namedBox(s.bounds),
      });
    }),
    duplicate: direct(async (a, ctx) => {
      const r = await duplicateSelection(
        photoCraft(),
        docIndex(ctx),
        String(a.name),
        str(a.new_name)
      );
      return result(`Copied "${String(a.name)}" as "${r.name}".`, { saved_selection: r.name });
    }),
    delete: direct(async (a, ctx) => {
      await deleteSelection(photoCraft(), docIndex(ctx), String(a.name));
      return result(`Deleted the saved selection "${String(a.name)}".`, {
        deleted: String(a.name),
      });
    }),
    import: direct(async (a, ctx) => {
      const path = requireLocalPath('file_path', a.file_path);
      const r = await importSelection(
        photoCraft(),
        docIndex(ctx),
        path,
        String(a.name),
        str(a.layer)
      );
      return result(
        `${r.replaced ? 'Replaced' : 'Saved'} "${r.name}" from the mask file (${Math.round(r.fraction * 100)}% selected). The current selection is as it was.`,
        {
          saved_selection: r.name,
          replaced: r.replaced,
          fraction: r.fraction,
          placed_at: [r.box.x, r.box.y, r.box.width, r.box.height],
        }
      );
    }),
    list: direct(async (_a, ctx) => {
      const list = await listSelections(photoCraft(), docIndex(ctx));
      return result(
        list.length ? `Saved selections: ${list.join(', ')}.` : 'No saved selections.',
        { saved_selections: list.map((name) => ({ name })) }
      );
    }),
  },
};
