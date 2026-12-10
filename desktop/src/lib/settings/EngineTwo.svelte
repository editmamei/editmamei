<script lang="ts">
  // Settings for the engine's one verb surface over every editor (Engine 2): which editor a call goes to by default, and
  // a preview switch that starts this app's own engine on the verb surface.
  import { engine } from '../engine.svelte';
  import { enginePreview } from '../engine-preview.svelte';
  import { defaultEditorOptions } from '../default-editor';
  import type { DefaultEditorSetting } from '../cli';
  import { errorText } from '../errors';

  let busy = $state('');
  let error = $state('');

  const options = $derived(
    defaultEditorOptions({
      photoshopFound: engine.photoshopFound,
      gimpFound: engine.gimpFound,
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

  async function preview(on: boolean) {
    busy = 'preview';
    error = '';
    enginePreview.set(on);
    try {
      await engine.restart();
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
        Which editor opens and edits a photo when nothing else says. Automatic uses the best one found. It matters once the
        engine runs the new tool surface.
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
  {#if engine.devEdition}
    <div class="flex items-center justify-between gap-4 border-t border-prompt-border px-5 py-4" data-testid="engine-preview-row">
      <div>
        <div class="text-sm font-semibold">Engine 2 preview</div>
        <div class="text-xs text-brand-light">
          Starts this app's own editing engine on the new tool surface, one set of tools for every editor, and restarts it.
          Only this app's engine: your AI apps and your saved settings are untouched. Off by default.
        </div>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={enginePreview.on}
        aria-label="Engine 2 preview"
        data-testid="engine-preview"
        disabled={busy !== ''}
        onclick={() => preview(!enginePreview.on)}
        class="relative h-6 w-11 shrink-0 rounded-full transition-colors {enginePreview.on ? 'bg-brand' : 'bg-prompt-border'}"
      >
        <span
          class="absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white transition-transform {enginePreview.on ? 'translate-x-5' : ''}"
        ></span>
      </button>
    </div>
    <p class="px-5 pb-3 text-xs text-brand-light" data-testid="engine-surface">
      Engine tools now: {engine.verbSurface ? 'the new surface (verbs)' : 'the per-editor tools'}.
    </p>
  {/if}
  {#if error}
    <p class="px-5 pb-3 text-sm text-terracotta-ink" role="alert">{error}</p>
  {/if}
</section>
