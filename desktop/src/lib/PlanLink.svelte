<script lang="ts">
  // Leads to the plans for something that the person's plan lacks, and looks again when they come back.
  import { openUpgradePage } from './cli';
  import { errorText } from './errors';
  import { pro } from './pro.svelte';
  import { remote } from './remote-state.svelte';

  let { text }: { text: string } = $props();
  let error = $state('');

  async function open() {
    error = '';
    try {
      await openUpgradePage();
      pro.buying();
    } catch (e) {
      error = errorText(e);
    }
  }
</script>

<svelte:window onfocus={() => void remote.ask()} />

<p class="text-sm">{text}</p>
<button
  type="button"
  data-testid="see-plans"
  onclick={() => void open()}
  class="mt-3 rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light">See plans</button
>
{#if error}<p class="mt-3 text-sm text-terracotta-ink" role="alert">{error}</p>{/if}
