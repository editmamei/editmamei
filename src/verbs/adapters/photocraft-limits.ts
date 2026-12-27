/**
 * What PhotoCraft's bindings refuse that the rules (needs/) don't say it lacks, by verb and op: a
 * call that asks is put right another way, but PhotoCraft has no control for it. limits.ts leaves
 * these out of the list where PhotoCraft is the only editor, with what the rules say.
 */
import type { Limits } from '../limits.js';

const VECTOR: Limits = { unsupportedValues: { kind: ['vector'] } };
const SAMPLING: Limits = { unsupportedValues: { interpolation: ['nohalo', 'lohalo'] } };
const lacks = (...unsupportedFields: string[]): Limits => ({ unsupportedFields });

export const PHOTOCRAFT_LIMITS: Record<string, Record<string, Limits>> = {
  transform_image: { rotate: lacks('expand') },
  layer_mask: {
    create: { unsupportedValues: { kind: ['vector'], source: ['path'] } },
    delete: VECTOR,
    set: VECTOR,
    gradient: lacks('fade_to', 'fade_start', 'fade_end', 'fade_extent'),
  },
  export_photo: { default: { unsupportedValues: { tiff_compression: ['packbits', 'jpeg'] } } },
  transform_layer: {
    scale: SAMPLING,
    fit: SAMPLING,
    rotate: SAMPLING,
    skew: SAMPLING,
    free: SAMPLING,
    distort: { ...lacks('from_selection'), ...SAMPLING },
  },
  text: { create: lacks('on_object') },
};
