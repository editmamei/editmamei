// Which engine tool the app's own screens call, on either surface. The engine's verb surface (Engine 2) has one tool per
// capability for every editor; an engine without verbs has per-editor tools. Pure, so it is unit tested.
import type { PingResult } from './engine.svelte';

type Has = (name: string) => boolean;
export type EditorName = 'Photoshop' | 'GIMP';

/** The tool that opens a file: the verb when the engine has it, else the editor's own. */
export function openTool(has: Has, editor: EditorName): string {
  if (has('open_photo')) return 'open_photo';
  return editor === 'GIMP' ? 'gimp_open_document' : 'ps_open_document';
}

/**
 * The tools that come from the Pro module: its own, and on an engine without verbs its mindset tools under their
 * per-editor names. The mindset verbs (`my_mindset`, `plan_edit`) prove nothing: the engine always lists those.
 */
export const PRO_MARKERS = [
  'make_graphic', 'make_video', 'make_sound', 'mark_up',
  'ps_my_mindset', 'gimp_my_mindset', 'ps_plan_edit', 'gimp_plan_edit'
] as const;

/**
 * Whether the engine lists the Pro module's tools. A license that has run out lists them too, to say why they are
 * locked, so this alone is not the plan: `deriveEdition` (edition.ts) reads the license as well.
 */
export const proToolsListed = (has: Has): boolean => PRO_MARKERS.some((t) => has(t));

/** The tool that reads and saves the person's mindsets, or null when the engine has none (no Pro module). */
export function mindsetTool(has: Has): string | null {
  if (!proToolsListed(has)) return null;
  if (has('my_mindset')) return 'my_mindset';
  if (has('ps_my_mindset')) return 'ps_my_mindset';
  return has('gimp_my_mindset') ? 'gimp_my_mindset' : null;
}

/** Whether the mindset tool of the Pro module is there, under any of its names. */
export const hasMindsets = (has: Has): boolean => mindsetTool(has) !== null;

/** The tool that reports whether an editor answers: the `status` verb, else the editor's own ping. */
export function pingTool(has: Has, editor: EditorName): string {
  if (has('status')) return 'status';
  return editor === 'GIMP' ? 'gimp_ping' : 'ps_ping';
}

/**
 * The `status` verb's answer read as the editor ping the Home and Health screens show. Status lists every editor; the
 * ping is about the one the app drives (`editor`). An unreachable editor is named in `unreachable` ("GIMP: did not
 * answer in time"), which is what "not connected" means here.
 */
export function pingFromStatus(
  res: { isError: boolean; text: string; data: Record<string, unknown> | null },
  editor: EditorName
): PingResult {
  if (res.isError) return { isError: true, text: res.text, data: null };
  const d = res.data ?? {};
  const unreachable = Array.isArray(d.unreachable) ? (d.unreachable as unknown[]).filter((x): x is string => typeof x === 'string') : [];
  const editors = Array.isArray(d.editors) ? (d.editors as { editor?: unknown; loaded?: unknown }[]) : [];
  const loaded = editors.filter((e) => e.loaded === true).map((e) => String(e.editor));
  const docs = Array.isArray(d.documents) ? d.documents.length : 0;
  const id = editor === 'GIMP' ? 'gimp' : 'photoshop';
  const connected = loaded.includes(id) && !unreachable.some((n) => n.startsWith(`${editor}:`));
  return {
    isError: false,
    text: res.text,
    data: { connected, editors_loaded: loaded.join(', ') || 'none', open_documents: docs, default_editor: d.default_editor ?? 'automatic' }
  };
}
