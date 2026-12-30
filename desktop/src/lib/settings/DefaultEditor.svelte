<script lang="ts">
  // The editor photos open in: one choice, in Settings and on the pages of the experts that work in it.
  import { engine } from '../engine.svelte';
  import { editorChoices } from '../editor-choices.svelte';
  import type { DefaultEditorSetting } from '../cli';
  import { isMissing, leftOutNote } from '../default-editor';
  import EditorRow from './EditorRow.svelte';

  let { label, help }: { label: string; help: string } = $props();

  const options = $derived(editorChoices(engine.defaultEditor));
  const missing = $derived(
    leftOutNote(engine.defaultEditor, engine.pinnedEditor) ||
      (isMissing(options, engine.defaultEditor) ? 'It is not on this computer now, so photos open in another editor.' : '')
  );
</script>

<EditorRow
  {label}
  {help}
  {options}
  value={engine.defaultEditor}
  testid="default-editor"
  {missing}
  save={(v) => engine.setDefaultEditor(v as DefaultEditorSetting)}
/>
