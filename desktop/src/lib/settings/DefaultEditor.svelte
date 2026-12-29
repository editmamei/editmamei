<script lang="ts">
  // The editor photos open in: one choice, in Settings and on the pages of the experts that work in it.
  import { engine } from '../engine.svelte';
  import { editorChoices } from '../editor-choices.svelte';
  import type { DefaultEditorSetting } from '../cli';
  import { isMissing } from '../default-editor';
  import EditorRow from './EditorRow.svelte';

  let { label, help }: { label: string; help: string } = $props();

  const options = $derived(editorChoices(engine.defaultEditor));
</script>

<EditorRow
  {label}
  {help}
  {options}
  value={engine.defaultEditor}
  testid="default-editor"
  missing={isMissing(options, engine.defaultEditor) ? 'It is not on this computer now, so photos open in another editor.' : ''}
  save={(v) => engine.setDefaultEditor(v as DefaultEditorSetting)}
/>
