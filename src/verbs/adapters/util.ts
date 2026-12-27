/** Small helpers shared by the editor adapters. */
import type { ToolResult } from '../../core/tool-registry.js';
import { labelOf } from '../editors.js';
import { VerbError, type BindContext, type EditorId } from '../types.js';

export function sc(result: ToolResult): Record<string, unknown> {
  return (result.structuredContent ?? {}) as Record<string, unknown>;
}

export function ok(text: string, structured: Record<string, unknown> = {}): ToolResult {
  return { content: [{ type: 'text', text }], structuredContent: structured };
}

/** Copy a result, setting fields on its structured content. */
export function withFields(result: ToolResult, fields: Record<string, unknown>): ToolResult {
  return { ...result, structuredContent: { ...sc(result), ...fields } };
}

/**
 * A result whose fields later steps changed: set on the structured content, and in the JSON the
 * text ends with.
 */
export function restated(result: ToolResult, fields: Record<string, unknown>): ToolResult {
  const said = withFields(result, fields);
  const content = result.content?.map((c) => {
    if (c.type !== 'text' || typeof c.text !== 'string') return c;
    const at = c.text.indexOf('{');
    if (at < 0) return c;
    try {
      const was = JSON.parse(c.text.slice(at)) as Record<string, unknown>;
      return { ...c, text: c.text.slice(0, at) + JSON.stringify({ ...was, ...fields }, null, 2) };
    } catch {
      return c;
    }
  });
  return content ? { ...said, content } : said;
}

/** Throw if the call sets a field this editor can't honour. Silent drops make wrong edits. */
export function refuseFields(
  /** The editor, or the editor and the name this call's text gives it (editorLabelFor). */
  who: EditorId | readonly [EditorId, string],
  verb: string,
  args: Record<string, unknown>,
  allowed: readonly string[]
): void {
  const [editor, label] = typeof who === 'string' ? [who, labelOf(who)] : who;
  const extra = Object.keys(args).filter((k) => args[k] !== undefined && !allowed.includes(k));
  if (extra.length) {
    throw new VerbError(
      `${label} can't honour ${extra.join(', ')} on ${verb}. Leave ${extra.length === 1 ? 'it' : 'them'} out, or use another editor.`,
      'unsupported_field',
      { editor, fields: extra }
    );
  }
}

/** Run a tool and throw its failure as a VerbError, so a multi-step binding stops at the first. */
export async function must(
  ctx: BindContext,
  tool: string,
  args: Record<string, unknown>
): Promise<ToolResult> {
  const r = await ctx.invoke(tool, args);
  if (r.isError) {
    const text = r.content?.find((c) => c.type === 'text');
    const message = text && 'text' in text ? String(text.text) : `${tool} failed.`;
    throw new VerbError(message, 'edit_failed', { tool, ...sc(r) });
  }
  return r;
}

export function pick(args: Record<string, unknown>, ...keys: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys) if (args[k] !== undefined) out[k] = args[k];
  return out;
}

export function extOf(path: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(path);
  return m ? m[1].toLowerCase() : '';
}

/** Parse "#rrggbb" into [r, g, b]. */
export function hexToRgb(hex: unknown): [number, number, number] {
  const m = typeof hex === 'string' ? /^#?([0-9a-f]{6})$/i.exec(hex.trim()) : null;
  if (!m) throw new VerbError('color must be "#rrggbb".', 'bad_input');
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Validate curve points: [in, out] pairs, 0-255, ascending input, at least two, `most` at most. */
export function curvePoints(value: unknown, most: number): [number, number][] {
  if (!Array.isArray(value) || value.length < 2) {
    throw new VerbError('curves needs points: at least two [input, output] pairs.', 'bad_input');
  }
  if (value.length > most) {
    throw new VerbError(`curves takes at most ${most} points here.`, 'bad_input');
  }
  const pts = value.map((p) => {
    if (!Array.isArray(p) || p.length !== 2) {
      throw new VerbError('Each curve point is [input, output].', 'bad_input');
    }
    const [x, y] = p.map(Number);
    if (![x, y].every((v) => Number.isFinite(v) && v >= 0 && v <= 255)) {
      throw new VerbError('Curve values run from 0 to 255.', 'bad_input');
    }
    return [x, y] as [number, number];
  });
  for (let i = 1; i < pts.length; i++) {
    if (pts[i][0] <= pts[i - 1][0]) {
      throw new VerbError('Curve points need strictly ascending input values.', 'bad_input');
    }
  }
  return pts;
}

/**
 * A document id as this call's editor writes it: `gimp:3` in GIMP, `cloud:3` in an editor derived
 * from it. `fallback` is the binding's own editor's prefix, for a context made without one.
 */
export function docIdFor(ctx: BindContext, fallback: string, id: string | number): string {
  return `${ctx.editor?.prefix ?? fallback}:${String(id)}`;
}

/** This call's editor's name, for text the AI reads: `fallback` is the binding's own editor's. */
export function editorLabelFor(ctx: BindContext | undefined, fallback: string): string {
  return ctx?.editor?.label ?? fallback;
}

/** Why `history op=undo` kept back (`undoableIs` in types.ts). */
export const ANOTHER_SINCE =
  'Another edit was made on this photo in the meantime. Nothing was undone.';

/** What an undo or redo says when there were fewer calls to step over than it was asked for. */
export function allThereWas(asked: number, moved: number): string {
  return moved < asked ? ` ${asked} were asked for; that was all there was.` : '';
}
