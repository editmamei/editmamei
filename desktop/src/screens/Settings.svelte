<script lang="ts">
  import Setup from './Setup.svelte';
  import License from './License.svelte';
  import Health from './Health.svelte';
  import General from '../lib/settings/General.svelte';
  import About from '../lib/settings/About.svelte';
  import AiModelsSettings from '../lib/chat/AiModelsSettings.svelte';
  import { nav } from '../lib/nav.svelte';
  import { settingsSections } from '../lib/nav';
</script>

<h1 class="text-3xl font-bold tracking-tight">Settings</h1>

<div class="mt-5 grid gap-6 lg:grid-cols-[13rem_1fr]">
  <nav aria-label="Settings sections" class="flex flex-row flex-wrap gap-1 lg:flex-col" data-testid="settings-nav">
    {#each settingsSections as s (s.id)}
      <button
        type="button"
        data-testid="settings-nav-{s.id}"
        aria-current={nav.section === s.id ? 'page' : undefined}
        onclick={() => (nav.section = s.id)}
        class="rounded-lg px-3 py-2 text-left text-sm font-medium transition-colors {nav.section === s.id
          ? 'bg-brand text-accent'
          : 'text-brand hover:bg-cream'}"
      >
        {s.label}
      </button>
    {/each}
  </nav>

  <div class="min-w-0 max-w-3xl" data-testid="settings-section" data-section={nav.section}>
    {#if nav.section === 'apps'}
      <Setup />
    {:else if nav.section === 'plan'}
      <License />
    {:else if nav.section === 'models'}
      <AiModelsSettings />
    {:else if nav.section === 'general'}
      <General />
    {:else if nav.section === 'setup'}
      <Health />
    {:else}
      <About />
    {/if}
  </div>
</div>
