<script lang="ts">
  // The setup steps, each with its state and the button that takes care of it: on Home until this install is set up, and
  // in Settings, "Setup and repair".
  import type { StepState } from './guidance';
  import { setup } from './setup.svelte';

  const dot = (s: StepState) =>
    s === 'done' ? 'bg-celadon' : s === 'problem' ? 'bg-terracotta' : s === 'checking' ? 'animate-pulse bg-ochre' : 'bg-prompt-border';
  const stateWord = (s: StepState) => (s === 'done' ? 'Done' : s === 'problem' ? 'Needs attention' : s === 'checking' ? 'Checking' : 'Not yet');
</script>

<ol class="mt-6 space-y-3" data-testid="getting-started">
  {#each setup.steps as s (s.id)}
    <li
      data-testid="step-{s.id}"
      data-state={s.state}
      class="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border border-prompt-border bg-prompt p-4"
    >
      <div class="flex min-w-60 flex-1 items-start gap-3">
        <span class="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full {dot(s.state)}" aria-hidden="true"></span>
        <div class="min-w-0">
          <div class="text-sm font-semibold">
            {s.title}
            <span class="ml-1 text-xs font-medium {s.state === 'problem' ? 'text-terracotta-ink' : 'text-brand-light'}">{stateWord(s.state)}</span>
          </div>
          <p class="mt-0.5 text-sm {s.state === 'problem' ? 'text-terracotta-ink' : 'text-brand-light'}" data-testid="step-{s.id}-detail">{s.detail}</p>
          {#if s.secondary?.id === 'gimp' && setup.gimpError}
            <p class="mt-1 text-xs text-terracotta-ink" data-testid="gimp-link-error">{setup.gimpError}</p>
          {/if}
        </div>
      </div>
      {#if s.secondary}
        {@const extra = s.secondary}
        <button
          type="button"
          data-testid="step-{s.id}-secondary"
          onclick={() => setup.act(extra.id)}
          class="ml-auto shrink-0 rounded-lg border px-4 py-2 text-sm font-semibold transition-colors {extra.id === 'models' ||
          (s.id === 'ai' && s.state !== 'todo')
            ? 'border-prompt-border bg-cream hover:bg-sage'
            : 'border-brand bg-brand text-accent hover:bg-brand-light'}"
        >
          {extra.label}
        </button>
      {/if}
      <button
        type="button"
        data-testid="step-{s.id}-action"
        disabled={setup.busy(s.action.id)}
        onclick={() => setup.act(s.action.id)}
        class="shrink-0 rounded-lg border px-4 py-2 text-sm font-semibold transition-colors disabled:cursor-default disabled:border-prompt-border disabled:bg-cream disabled:text-brand/45 {s.state === 'todo' ||
        s.state === 'problem'
          ? 'border-brand bg-brand text-accent hover:bg-brand-light'
          : 'border-prompt-border bg-cream hover:bg-sage'}"
      >
        {s.action.id === 'recheck' && setup.rechecking ? 'Looking...' : s.action.label}
      </button>
    </li>
  {/each}
</ol>
