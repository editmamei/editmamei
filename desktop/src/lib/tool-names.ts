// Which engine tool the app's own screens call, on either surface. The engine's verb surface (Engine 2) has one tool per
// capability for every editor; an engine without verbs has per-editor tools. Pure, so it is unit tested.
import type { EditorName } from './chat/types';
import type { SettingsFile } from './cli';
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
  /** The `editor` setting; absent reads as 'auto'. */
  pinned?: SettingsFile['editor'];
}): EditorName {
  const found = { Photoshop: i.photoshopFound, GIMP: i.gimpFound, PhotoCraft: i.photocraftFound };
  const names = ['Photoshop', 'GIMP', 'PhotoCraft'] as const;
  const saved = names.find((e) => EDITOR_ID[e] === i.saved);
  const loaded = names.filter((e) => i.loaded.includes(EDITOR_ID[e]));
  if (loaded.length) {
    if (saved && loaded.includes(saved)) return saved;
    return loaded.find((e) => !i.absent.includes(EDITOR_ID[e])) ?? loaded[0];
  }
  const allowed = names.filter((e) => allows(i.pinned ?? 'auto', e));
  if (saved && allowed.includes(saved) && (saved === 'Photoshop' || found[saved] !== false)) return saved;
  return allowed.find((e) => (e === 'Photoshop' ? found[e] !== false : found[e] === true)) ?? allowed[0];
}

/** Whether the `editor` setting lets the engine have this editor. */
const allows = (pinned: SettingsFile['editor'], editor: EditorName) => pinned === 'auto' || pinned === EDITOR_ID[editor];

/**
 * An editor that is on this computer but that the engine does not have, because it looks for GIMP and PhotoCraft only
 * when it starts: it was installed since, that search ran out of time, or the `editor` setting allows it only since. Null until the engine's `status` has
 * answered, and for an editor the `editor` setting leaves out.
 */
export function editorAwaitingRestart(i: {
  loaded: readonly string[];
  absent: readonly string[];
  photoshopFound: boolean | null;
  gimpFound: boolean | null;
  photocraftFound: boolean | null;
  pinned: SettingsFile['editor'];
}): EditorName | null {
  if (!i.loaded.length) return null;
  const has = (id: string) => i.loaded.includes(id) && !i.absent.includes(id);
  if (i.gimpFound === true && !has('gimp') && allows(i.pinned, 'GIMP')) return 'GIMP';
  if (i.photocraftFound === true && !has('photocraft') && allows(i.pinned, 'PhotoCraft')) return 'PhotoCraft';
  // The engine finds Photoshop again by itself, unless it started without it.
  return i.photoshopFound === true && !i.loaded.includes('photoshop') && allows(i.pinned, 'Photoshop') ? 'Photoshop' : null;
}

/**
 * The editors on this computer that a photo can be opened in by hand, the one the engine drives first. GIMP and PhotoCraft
 * open it in their own window, so the engine need not have them. An editor the `editor` setting leaves out is not offered
 * unless the engine has it loaded.
 */
export function openChoices(i: Parameters<typeof drivenEditor>[0] & { pinned: SettingsFile['editor'] }): EditorName[] {
  const driven = drivenEditor(i);
  const found = { Photoshop: i.photoshopFound, GIMP: i.gimpFound, PhotoCraft: i.photocraftFound };
  const out = [driven, ...(['Photoshop', 'PhotoCraft', 'GIMP'] as const).filter((e) => e !== driven)].filter((editor) => {
    const id = EDITOR_ID[editor];
    if (i.loaded.includes(id) && !i.absent.includes(id)) return true;
    if (found[editor] !== true || !allows(i.pinned, editor)) return false;
    // The engine opens it in Photoshop, so it has to have that one.
    if (editor === 'Photoshop') return !i.loaded.length || i.loaded.includes(id);
    return true;
  });
  // Nothing was found: trying one says what is missing better than an empty list.
  return out.length ? out : [driven];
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
  'make_graphic', 'make_video', 'make_sound', 'make_font', 'mark_up',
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
  const silent = unreachable.find((n) => n.startsWith(`${editor}:`));
  const connected = loaded.includes(id) && !absent && !silent;
  // `status` gives each editor a few seconds. One that is on its way, busy or showing a dialog gets the same words there.
  const starting = !!silent && /\b(is still starting|is restarting|did not answer in time)\b/.test(silent);
  return {
    isError: false,
    text: res.text,
    data: { connected, ...(starting ? { starting } : {}), editors_loaded: loaded.join(', ') || 'none', open_documents: docs, default_editor: d.default_editor ?? 'automatic' }
  };
}
