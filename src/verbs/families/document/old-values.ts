/** Where each old op value of the tools the document verbs replace went; see ../../old-values.ts. */
import type { OldValueHome } from '../../old-values.js';

const MODE_TO = (tool: string, verb: string, modes: string[]): Record<string, OldValueHome> =>
  Object.fromEntries(modes.map((m) => [`${tool}.mode=${m}`, { verb, op: 'default' }]));

// The old tools' `mode` is a color mode, now the verb's color_mode field, not an op.
export const DOCUMENT_OLD_VALUES: Record<string, OldValueHome> = {
  ...MODE_TO('gimp_create_document', 'new_canvas', ['rgb', 'grayscale']),
  ...MODE_TO('ps_convert_image_mode', 'convert_mode', [
    'grayscale',
    'rgb',
    'cmyk',
    'lab',
    'bitmap',
  ]),
  ...MODE_TO('gimp_convert_image_mode', 'convert_mode', ['rgb', 'grayscale']),
};
