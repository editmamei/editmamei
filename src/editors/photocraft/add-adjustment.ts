/** add_adjustment in PhotoCraft: a live adjustment layer. */
import { PhotoCraftError, type PhotoCraftBackend } from '../../backends/photocraft/backend.js';
import { readActive } from './inspect.js';
import { layer, select, type AdjustmentKind, type AdjustmentLayerOptions } from './steps.js';

export interface AdjustmentRequest extends AdjustmentLayerOptions {
  kind: AdjustmentKind;
  /** The adjustment's own PhotoCraft settings. */
  settings: Record<string, unknown>;
  /** 'selection' masks the layer to the current selection (refused when there is none). */
  mask: 'selection' | 'none';
}

export interface AdjustmentAdded {
  layerId: number | null;
  name: string | null;
  masked: boolean;
  /** The settings PhotoCraft applied, as it reports them. */
  applied: unknown;
}

export async function addAdjustment(
  pc: PhotoCraftBackend,
  index: number,
  req: AdjustmentRequest
): Promise<AdjustmentAdded> {
  await pc.editing(index);
  const before = await readActive(pc);
  if (req.mask === 'selection' && !before.hasSelection) {
    throw new PhotoCraftError(
      'The adjustment is to be masked to the selection, but nothing is selected. Nothing was changed.',
      'bad_input'
    );
  }
  // PhotoCraft masks a new adjustment layer to the current selection: clear it for a full layer.
  const steps = [
    ...(req.mask === 'none' && before.hasSelection ? [select.deselect()] : []),
    layer.newAdjustment(req.kind, req.settings, {
      name: req.name,
      opacity: req.opacity,
      mode: req.mode,
      clipToPrevious: req.clipToPrevious,
    }),
  ];
  const results = await pc.run(`Add ${req.kind}`, steps);
  const made = results[results.length - 1] as { layer?: number } | undefined;
  const after = await readActive(pc);
  const added = after.layers?.find((l) => l.id === made?.layer);
  return {
    layerId: made?.layer ?? null,
    name: added?.name ?? null,
    masked: Boolean(added?.hasMask && req.mask === 'selection'),
    applied: added?.adjustment?.params ?? null,
  };
}
