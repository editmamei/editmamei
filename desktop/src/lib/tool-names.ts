// Which engine tool the app's own screens call, on either surface. The engine's verb surface (Engine 2) has one tool per
// capability for every editor; an engine without verbs has per-editor tools. Pure, so it is unit tested.
import type { EditorName } from './chat/types';
import type { PingResult } from './engine.svelte';

type Has = (name: string) => boolean;

export type { EditorName };

export const EDITOR_ID: Record<EditorName, 'photoshop' | 'gimp' | 'photocraft'> = {
  Photoshop: 'photoshop',
  GIMP: 'gimp',
  PhotoCraft: 'photocraft'
};

/**
 * The editor a call goes to on the verb surface when it names none, chosen as the engine does: the saved default when
 * the engine has it loaded, else the first loaded one that it does not know to be missing. Until its `status` has
 * answered, the status report's findings stand in, and Photoshop while those are unknown (null).
 */
export function drivenEditor(i: {
  saved: 'auto' | 'photoshop' | 'gimp' | 'photocraft';
  /** The editors the engine has loaded; empty until its `status` has answered. */
  loaded: readonly string[];
  /** The loaded ones that the engine did not find on this computer. */
  absent: readonly string[];
  photoshopFound: boolean | null;
  gimpFound: boolean | null;
  photocraftFound: boolean | null;
}): EditorName {
  const found = { Photoshop: i.photoshopFound, GIMP: i.gimpFound, PhotoCraft: i.photocraftFound };
  const names = ['Photoshop', 'GIMP', 'PhotoCraft'] as const;
  const saved = names.find((e) => EDITOR_ID[e] === i.saved);
  const loaded = names.filter((e) => i.loaded.includes(EDITOR_ID[e]));
  if (loaded.length) {
    if (saved && loaded.includes(saved)) return saved;
    return loaded.find((e) => !i.absent.includes(EDITOR_ID[e])) ?? loaded[0];
  }
  if (saved && (saved === 'Photoshop' || found[saved] !== false)) return saved;
  return names.find((e) => (e === 'Photoshop' ? found[e] !== false : found[e] === true)) ?? 'Photoshop';
}

/**
 * An editor that is on this computer but that the engine does not have, because it looks for GIMP and PhotoCraft only
 * when it starts: it was installed since, or that search ran out of time. Null until the engine's `status` has
 * answered, and for GIMP when the `editor` setting leaves it out.
 */
export function editorAwaitingRestart(i: {
  loaded: readonly string[];
  absent: readonly string[];
  gimpFound: boolean | null;
  photocraftFound: boolean | null;
  pinned: 'auto' | 'photoshop' | 'gimp';
}): EditorName | null {
  if (!i.loaded.length) return null;
  const has = (id: string) => i.loaded.includes(id) && !i.absent.includes(id);
  if (i.gimpFound === true && !has('gimp') && i.pinned !== 'photoshop') return 'GIMP';
  return i.photocraftFound === true && !has('photocraft') ? 'PhotoCraft' : null;
}

/** An editor that a photo can be opened in, or why it cannot be now. */
export interface OpenChoice {
  editor: EditorName;
  /** What to do first; null when it can open one. */
  why: string | null;
}

/**
 * The editors on this computer that a photo can be opened in, the one the engine drives first. One that the engine does not
 * have until it starts again says so. One that the `editor` setting leaves out is not there at all.
 */
export function openChoices(i: Parameters<typeof drivenEditor>[0] & { pinned: 'auto' | 'photoshop' | 'gimp' }): OpenChoice[] {
  const driven = drivenEditor(i);
  const found = { Photoshop: i.photoshopFound, GIMP: i.gimpFound, PhotoCraft: i.photocraftFound };
  const out: OpenChoice[] = [];
  for (const editor of [driven, ...(['Photoshop', 'PhotoCraft', 'GIMP'] as const).filter((e) => e !== driven)]) {
    const id = EDITOR_ID[editor];
    const has = i.loaded.includes(id) && !i.absent.includes(id);
    // The engine looks for Photoshop again by itself, and for the others only when it starts.
    if (has || (found[editor] === true && (!i.loaded.length || (editor === 'Photoshop' && i.loaded.includes(id))))) out.push({ editor, why: null });
    else if (found[editor] === true && (editor === 'PhotoCraft' || (editor === 'GIMP' && i.pinned !== 'photoshop'))) {
      out.push({ editor, why: 'Save your open photos, then restart the engine in Settings, under Setup and repair, to use it.' });
    }
  }
  // Nothing was found: the engine says what is missing better than an empty list.
  return out.some((c) => !c.why) ? out : [{ editor: driven, why: null }, ...out.filter((c) => c.editor !== driven)];
}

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

/** The description of a Pro tool that only says why it is locked (`PRO_STUB_DESCRIPTION` in src/kernel/module-lifecycle.ts). */
export const PRO_STUB_DESCRIPTION =
  'Unavailable right now: this Editmamei Pro tool needs an active license on this machine. Call it to get the reason and how to restore it, then relay that to the user.';

/**
 * Whether the engine started without a license that works, so that its Pro tools only say why they are locked. They stay
 * locked until it starts again, also when the license works by then.
 */
export const proToolsLocked = (tools: readonly { name: string; description: string }[]): boolean =>
  tools.some((t) => (PRO_MARKERS as readonly string[]).includes(t.name) && t.description === PRO_STUB_DESCRIPTION);

/** The tool that reads and saves the person's mindsets, or null when the engine lists no Pro tools. */
export function mindsetTool(has: Has): string | null {
  if (!proToolsListed(has)) return null;
  if (has('my_mindset')) return 'my_mindset';
  if (has('ps_my_mindset')) return 'ps_my_mindset';
  return has('gimp_my_mindset') ? 'gimp_my_mindset' : null;
}

/** Whether `mindsetTool` finds one. It may still be locked: see `proToolsListed`. */
export const hasMindsets = (has: Has): boolean => mindsetTool(has) !== null;

/** The tool that reports whether an editor answers: the `status` verb, else the editor's own ping. */
export function pingTool(has: Has, editor: EditorName): string {
  if (has('status')) return 'status';
  return editor === 'GIMP' ? 'gimp_ping' : 'ps_ping';
}

/**
 * The `status` verb's answer read as the editor ping Home and Settings show. Status lists every editor; the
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
  const editors = Array.isArray(d.editors) ? (d.editors as { editor?: unknown; loaded?: unknown; not_running?: unknown }[]) : [];
  const loaded = editors.filter((e) => e.loaded === true).map((e) => String(e.editor));
  const docs = Array.isArray(d.documents) ? d.documents.length : 0;
  const id = EDITOR_ID[editor];
  // The engine loads some editors without checking that they are installed, and says so here when one is not.
  const absent = editors.some((e) => e.editor === id && e.not_running === 'absent');
  const connected = loaded.includes(id) && !absent && !unreachable.some((n) => n.startsWith(`${editor}:`));
  return {
    isError: false,
    text: res.text,
    data: { connected, editors_loaded: loaded.join(', ') || 'none', open_documents: docs, default_editor: d.default_editor ?? 'automatic' }
  };
}
