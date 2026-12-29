import type { DefaultEditorSetting } from './cli';
import { defaultEditorOptions, type EditorOption } from './default-editor';
import { engine } from './engine.svelte';

/** Automatic and the editors on this computer, with `saved` kept in the list while it is missing. */
export const editorChoices = (saved: DefaultEditorSetting): EditorOption[] =>
  defaultEditorOptions({
    photoshopFound: engine.photoshopFound,
    gimpFound: engine.gimpFound,
    photocraftFound: engine.photocraftFound,
    loadedEditors: engine.loadedEditors,
    hasPhotocraftTool: engine.hasTool('pc_ping'),
    saved
  });
