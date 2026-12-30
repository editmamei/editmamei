<script lang="ts">
  import { onMount } from 'svelte';
  import AppLocationNote from '../lib/AppLocationNote.svelte';
  import { askInChat } from '../lib/chat/ask';
  import { chat } from '../lib/chat/chat.svelte';
  import SetupSteps from '../lib/SetupSteps.svelte';
  import type { StepActionId } from '../lib/guidance';
  import { openExpert, openScreen, openSettings, takeCameFrom } from '../lib/nav.svelte';
  import { openReport } from '../lib/report/report-ui.svelte';
  import { setup } from '../lib/setup.svelte';
  import { asksFor } from '../lib/team/asks';
  import { teamContext } from '../lib/team/context.svelte';
  import ExpertIcon from '../lib/team/ExpertIcon.svelte';
  import { doesNow, expertOf, TEAM } from '../lib/team/team';

  let team: HTMLElement | undefined = $state();
  let status: HTMLElement | undefined = $state();

  /** The button goes once its work begins, so the keyboard moves to the line that says how it goes. */
  function fix(id: StepActionId) {
    if (id !== 'gimp') status?.focus();
    setup.act(id);
  }

  onMount(() => {
    const from = takeCameFrom();
    // Back from an expert's page: nothing changed, and the keyboard goes on where it was.
    if (from) team?.querySelector<HTMLElement>(`[data-expert="${from}"]`)?.focus();
    // The first time after the app opens, this starts the engine.
    else void setup.start();
  });

  $effect(() => setup.remember());

  const line = $derived(setup.line);
  const context = $derived(teamContext());
  const editor = $derived(context.editor ?? 'your photo editor');
  const asks = $derived(asksFor(context));
  const chatReady = $derived(!chat.blocker || chat.checking);
  const quiet = 'rounded-lg border border-prompt-border bg-cream px-3 py-1.5 text-sm font-semibold hover:bg-sage';
  const dot = $derived(line.state === 'ready' ? 'bg-celadon' : line.state === 'attention' ? 'bg-terracotta' : 'animate-pulse bg-ochre');
</script>

{#snippet how()}
  <ol class="mt-3 grid gap-3 md:grid-cols-3" data-testid="how-to-start">
    {#snippet step(n: number, title: string)}
      <h3 class="flex items-center gap-2 text-sm font-semibold">
        <span class="flex size-6 shrink-0 items-center justify-center rounded-full bg-brand text-xs text-accent" aria-hidden="true">{n}</span>
        {title}
      </h3>
    {/snippet}
    <li class="rounded-xl border border-prompt-border bg-prompt p-4">
      {@render step(1, 'Open a photo')}
      <p class="mt-2 text-sm text-brand-light">Open it in {editor}, or drop it on the chat here.</p>
    </li>
    <li class="rounded-xl border border-prompt-border bg-prompt p-4">
      {@render step(2, 'Say what you want')}
      <p class="mt-2 text-sm text-brand-light">Use the chat here, or an AI app you already have, such as Claude.</p>
      <div class="mt-3 flex flex-wrap gap-2">
        <button type="button" data-testid="start-chat" onclick={() => openScreen('chat')} class={quiet}>Open the chat</button>
        <button type="button" data-testid="start-apps" onclick={() => openSettings('apps')} class={quiet}>Set up an AI app</button>
      </div>
    </li>
    <li class="rounded-xl border border-prompt-border bg-prompt p-4">
      {@render step(3, 'Look, change, save')}
      <p class="mt-2 text-sm text-brand-light">Not quite right? Say what to change. When you like it, ask to save it.</p>
    </li>
  </ol>
{/snippet}

<h1 class="text-3xl font-bold tracking-tight">Say it, and your team edits it</h1>
<p class="mt-1 max-w-3xl text-sm text-brand-light" data-testid="home-intro">
  Ask for a change to a photo in your own words. You don't need to know the tools, or who does what: the experts it needs do the work in {editor}.
</p>
<AppLocationNote />

{#if setup.firstTime}
  <section class="mt-6" aria-labelledby="first-steps" data-testid="first-steps">
    <h2 id="first-steps" class="text-lg font-bold tracking-tight">First, get set up</h2>
    <p class="mt-1 text-sm text-brand-light">Your team needs a photo editor, and an AI to work with: the chat here or an AI app.</p>
    <SetupSteps />
  </section>
  <h2 class="mt-8 text-lg font-bold tracking-tight">Then, this is how it works</h2>
  {@render how()}
{:else}
  <section
    class="mt-6 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border bg-prompt p-4 {line.state === 'attention' ? 'border-terracotta' : 'border-prompt-border'}"
    aria-label="Setup"
    data-testid="ready-line"
    data-state={line.state}
  >
    <div bind:this={status} class="flex min-w-60 flex-1 items-start gap-3 shadow-none outline-none" role="status" tabindex="-1">
      <span class="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full {dot}" aria-hidden="true"></span>
      <p class="min-w-0 text-sm">
        <span class="font-semibold">{line.title}</span>
        <span class={line.state === 'attention' ? 'text-terracotta-ink' : 'text-brand-light'}>{line.detail}</span>
        {#if setup.gimpError}<span class="block text-xs text-terracotta-ink">{setup.gimpError}</span>{/if}
      </p>
    </div>
    {#each line.actions as a (a.id)}
      <button
        type="button"
        data-testid="ready-{a.id}"
        disabled={setup.busy(a.id)}
        onclick={() => fix(a.id)}
        class="shrink-0 rounded-lg border border-prompt-border bg-cream px-4 py-2 text-sm font-semibold hover:bg-sage disabled:cursor-default disabled:text-brand/45"
      >
        {a.id === 'recheck' && setup.rechecking ? 'Looking...' : a.label}
      </button>
    {/each}
  </section>

  <h2 class="mt-8 text-lg font-bold tracking-tight">How to start</h2>
  {@render how()}

  {#if asks.length}
    <h2 class="mt-8 text-lg font-bold tracking-tight">Things to ask for</h2>
    <p class="mt-1 text-sm text-brand-light">
      {chatReady ? 'Click one to put it in the chat. Nothing is sent until you press Send.' : 'Say one of these in your AI app, or in the chat once it is ready.'}
    </p>
    <ul class="mt-3 grid gap-2 sm:grid-cols-2" data-testid="asks">
      {#each asks as a (a.text)}
        {#snippet words()}
          <span class="block text-sm font-medium">&ldquo;{a.text}&rdquo;</span>
          <span class="block text-xs text-brand-light">{a.who.map((id) => expertOf(id).name).join(', ')}</span>
        {/snippet}
        <li>
          {#if chatReady}
            <button
              type="button"
              data-testid="ask"
              onclick={() => askInChat(a.text)}
              class="h-full w-full rounded-lg border border-prompt-border bg-cream px-4 py-2.5 text-left hover:bg-sage"
            >
              {@render words()}
            </button>
          {:else}
            <div class="h-full rounded-lg border border-dashed border-prompt-border px-4 py-2.5">{@render words()}</div>
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
{/if}

<h2 class="mt-8 text-lg font-bold tracking-tight">Your team</h2>
<p class="mt-1 text-sm text-brand-light">Click one to see what it does for you, and to set how it works.</p>
<ul class="mt-3 grid gap-3 sm:grid-cols-2" aria-label="Your team" data-testid="team" bind:this={team}>
  {#each TEAM as e (e.id)}
    <li>
      <button
        type="button"
        data-testid="expert-{e.id}"
        data-expert={e.id}
        onclick={() => openExpert(e.id)}
        class="flex h-full w-full items-center gap-4 rounded-xl border border-prompt-border bg-prompt p-4 text-left transition-colors hover:bg-sage"
      >
        <ExpertIcon expert={e.id} />
        <span class="min-w-0">
          <span class="block font-headline text-lg font-bold">{e.name}</span>
          <span class="block text-sm">{e.job}</span>
          <span class="mt-1 block text-xs text-brand-light" data-testid="expert-{e.id}-now">{doesNow(e.id, context).line}</span>
        </span>
      </button>
    </li>
  {/each}
</ul>

<p class="mt-6 text-sm text-brand-light">
  Something not working?
  <button type="button" data-testid="home-setup" onclick={() => openSettings('setup')} class="font-semibold text-brand underline">Setup and repair</button>
  or
  <button type="button" data-testid="home-report-open" onclick={openReport} class="font-semibold text-brand underline">Report a problem</button>
</p>
