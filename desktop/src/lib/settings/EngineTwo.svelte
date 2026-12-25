<script lang="ts">
  // Settings for the engine's one verb surface over every editor: which editor a call goes to by default.
  import { engine } from '../engine.svelte';
  import { defaultEditorOptions } from '../default-editor';
  import type { DefaultEditorSetting } from '../cli';
  import { errorText } from '../errors';

  let busy = $state('');
  let error = $state('');

  const options = $derived(
    defaultEditorOptions({
      photoshopFound: engine.photoshopFound,
      gimpFound: engine.gimpFound,
      photocraftFound: engine.photocraftFound,
      loadedEditors: engine.loadedEditors,
      hasPhotocraftTool: engine.hasTool('pc_ping'),
      saved: engine.defaultEditor
    })
  );

  async function pick(value: string) {
    busy = 'editor';
    error = '';
    try {
      await engine.setDefaultEditor(value as DefaultEditorSetting);
    } catch (e) {
      error = errorText(e);
    }
    busy = '';
  }
</script>

<section class="mt-6 rounded-xl border border-prompt-border bg-prompt" data-testid="settings-engine-two">
  <div class="flex items-center justify-between gap-4 px-5 py-4">
    <div>
      <div class="text-sm font-semibold">Default editor</div>
      <div class="text-xs text-brand-light">
        Which editor opens and edits a photo when nothing else says. Automatic uses the best one found.
      </div>
    </div>
    <select
      aria-label="Default editor"
      data-testid="default-editor"
      value={engine.defaultEditor}
      disabled={busy !== ''}
      onchange={(e) => pick(e.currentTarget.value)}
      class="rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-sm"
    >
      {#each options as o (o.value)}
        <option value={o.value}>{o.label}</option>
      {/each}
    </select>
  </div>
  {#if error}
    <p class="px-5 pb-3 text-sm text-terracotta-ink" role="alert">{error}</p>
  {/if}
</section>
