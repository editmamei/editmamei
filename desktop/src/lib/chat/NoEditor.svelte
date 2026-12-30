<script lang="ts">
  // The chat without an editor to work in: what is missing, and the two ways on (an editor here, or the web chat).
  import { openWebChat } from '../cli';
  import { engine } from '../engine.svelte';
  import { errorText } from '../errors';
  import { CHOOSE_EDITORS, GET_GIMP, missingEditorText, WEB_CHAT_LINE, type MissingEditor } from '../guidance';
  import { setup } from '../setup.svelte';

  let { missing }: { missing: MissingEditor } = $props();
  let webError = $state('');

  function openWeb() {
    webError = '';
    openWebChat().catch((e) => (webError = errorText(e)));
  }

  const main = 'rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light disabled:opacity-40';
  const quiet = 'rounded-lg border border-prompt-border bg-cream px-4 py-2 text-sm font-semibold hover:bg-sage disabled:opacity-40';
</script>

<p class="text-sm text-terracotta-ink" role="status" data-testid="no-editor-text">{missingEditorText(missing, engine.awaitingRestart)}</p>
<div class="mt-3 flex flex-wrap gap-2">
  {#if missing === 'restart'}
    <button type="button" data-testid="no-editor-restart" disabled={setup.busy('restart')} onclick={() => setup.act('restart')} class={main}>{setup.busy('restart') ? 'Restarting...' : 'Restart engine'}</button>
  {:else}
    {#if missing === 'left-out'}
      <button type="button" data-testid="no-editor-settings" onclick={() => setup.act('editors')} class={main}>{CHOOSE_EDITORS.label}</button>
    {:else}
      <button type="button" data-testid="no-editor-gimp" onclick={() => setup.act('gimp')} class={main}>{GET_GIMP.label}</button>
    {/if}
    <button type="button" data-testid="no-editor-recheck" disabled={setup.busy('recheck')} onclick={() => setup.act('recheck')} class={quiet}>{setup.busy('recheck') ? 'Looking...' : 'Check again'}</button>
  {/if}
</div>
{#if setup.gimpError}<p class="mt-1 text-xs text-terracotta-ink">{setup.gimpError}</p>{/if}
<p class="mt-4 text-sm text-brand-light">{WEB_CHAT_LINE}</p>
<button type="button" data-testid="no-editor-web" onclick={openWeb} class="mt-2 {quiet}">Open the web chat</button>
{#if webError}<p class="mt-1 text-xs text-terracotta-ink">{webError}</p>{/if}
