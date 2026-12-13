/**
 * Helpers for turning one old per-editor call into its verb call (convert.ts), shared with the
 * family folders, each of which converts the old tools its verbs replace.
 */
import { prefixOf } from './editors.js';
import type { EditorId } from './types.js';

export type Converted =
  | { verb: string; args: Record<string, unknown>; exact: true }
  | { keep: string; reason: string; exact: false };

/** One old tool's conversion: the verb call, or undefined when the verb would act differently. */
export type Conversion = (args: Record<string, unknown>) => Converted | undefined;

export const keep = (tool: string, reason: string): Converted => ({
  keep: tool,
  reason,
  exact: false,
});

export const to = (verb: string, args: Record<string, unknown>): Converted => ({
  verb,
  args,
  exact: true,
});

const DOC_FIELD: Partial<Record<EditorId, string>> = { gimp: 'image', photocraft: 'document' };

/** Move the editor's own document field to the verb's `document`. */
export function withDocument(
  editor: EditorId,
  args: Record<string, unknown>
): Record<string, unknown> {
  const field = DOC_FIELD[editor];
  const out = { ...args };
  if (field && out[field] !== undefined) {
    out.document = `${prefixOf(editor)}:${String(out[field])}`;
    delete out[field];
  }
  return out;
}

/** True when every field the call sets is one of `allowed`. */
export function only(args: Record<string, unknown>, allowed: string[]): boolean {
  return Object.keys(args).every((k) => args[k] === undefined || allowed.includes(k));
}

/** The fields the call sets beyond `used`, or undefined when there are none. */
export function rest(
  args: Record<string, unknown>,
  used: string[]
): Record<string, unknown> | undefined {
  const r: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) if (!used.includes(k) && v !== undefined) r[k] = v;
  return Object.keys(r).length ? r : undefined;
}

export function pickDefined(
  args: Record<string, unknown>,
  keys: string[]
): Record<string, unknown> {
  return Object.fromEntries(keys.filter((k) => args[k] !== undefined).map((k) => [k, args[k]]));
}

export const rgbHex = (r: unknown, g: unknown, b: unknown) =>
  '#' + [r, g, b].map((v) => Math.round(Number(v)).toString(16).padStart(2, '0')).join('');

/** Photoshop's left/top/right/bottom as a shared region, or undefined when it isn't a box. */
export function ltrbRegion(l: unknown, t: unknown, r: unknown, b: unknown) {
  const [left, top, right, bottom] = [l, t, r, b].map(Number);
  if (![left, top, right, bottom].every(Number.isFinite) || right <= left || bottom <= top)
    return undefined;
  return { x: left, y: top, width: right - left, height: bottom - top };
}
