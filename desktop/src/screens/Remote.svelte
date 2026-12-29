<script lang="ts">
  import { tick } from 'svelte';
  import { remote, settle, settleOne } from '../lib/remote-state.svelte';
  import PlanLink from '../lib/PlanLink.svelte';
  import Preview from '../lib/Preview.svelte';
  import SignIn from '../lib/SignIn.svelte';
  import { EDITORS, entryText, homeText, KEY_LEFT, missing, OPEN_TOO, OUTCOMES, phaseText, placeNames, sleepText, staysText, SWITCHES, takeOverText, when, type RemoteStatus } from '../lib/remote';

  const s = $derived(remote.status);
  const off = $derived(s?.phase === 'off');
  const need = $derived(s ? missing(s) : '');
  const here = placeNames();

  let forgetting = $state(false);
  let keepButton = $state<HTMLButtonElement>();
  async function askForget() {
    forgetting = true;
    await tick();
    keepButton?.focus();
  }

  let leaveButton = $state<HTMLButtonElement>();
  $effect(() => {
    if (remote.takesOver) leaveButton?.focus();
  });

  const quiet = 'rounded-lg border border-prompt-border bg-cream px-3 py-1.5 text-xs font-semibold hover:bg-sage disabled:opacity-50';
  const card = 'mt-6 max-w-2xl rounded-xl border border-prompt-border bg-prompt p-5';
  const head = 'text-xs font-semibold tracking-wide text-brand/70 uppercase';
</script>

{#snippet forget(s: RemoteStatus)}
  {#if s.has_key}
    <section class={card} data-testid="remote-forget-card">
      <div class={head}>Your account</div>
      {#if forgetting}
        <p class="mt-2 text-sm">Forget this computer? {s.linked ? 'You sign in again the next time you turn on Remote control.' : 'Its key is deleted.'}{s.photo_folder && s.photo_folder.stage !== 'off' ? ' Your photo folder turns off too.' : ''}</p>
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
        <p class="mt-2 text-sm text-brand-light" data-testid="remote-forget-about">
          {s.linked ? `This computer is in your Editmamei Connect account${s.remote ? '' : ' for your photos, without Remote control'}.` : KEY_LEFT}
        </p>
        <button type="button" data-testid="remote-forget" onclick={() => void askForget()} class="{quiet} mt-3">Forget this computer</button>
      {/if}
    </section>
  {/if}
{/snippet}

<svelte:window onfocus={() => void remote.refresh()} />

<h1 class="text-2xl font-bold tracking-tight">Remote control</h1>
<p class="mt-2 max-w-2xl text-sm text-brand-light">
  Edit the photos on this computer from Editmamei Chat, or another AI app on any device. {s?.editor === 'photoshop' ? 'Photoshop' : 'PhotoCraft'} does the work here. The AI
  app sees the names of the files in the folders you share, with details such as the size, date, camera and keywords of a photo.
  It also sees previews of those photos unless you switch that off. The photo files stay on this computer unless you switch on
  sending them.
</p>

{#if s && (remote.preview || remote.notInPlan)}
  {#if s.message}<p class="mt-4 max-w-2xl text-sm text-terracotta-ink" role="status" data-testid="remote-message">{s.message}</p>{/if}
  {#if s.kept}<p class="mt-2 max-w-2xl text-sm" role="status" data-testid="remote-kept">{s.kept}</p>{/if}
  {#if s.added}<p class="mt-2 max-w-2xl text-sm" role="status" data-testid="remote-added">{s.added}</p>{/if}
  {#if remote.error}<p class="mt-2 max-w-2xl text-sm text-terracotta-ink" role="alert" data-testid="remote-error">{remote.error}</p>{/if}
{/if}
{#if remote.preview}
  <Preview kind="remote">
    {#if remote.preview === 'sign_in'}
      <p class="mb-4 text-sm">Sign in to your Editmamei account to use Remote control. Your plan has to include it.</p>
      <SignIn />
    {:else}
      <PlanLink text="Your plan does not include Remote control." />
    {/if}
  </Preview>
  {#if s}{@render forget(s)}{/if}
{:else if remote.notInPlan}
  <p class="mt-6 text-sm" data-testid="remote-not-in-plan">Your plan does not include Remote control.</p>
  {#if s}{@render forget(s)}{/if}
{:else if s}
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
          disabled={!!need || !!remote.busy || !!remote.takesOver}
          onclick={() => void remote.turnOn()}
          class="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light disabled:opacity-50"
        >
          Turn on
        </button>
      {:else}
        <button
          type="button"
          data-testid="remote-off"
          disabled={s.phase === 'stopping'}
          onclick={() => void remote.call('remote_turn_off')}
          class="rounded-lg bg-terracotta-ink px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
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
        {remote.elsewhere ? `"${remote.elsewhere}" has Remote control now. ` : ''}{s.remote ? '' : 'Your browser may open so you can sign in to Editmamei Connect. '}{remote.mayTakeOver
          ? 'One computer at a time has Remote control: if it is on another of yours, it ends there. '
          : ''}{staysText(s.at_login)}
      {:else if s.phase === 'on'}
        Your AI apps can edit photos here now, also while this window is closed. {sleepText()}
      {:else if s.phase === 'stopping'}
        Nothing more can come in. {s.editor === 'photoshop' ? 'Your photos stay open in Photoshop.' : 'Photos that are still open are being kept with their layers.'}
      {/if}
    </p>
    {#if s.message}<p class="mt-2 text-sm text-terracotta-ink" data-testid="remote-message">{s.message}</p>{/if}
    {#if off && remote.takesOver}
      <div class="mt-4 rounded-lg border border-ochre bg-cream p-3 text-sm" role="alert" data-testid="remote-take-over">
        <p>{takeOverText(remote.takesOver.from, s.computer)}</p>
        <div class="mt-3 flex flex-wrap gap-2">
          <button type="button" data-testid="remote-take-over-yes" disabled={!!remote.busy} onclick={() => void remote.takeOver(true)} class={quiet}>Use this computer</button>
          <button type="button" data-testid="remote-take-over-no" bind:this={leaveButton} onclick={() => void remote.takeOver(false)} class={quiet}>Leave it there</button>
        </div>
      </div>
    {/if}
    {#if s.trying}
      <p class="mt-2 flex items-center gap-3 text-sm" data-testid="remote-trying">
        It tries again in a moment.
        <button type="button" data-testid="remote-leave-off" onclick={() => void remote.call('remote_turn_off')} class={quiet}>Leave it off</button>
      </p>
    {/if}
    {#if s.kept}<p class="mt-2 text-sm" data-testid="remote-kept">{s.kept}</p>{/if}
    {#if s.added}<p class="mt-2 text-sm" role="status" data-testid="remote-added">{s.added}</p>{/if}
    {#if remote.error}<p class="mt-2 text-sm text-terracotta-ink" role="alert" data-testid="remote-error">{remote.error}</p>{/if}
    {#if s.current}
      <div class="mt-4 flex items-center justify-between gap-4 rounded-lg border border-ochre bg-cream p-3 text-sm" data-testid="remote-current">
        <span><strong>{s.current.app}</strong> is working. {entryText(s.current)}</span>
        <button type="button" data-testid="remote-cancel" onclick={() => void remote.call('remote_cancel')} class={quiet}>Stop this edit</button>
      </div>
    {/if}
  </section>

  {#if s.has_photoshop}
    <section class={card} data-testid="remote-editor">
      <div class={head}>What does the edits</div>
      <div class="mt-3 space-y-3" role="radiogroup" aria-label="What does the edits">
        {#each EDITORS as e (e.key)}
          <label class="flex items-start gap-3 text-sm">
            <input
              type="radio"
              name="remote-editor"
              class="mt-1"
              data-testid="remote-editor-{e.key}"
              value={e.key}
              checked={s.editor === e.key}
              disabled={!off || !!remote.busy}
              onchange={(c) =>
                void settleOne(
                  document.querySelectorAll<HTMLInputElement>(`input[name="${c.currentTarget.name}"]`),
                  remote.setEditor(e.key, s.open_too),
                  () => remote.status?.editor
                )}
            />
            <span>{e.label}<span class="block text-xs text-brand-light">{e.hint}</span></span>
          </label>
        {/each}
      </div>
      {#if s.editor === 'photoshop'}
        <label class="mt-4 flex items-start gap-3 border-t border-prompt-border pt-4 text-sm">
          <input
            type="checkbox"
            class="mt-1"
            data-testid="remote-open-too"
            checked={s.open_too}
            disabled={!off || !!remote.busy}
            onchange={(e) => void settle(e.currentTarget, remote.setEditor(s.editor, e.currentTarget.checked), () => remote.status?.open_too)}
          />
          <span>{OPEN_TOO.label}<span class="block text-xs text-brand-light">{OPEN_TOO.hint}</span></span>
        </label>
      {/if}
      {#if !off}<p class="mt-3 text-xs text-brand-light">Turn off Remote control to change these.</p>{/if}
    </section>
  {/if}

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
            onchange={(e) =>
              void settle(e.currentTarget, remote.setAllow({ ...s.allow, [w.key]: e.currentTarget.checked }), () => remote.status?.allow[w.key])}
          />
          <span>{w.label}<span class="block text-xs text-brand-light">{w.hint}</span></span>
        </label>
      {/each}
    </div>
    {#if !off}<p class="mt-3 text-xs text-brand-light">Turn off Remote control to change these.</p>{/if}
  </section>

  {#if s.at_login !== null}
    <section class={card} data-testid="remote-at-login-card">
      <div class={head}>When you sign in to {here.system}</div>
      <label class="mt-3 flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          class="mt-1"
          data-testid="remote-at-login"
          checked={s.at_login}
          disabled={(!s.remote && !s.at_login) || !!remote.busy}
          onchange={(e) => void settle(e.currentTarget, remote.setAtLogin(e.currentTarget.checked), () => remote.status?.at_login)}
        />
        <span
          >Start Editmamei Desktop with Remote control on<span class="block text-xs text-brand-light"
            >No window opens. An icon {here.icon} shows that it is on, and turns it off.{s.remote ? '' : ' Turn on Remote control once first, so you can sign in.'}</span
          ></span
        >
      </label>
    </section>
  {/if}

  <section class={card} data-testid="remote-folders">
    <div class={head}>Folders AI apps can open</div>
    {#if s.folders.length}
      <ul class="mt-3 space-y-2 text-sm">
        {#each s.folders as path (path)}
          <li class="flex items-center justify-between gap-4">
            <span class="min-w-0 truncate" title={path}>{path}</span>
            <button type="button" disabled={!off || !!remote.busy} aria-label="Stop sharing {path}" onclick={() => void remote.removeFolder(path)} class={quiet}>Remove</button>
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
    {#if s.whole_home}<p class="mt-3 text-sm text-terracotta-ink" role="status" data-testid="remote-whole-home">{homeText(s.whole_home)}</p>{/if}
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

  {@render forget(s)}
{:else}
  <p class="mt-6 text-sm text-brand-light">Checking...</p>
{/if}
