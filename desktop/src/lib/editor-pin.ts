// The "Editors to use" choice in Settings: which editors the engine may load (its `editor` setting). Pure, so it is unit tested.
import type { SettingsFile } from './cli';

export interface EditorPinOption {
  value: SettingsFile['editor'];
  label: string;
}

const LABEL: Record<SettingsFile['editor'], string> = {
  auto: 'All I have',
  photoshop: 'Only Photoshop',
  gimp: 'Only GIMP',
  photocraft: 'Only PhotoCraft'
};

/**
 * All, then each editor alone that is on this computer or not known to be missing; Photoshop has no Linux build. A saved
 * choice whose editor is missing stays in the list, marked, so the choice never shows blank.
 */
export function editorPinOptions(i: {
  photoshopFound: boolean | null;
  gimpFound: boolean | null;
  photocraftFound: boolean | null;
  linux: boolean;
  saved: SettingsFile['editor'];
}): EditorPinOption[] {
  const missing = {
    photoshop: i.linux || i.photoshopFound === false,
    gimp: i.gimpFound === false,
    photocraft: i.photocraftFound === false
  };
  const out: EditorPinOption[] = [{ value: 'auto', label: LABEL.auto }];
  for (const e of ['photoshop', 'gimp', 'photocraft'] as const) {
    if (!missing[e]) out.push({ value: e, label: LABEL[e] });
    else if (i.saved === e) out.push({ value: e, label: `${LABEL[e]} (not found)` });
  }
  return out;
}
