// The "Default editor" choice in Settings: which loaded editor a verb call goes to (Engine 2). Pure, so it is unit tested.
import type { DefaultEditorSetting } from './cli';

export interface EditorOption {
  value: DefaultEditorSetting;
  label: string;
}

const LABEL: Record<DefaultEditorSetting, string> = {
  auto: 'Automatic',
  photoshop: 'Photoshop',
  gimp: 'GIMP',
  photocraft: 'PhotoCraft'
};

/**
 * Automatic, then each editor that is present. An editor already saved as the default stays in the list when it is
 * missing now, marked, so the choice never shows blank and the person can see what is saved.
 */
export function defaultEditorOptions(i: {
  photoshopFound: boolean | null;
  gimpFound: boolean | null;
  photocraftFound: boolean | null;
  /** Editors the engine has loaded (the status verb's list), and whether the per-editor PhotoCraft tool is there. */
  loadedEditors: readonly string[];
  hasPhotocraftTool: boolean;
  saved: DefaultEditorSetting;
}): EditorOption[] {
  const present: Record<Exclude<DefaultEditorSetting, 'auto'>, boolean> = {
    photoshop: i.photoshopFound === true,
    gimp: i.gimpFound === true,
    photocraft: i.photocraftFound === true || i.hasPhotocraftTool || i.loadedEditors.includes('photocraft')
  };
  const out: EditorOption[] = [{ value: 'auto', label: LABEL.auto }];
  for (const e of ['photoshop', 'gimp', 'photocraft'] as const) {
    if (present[e]) out.push({ value: e, label: LABEL[e] });
    else if (i.saved === e) out.push({ value: e, label: `${LABEL[e]} (not found)` });
  }
  return out;
}

/** What to say when the `editor` setting leaves the saved default editor out; empty when it does not. */
export function leftOutNote(saved: DefaultEditorSetting, pinned: DefaultEditorSetting): string {
  if (saved === 'auto' || pinned === 'auto' || saved === pinned) return '';
  return `Editors to use leaves it out, so photos open in ${LABEL[pinned]}.`;
}

/** Whether the saved editor is not on this computer now. */
export const isMissing = (options: readonly EditorOption[], saved: DefaultEditorSetting): boolean =>
  options.some((o) => o.value === saved && o.label.endsWith('(not found)'));
