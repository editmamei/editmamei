<script lang="ts">
  import { tick, untrack } from 'svelte';
  import { remote, settle, settleOne } from '../lib/remote-state.svelte';
  import PlanLink from '../lib/PlanLink.svelte';
  import Preview from '../lib/Preview.svelte';
  import SignIn from '../lib/SignIn.svelte';
  import ChatCode from '../lib/ChatCode.svelte';
  import CopyLine from '../lib/chat/CopyLine.svelte';
  import { allowText, APP_ADDRESS, CHAT_ADDRESS, EDITORS, entryText, homeText, inSteps, KEY_LEFT, missing, NEEDS_PRO, OPEN_TOO, OUTCOMES, phaseText, placeNames, sharedText, sleepText, staysText, SWITCHES, takeOverText, when, type RemoteStatus } from '../lib/remote';

  const s = $derived(remote.status);
  const off = $derived(s?.phase === 'off');
  const need = $derived(s ? missing(s) : []);
  /** The same as text, which changes only when something else is missing. The list is a new one at every status. */
  const lacking = $derived(need.map((n) => n.command).join());
  const here = placeNames();
  const editor = $derived(s?.editor === 'photoshop' ? 'Photoshop' : 'PhotoCraft');
  /** Someone who sets it up goes through all the steps. Once this computer has remote control, what they came for is on top. */
  let before = false;
  const settingUp = $derived(s ? (before = inSteps(before, s.phase, s.remote)) : false);
  /** It lost remote control: why, and what became of open photos, comes before the steps to get it again. */
  const lost = $derived(!!s && settingUp && s.has_key && (!!s.message || !!s.kept));

  // Opened for the person where something is missing, and never closed for them. The steps ask for the folders themselves.
  let sharedOpen = $state(untrack(() => !!lacking && !settingUp));
  $effect(() => {
    if (lacking && !settingUp) sharedOpen = true;
  });

  let away = $state<HTMLElement>();
  let wasSettingUp = false;
  // The button that turned it on is gone: the keyboard and a screen reader go on with what comes next, unless they went elsewhere.
  $effect(() => {
    if (wasSettingUp && !settingUp && s?.phase === 'on' && document.activeElement === document.body) away?.focus();
    wasSettingUp = settingUp;
  });

  let onButton = $state<HTMLButtonElement>();
  /** Waits for what a button does, and keeps the keyboard here. */
  async function andStay(done: Promise<void>) {
    await done;
    await tick();
    // The button was disabled meanwhile or is gone, which drops the keyboard focus.
    if (document.activeElement === document.body) (off ? onButton : away)?.focus();
  }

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
  const group = 'mt-3 max-w-2xl rounded-xl border border-prompt-border bg-prompt px-5 py-4';
  const head = 'text-xs font-semibold tracking-wide text-brand/70 uppercase';
</script>

{#snippet opener(title: string, now: string)}
  <summary class="cursor-pointer text-sm font-semibold">{title}{#if now}<span class="ml-2 text-xs font-normal text-brand-light">{now}</span>{/if}</summary>
{/snippet}

{#snippet number(n: number, title: string, done: boolean)}
  <h2 class="flex items-center gap-3 text-lg font-bold tracking-tight">
    <span class="flex size-7 shrink-0 items-center justify-center rounded-full text-sm {done ? 'bg-celadon text-brand' : 'bg-brand text-accent'}" aria-hidden="true">{done ? '✓' : n}</span>
    <span>{title}{#if done}<span class="sr-only"> (done)</span>{/if}</span>
  </h2>
{/snippet}

{#snippet sees()}
  The AI app sees the names of the files in the folders you share, with details such as the size, date, camera and keywords of a photo.
  It also sees previews of those photos unless you switch that off. The photo files stay on this computer unless you switch on
  sending them.
{/snippet}

{#snippet forget(s: RemoteStatus)}
  {#if s.has_key}
    <section class={group} data-testid="remote-forget-card">
      <div class="text-sm font-semibold">Your account</div>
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

{#snippet folders(s: RemoteStatus)}
  <div data-testid="remote-folders">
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
  </div>
{/snippet}

{#snippet fixed()}
  {#if !off}<p class="mt-3 text-sm text-brand-light">Turn off Remote control to change the folders.</p>{/if}
{/snippet}

{#snippet home(s: RemoteStatus)}
  {#if s.whole_home}<p class="mt-3 max-w-2xl text-sm text-terracotta-ink" role="status" data-testid="remote-whole-home">{homeText(s.whole_home)}</p>{/if}
{/snippet}

{#snippet output(s: RemoteStatus)}
  <div>
    <p class="mt-2 truncate text-sm" title={s.output ?? ''} data-testid="remote-output">{s.output ?? 'Not chosen yet.'}</p>
    <p class="mt-1 text-xs text-brand-light">Always as new files. Your originals are never replaced.</p>
    <button type="button" data-testid="remote-choose" disabled={!off || !!remote.busy} onclick={() => void remote.call('remote_choose_output')} class="{quiet} mt-3">
      {s.output ? 'Change' : 'Choose a folder'}
    </button>
  </div>
{/snippet}

{#snippet turning(s: RemoteStatus)}
  <section data-testid="remote-switch" data-phase={s.phase} class={settingUp ? 'mt-4 rounded-lg border border-prompt-border bg-cream p-4' : ''} aria-label="Remote control on this computer">
    <div class="flex items-center justify-between gap-4">
      <div>
        <div class={head}>{s.computer}</div>
        <p class="mt-1 text-lg font-semibold" role="status" data-testid="remote-phase">{phaseText(s.phase)}</p>
      </div>
      {#if off}
        <button
          type="button"
          data-testid="remote-on"
          bind:this={onButton}
          disabled={!!remote.busy || !!remote.takesOver}
          onclick={() => void andStay(remote.chooseAndTurnOn())}
          class="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light disabled:opacity-50"
        >
          {need.length ? `Choose ${need.length > 1 ? 'folders' : 'a folder'} and turn on` : 'Turn on'}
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
      {:else if off}
        {#if need.length}
          <span class="mb-1 block font-semibold text-brand" data-testid="remote-need">Still to choose: {need.map((n) => n.what).join(' and ')}. The button asks you for {need.length > 1 ? 'them' : 'it'}.</span>
        {/if}
        {remote.elsewhere ? `"${remote.elsewhere}" has Remote control now. ` : ''}{s.remote ? '' : 'Your browser may open so you can sign in to Editmamei Connect. '}{remote.mayTakeOver
          ? 'One computer at a time has Remote control: if it is on another of yours, it ends there. '
          : ''}{staysText(s.at_login)}
      {:else if s.phase === 'on'}
        Your AI apps can edit photos here now, also while this window is closed. {sleepText()}
      {:else if s.phase === 'stopping'}
        Nothing more can come in. {s.editor === 'photoshop' ? 'Your photos stay open on this computer.' : 'Photos that are still open are being kept with their layers.'}
      {/if}
    </p>
    {#if s.message && !lost}<p class="mt-2 text-sm text-terracotta-ink" data-testid="remote-message">{s.message}</p>{/if}
    {#if off && remote.takesOver}
      <div class="mt-4 rounded-lg border border-ochre bg-cream p-3 text-sm" role="alert" data-testid="remote-take-over">
        <p>{takeOverText(remote.takesOver.from, s.computer)}</p>
        <div class="mt-3 flex flex-wrap gap-2">
          <button type="button" data-testid="remote-take-over-yes" disabled={!!remote.busy} onclick={() => void andStay(remote.takeOver(true))} class={quiet}>Use this computer</button>
          <button type="button" data-testid="remote-take-over-no" bind:this={leaveButton} onclick={() => void andStay(remote.takeOver(false))} class={quiet}>Leave it there</button>
        </div>
      </div>
    {/if}
    {#if s.trying}
      <p class="mt-2 flex items-center gap-3 text-sm" data-testid="remote-trying">
        It tries again in a moment.
        <button type="button" data-testid="remote-leave-off" onclick={() => void remote.call('remote_turn_off')} class={quiet}>Leave it off</button>
      </p>
    {/if}
    {#if s.kept && !lost}<p class="mt-2 text-sm" data-testid="remote-kept">{s.kept}</p>{/if}
    {#if s.added}<p class="mt-2 text-sm" role="status" data-testid="remote-added">{s.added}</p>{/if}
    {#if remote.error}<p class="mt-2 text-sm text-terracotta-ink" role="alert" data-testid="remote-error">{remote.error}</p>{/if}
    {#if s.current}
      <div class="mt-4 flex items-center justify-between gap-4 rounded-lg border border-ochre bg-cream p-3 text-sm" data-testid="remote-current">
        <span><strong>{s.current.app}</strong> is working. {entryText(s.current)}</span>
        <button type="button" data-testid="remote-cancel" onclick={() => void remote.call('remote_cancel')} class={quiet}>Stop this edit</button>
      </div>
    {/if}
  </section>
{/snippet}

{#snippet fromAway(s: RemoteStatus)}
  <div class="mt-3 flex flex-wrap items-start gap-x-6 gap-y-4" data-testid="remote-from-away">
    <ol class="min-w-64 flex-1 list-decimal space-y-3 pl-5 text-sm">
      <li>
        Open Editmamei Chat there. Scan the code with your phone, or go to:
        <CopyLine text={CHAT_ADDRESS} testid="remote-chat-address" />
      </li>
      <li>Sign in with the same Editmamei account as on this computer.</li>
      <li>
        Start a new chat and choose <strong>My computer</strong>.
        <span class="mt-1.5 flex w-fit rounded-full border border-prompt-border bg-cream p-0.5 text-xs" aria-hidden="true">
          <span class="px-3 py-1">Cloud</span><span class="rounded-full bg-brand px-3 py-1 font-semibold text-accent">My computer</span>
        </span>
      </li>
      <li>Press <strong>Connect my computer</strong> the first time, and allow it. The chat then says &ldquo;Working on {s.computer}&rdquo;.</li>
      <li>Say which photo, and what to do with it: &ldquo;Open my newest photo and warm up the light.&rdquo;</li>
    </ol>
    <ChatCode />
  </div>
  <details class="mt-4 border-t border-prompt-border pt-3 text-sm">
    {@render opener('It does not work?', '')}
    <ul class="mt-2 list-disc space-y-1 pl-5 text-brand-light">
      <li>No choice between Cloud and My computer? It is there only until a chat starts. Start a new chat.</li>
      <li>The chat says that this computer is not connected? Look here whether Remote control is on, and whether the computer is awake.</li>
    </ul>
  </details>
  <details class="mt-3 border-t border-prompt-border pt-3 text-sm">
    {@render opener('Use Claude or ChatGPT instead', '')}
    <p class="mt-2 text-brand-light">Add this address there as a connector, then sign in with the same account. Other AI apps may not be allowed in.</p>
    <CopyLine text={APP_ADDRESS} testid="remote-app-address" />
  </details>
{/snippet}

{#snippet shared(s: RemoteStatus)}
  {@render home(s)}
  <details class={group} bind:open={sharedOpen} data-testid="remote-shared">
    {@render opener('Photo folders', sharedText(s))}
    <h3 class="{head} mt-4">Folders AI apps can open</h3>
    {@render folders(s)}
    <h3 class="{head} mt-6">Where finished photos are saved</h3>
    {@render output(s)}
  </details>
{/snippet}

{#snippet settings(s: RemoteStatus)}
  <h2 class="mt-10 text-lg font-bold tracking-tight">Settings</h2>
  <p class="mt-1 max-w-2xl text-sm text-brand-light" data-testid="remote-settings-note">
    {#if off}
      It works without a change here. {s.has_photoshop ? 'The editor and what' : 'What'} AI apps may do can be changed only while Remote control is off.
    {:else}
      Turn off Remote control to change the folders{s.has_photoshop ? ', the editor' : ''} and what AI apps may do.
    {/if}
  </p>
  {#if !settingUp && !off}{@render shared(s)}{/if}

  <details class={group} data-testid="remote-allow">
    {@render opener('What AI apps may do here', allowText(s.allow))}
    {#if !settingUp}<p class="mt-3 text-sm text-brand-light">{@render sees()}</p>{/if}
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
  </details>

  {#if s.has_photoshop}
    <details class={group} data-testid="remote-editor">
      {@render opener('What does the edits', editor)}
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
    </details>
  {/if}

  {#if s.at_login !== null}
    <details class={group} data-testid="remote-at-login-card">
      {@render opener(`When you sign in to ${here.system}`, s.at_login ? 'Starts with Remote control on' : 'Does not start by itself')}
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
    </details>
  {/if}
{/snippet}

{#snippet past(s: RemoteStatus)}
  <details class={group} data-testid="remote-activity">
    {@render opener('What AI apps did here', s.activity.length ? `Last: ${when(s.activity[0].at)}` : 'Nothing yet')}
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
  </details>

  {@render forget(s)}
{/snippet}

<svelte:window onfocus={() => void remote.refresh()} />

<h1 class="text-3xl font-bold tracking-tight">Remote control</h1>
<p class="mt-1 max-w-2xl text-sm text-brand-light">
  Edit the photos on this computer from your phone or another computer. You ask in a chat there, and the software on this computer does the editing.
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
      <p class="mb-3 text-sm text-brand-light">{@render sees()}</p>
      <p class="mb-4 text-sm">Sign in to your Editmamei account to use Remote control. It comes with Editmamei Pro, so use the email you bought Pro with.</p>
      <SignIn />
    {:else}
      <PlanLink text={NEEDS_PRO} />
    {/if}
  </Preview>
  {#if s}{@render forget(s)}{/if}
{:else if remote.notInPlan}
  <p class="mt-6 text-sm" data-testid="remote-not-in-plan">{NEEDS_PRO}</p>
  {#if s}{@render forget(s)}{/if}
{:else if s && settingUp}
  {#if lost}
    <div class="mt-4 max-w-2xl space-y-2 text-sm" role="status" data-testid="remote-lost">
      {#if s.message}<p class="text-terracotta-ink" data-testid="remote-message">{s.message}</p>{/if}
      {#if s.kept}<p data-testid="remote-kept">{s.kept}</p>{/if}
    </div>
  {/if}
  <ol class="mt-6 space-y-4" data-testid="remote-setup">
    <li class="max-w-2xl rounded-xl border border-prompt-border bg-prompt p-5">
      {@render number(1, 'Add the folders your photos are in', s.folders.length > 0)}
      {@render folders(s)}
      {@render fixed()}
      {@render home(s)}
    </li>
    <li class="max-w-2xl rounded-xl border border-prompt-border bg-prompt p-5">
      {@render number(2, 'Choose where finished photos are saved', !!s.output)}
      {@render output(s)}
      {@render fixed()}
    </li>
    <li class="max-w-2xl rounded-xl border border-prompt-border bg-prompt p-5">
      {@render number(3, 'Turn on Remote control', false)}
      <p class="mt-2 text-sm text-brand-light">{@render sees()}</p>
      {@render turning(s)}
    </li>
    <li class="max-w-2xl rounded-xl border border-prompt-border bg-prompt p-5">
      {@render number(4, 'Go to the chat on your phone or other computer', false)}
      {@render fromAway(s)}
    </li>
  </ol>
  {@render settings(s)}
  {@render past(s)}
{:else if s}
  <!-- While it is off, what can be set only then is around the button. Once it is on, the way to the chat comes first. -->
  {#if off}<div class="mt-6">{@render shared(s)}</div>{/if}
  <div class={card}>{@render turning(s)}</div>
  {#if off}{@render settings(s)}{/if}
  <section class={card} aria-labelledby="remote-away">
    <h2 id="remote-away" bind:this={away} tabindex="-1" class="text-lg font-bold tracking-tight shadow-none outline-none">
      {s.phase === 'on' ? 'Now go to the chat on your phone or other computer' : 'How to use it from your phone or other computer'}
    </h2>
    {@render fromAway(s)}
  </section>
  {#if !off}{@render settings(s)}{/if}
  {@render past(s)}
{:else}
  <p class="mt-6 text-sm text-brand-light">Checking...</p>
{/if}
