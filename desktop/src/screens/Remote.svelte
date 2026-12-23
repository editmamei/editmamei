<script lang="ts">
  import { tick } from 'svelte';
  import { remote } from '../lib/remote-state.svelte';
  import { entryText, missing, OUTCOMES, phaseText, SWITCHES, when } from '../lib/remote';

  const s = $derived(remote.status);
  const off = $derived(s?.phase === 'off');
  const need = $derived(s ? missing(s) : '');

  let forgetting = $state(false);
  let keepButton = $state<HTMLButtonElement>();
  async function askForget() {
    forgetting = true;
    await tick();
    keepButton?.focus();
  }

  const quiet = 'rounded-lg border border-prompt-border bg-cream px-3 py-1.5 text-xs font-semibold hover:bg-sage disabled:opacity-50';
  const card = 'mt-6 max-w-2xl rounded-xl border border-prompt-border bg-prompt p-5';
  const head = 'text-xs font-semibold tracking-wide text-brand/70 uppercase';
</script>

<h1 class="text-2xl font-bold tracking-tight">Remote control</h1>
<p class="mt-2 max-w-2xl text-sm text-brand-light">
  Edit the photos on this computer from Editmamei Chat, or another AI app on any device. PhotoCraft does the work here. The AI
  app sees the names of the files in the folders you share, and previews of the photos it opens unless you switch that off. The
  photo files stay on this computer.
</p>

{#if s}
  <section class={card} data-testid="remote-switch" data-phase={s.phase}>
    <div class="flex items-center justify-between gap-4">
      <div>
        <div class={head}>{s.computer}</div>
        <p class="mt-1 text-lg font-semibold" role="status" data-testid="remote-phase">{phaseText(s.phase)}</p>
      </div>
      {#if off}
        <button
          type="button"
          data-testid="remote-on"
          disabled={!!need || !!remote.busy}
          onclick={() => void remote.call('remote_turn_on')}
          class="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light disabled:opacity-50"
        >
          Turn on
        </button>
      {:else}
        <button
          type="button"
          data-testid="remote-off"
          onclick={() => void remote.call('remote_turn_off')}
          class="rounded-lg bg-terracotta-ink px-4 py-2 text-sm font-semibold text-white"
        >
          Turn off
        </button>
      {/if}
    </div>
    <p class="mt-2 text-sm text-brand-light">
      {#if s.phase === 'sign_in'}
        Finish signing in in your browser. This waits up to 5 minutes.
      {:else if off && need}
        {need}
      {:else if off}
        {s.linked ? '' : 'The first time, your browser opens so you can sign in to Editmamei Connect. '}It stays on until you turn it
        off or close this app, and it is off each time the app opens.
      {:else if s.phase === 'on'}
        Your AI apps can edit photos here now. Keep this app open and the computer awake.
      {/if}
    </p>
    {#if s.message}<p class="mt-2 text-sm text-terracotta-ink" data-testid="remote-message">{s.message}</p>{/if}
    {#if remote.error}<p class="mt-2 text-sm text-terracotta-ink" role="alert" data-testid="remote-error">{remote.error}</p>{/if}
    {#if s.current}
      <div class="mt-4 flex items-center justify-between gap-4 rounded-lg border border-ochre bg-cream p-3 text-sm" data-testid="remote-current">
        <span><strong>{s.current.app}</strong> is working. {entryText(s.current)}</span>
        <button type="button" data-testid="remote-cancel" onclick={() => void remote.call('remote_cancel')} class={quiet}>Stop this edit</button>
      </div>
    {/if}
  </section>

  <section class={card} data-testid="remote-allow">
    <div class={head}>What AI apps may do here</div>
    <div class="mt-3 space-y-3">
      {#each SWITCHES as w (w.key)}
        <label class="flex items-start gap-3 text-sm">
          <input
            type="checkbox"
            class="mt-1"
            data-testid="remote-allow-{w.key}"
            checked={s.allow[w.key]}
            disabled={!off || !!remote.busy}
            onchange={(e) => void remote.setAllow({ ...s.allow, [w.key]: e.currentTarget.checked })}
          />
          <span>{w.label}<span class="block text-xs text-brand-light">{w.hint}</span></span>
        </label>
      {/each}
    </div>
    {#if !off}<p class="mt-3 text-xs text-brand-light">Turn off Remote control to change these.</p>{/if}
  </section>

  <section class={card} data-testid="remote-folders">
    <div class={head}>Folders AI apps can open</div>
    {#if s.folders.length}
      <ul class="mt-3 space-y-2 text-sm">
        {#each s.folders as f (f)}
          <li class="flex items-center justify-between gap-4">
            <span class="min-w-0 truncate" title={f}>{f}</span>
            <button type="button" disabled={!off || !!remote.busy} aria-label="Stop sharing {f}" onclick={() => void remote.removeFolder(f)} class={quiet}>Remove</button>
          </li>
        {/each}
      </ul>
    {:else}
      <p class="mt-2 text-sm text-brand-light">None yet. Nothing outside the folders you add here can be opened.</p>
    {/if}
    <button type="button" data-testid="remote-add" disabled={!off || !!remote.busy} onclick={() => void remote.call('remote_add_folder')} class="{quiet} mt-3">
      Add a folder
    </button>

    <div class="{head} mt-6">Where finished photos are saved</div>
    <p class="mt-2 truncate text-sm" title={s.output ?? ''} data-testid="remote-output">{s.output ?? 'Not chosen yet.'}</p>
    <p class="mt-1 text-xs text-brand-light">Always as new files. Your originals are never replaced.</p>
    <button type="button" data-testid="remote-choose" disabled={!off || !!remote.busy} onclick={() => void remote.call('remote_choose_output')} class="{quiet} mt-3">
      {s.output ? 'Change' : 'Choose a folder'}
    </button>

    <label class="mt-6 flex items-start gap-3 text-sm">
      <input
        type="checkbox"
        class="mt-1"
        data-testid="remote-window"
        checked={s.in_window}
        disabled={!off || !!remote.busy}
        onchange={(e) => void remote.setWindow(e.currentTarget.checked)}
      />
      <span>
        Show the edits in PhotoCraft's window
        <span class="block text-xs text-brand-light">
          Watch each edit happen. An AI app can then also see and edit anything else you have open in PhotoCraft.
        </span>
      </span>
    </label>
    {#if !off}<p class="mt-3 text-xs text-brand-light">Turn off Remote control to change these.</p>{/if}
  </section>

  <section class={card} data-testid="remote-activity">
    <div class={head}>What AI apps did here</div>
    {#if s.activity.length}
      <ul class="mt-3 max-h-96 space-y-1.5 overflow-y-auto text-sm">
        {#each s.activity as a, i (`${a.at}-${s.activity.length - i}`)}
          <li class="flex items-baseline gap-3">
            <span class="w-28 shrink-0 text-xs text-brand-light">{when(a.at)}</span>
            <span class="min-w-0 flex-1 truncate" title="{a.app}: {entryText(a)}">{entryText(a)}</span>
            <span class="shrink-0 text-xs {a.outcome === 'done' ? 'text-brand-light' : 'text-terracotta-ink'}">{OUTCOMES[a.outcome]}</span>
          </li>
        {/each}
      </ul>
      <div class="mt-3 flex items-center justify-between gap-4">
        <p class="text-xs text-brand-light">This list stays on this computer. The editing engine also keeps its usual log here.</p>
        <button type="button" data-testid="remote-clear" disabled={!!remote.busy} onclick={() => void remote.call('remote_clear_activity')} class="{quiet} shrink-0">
          Clear the list
        </button>
      </div>
    {:else}
      <p class="mt-2 text-sm text-brand-light">Nothing yet.</p>
    {/if}
  </section>

  {#if s.linked}
    <section class={card} data-testid="remote-forget-card">
      <div class={head}>Your account</div>
      {#if forgetting}
        <p class="mt-2 text-sm">Forget this computer? You sign in again the next time you turn on Remote control.</p>
        <div class="mt-3 flex gap-2">
          <button
            type="button"
            data-testid="remote-forget-yes"
            disabled={!!remote.busy}
            onclick={async () => {
              await remote.call('remote_forget');
              forgetting = false;
            }}
            class="rounded-lg bg-terracotta-ink px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">Forget it</button
          >
          <button type="button" bind:this={keepButton} onclick={() => (forgetting = false)} class={quiet}>Keep it</button>
        </div>
      {:else}
        <p class="mt-2 text-sm text-brand-light">This computer is in your Editmamei Connect account.</p>
        <button type="button" data-testid="remote-forget" onclick={() => void askForget()} class="{quiet} mt-3">Forget this computer</button>
      {/if}
    </section>
  {/if}
{:else}
  <p class="mt-6 text-sm text-brand-light">Checking...</p>
{/if}
