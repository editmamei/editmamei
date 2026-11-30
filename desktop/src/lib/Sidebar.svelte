<script lang="ts">
  import { onMount } from 'svelte';
  import { getVersion } from '@tauri-apps/api/app';
  import { screens, type ScreenId } from './nav';

  let version = $state('');
  onMount(() => void getVersion().then((v) => (version = v)));

  let { current, onselect }: { current: ScreenId; onselect: (id: ScreenId) => void } = $props();
</script>

<nav class="flex w-56 shrink-0 flex-col bg-brand px-3 py-5 text-paper">
  <div class="mb-6 px-3">
    <div class="text-lg font-bold tracking-tight text-accent">Editmamei</div>
    <div class="text-xs text-paper/60">Desktop</div>
  </div>
  <ul class="flex flex-col gap-1">
    {#each screens as s (s.id)}
      <li>
        <button
          type="button"
          onclick={() => onselect(s.id)}
          class="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm font-medium transition-colors hover:bg-brand-light {current ===
          s.id
            ? 'bg-brand-deep text-accent'
            : 'text-paper/85'}"
        >
          <span>{s.label}</span>
          {#if s.placeholder}
            <span class="text-[10px] tracking-wide text-paper/40 uppercase">soon</span>
          {/if}
        </button>
      </li>
    {/each}
  </ul>
  <div class="mt-auto px-3 text-xs text-paper/40">v{version} prototype</div>
</nav>
