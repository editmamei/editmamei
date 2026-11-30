<script lang="ts">
  // The Anthropic model: a list of known models, with "Other..." for any other model id.
  import { ANTHROPIC_MODEL_SUGGESTIONS } from './anthropic';
  import { aiSettings, saveAiSettings } from './settings.svelte';

  let {
    testid,
    label = 'Model',
    disabled = false,
    selectClass = ''
  }: { testid: string; label?: string; disabled?: boolean; selectClass?: string } = $props();

  const OTHER = '__other__';
  let other = $state(false);
  let draft = $state('');

  const known = $derived(ANTHROPIC_MODEL_SUGGESTIONS.includes(aiSettings.anthropicModel));

  function pick(value: string) {
    if (value === OTHER) {
      other = true;
      draft = known ? '' : aiSettings.anthropicModel;
      return;
    }
    other = false;
    aiSettings.anthropicModel = value;
    saveAiSettings();
  }

  function useDraft() {
    const v = draft.trim();
    if (!v || v.length >= 200) return;
    aiSettings.anthropicModel = v;
    saveAiSettings();
    other = false;
  }
</script>

<select
  aria-label={label}
  data-testid={testid}
  value={other ? OTHER : aiSettings.anthropicModel}
  {disabled}
  onchange={(e) => pick(e.currentTarget.value)}
  class={selectClass}
>
  {#each ANTHROPIC_MODEL_SUGGESTIONS as m (m)}<option value={m}>{m}</option>{/each}
  {#if !known}<option value={aiSettings.anthropicModel}>{aiSettings.anthropicModel}</option>{/if}
  <option value={OTHER}>Other...</option>
</select>
{#if other}
  <span class="inline-flex items-center gap-1">
    <input
      type="text"
      aria-label="Model name"
      data-testid="{testid}-other"
      placeholder="Model name"
      spellcheck="false"
      bind:value={draft}
      onkeydown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          useDraft();
        }
      }}
      class="w-44 rounded-lg border border-prompt-border bg-white px-2 py-1.5 text-sm font-normal"
    />
    <button
      type="button"
      data-testid="{testid}-other-use"
      disabled={!draft.trim()}
      onclick={useDraft}
      class="rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-accent hover:bg-brand-light disabled:opacity-40">Use</button
    >
  </span>
{/if}
