<script lang="ts">
  import { tick } from 'svelte';
  import { remote } from '../lib/remote-state.svelte';
  import { entryText, folderQuestion, folderText, homeText, LEFT, missing, OUTCOMES, phaseText, sleepText, staysText, SWITCHES, when } from '../lib/remote';

  const s = $derived(remote.status);
  const off = $derived(s?.phase === 'off');
  const f = $derived(s?.photo_folder ?? null);
  const asks = $derived(f?.question ? folderQuestion(f.question) : null);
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
  photo files stay on this computer unless you switch on sending them.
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
        {s.linked ? '' : 'The first time, your browser opens so you can sign in to Editmamei Connect. '}{staysText(s.at_login)}
      {:else if s.phase === 'on'}
        Your AI apps can edit photos here now, also while this window is closed. {sleepText()}
      {:else if s.phase === 'stopping'}
        Nothing more can come in. Photos that are still open are being kept with their layers.
      {/if}
    </p>
    {#if s.message}<p class="mt-2 text-sm text-terracotta-ink" data-testid="remote-message">{s.message}</p>{/if}
    {#if s.kept}<p class="mt-2 text-sm" data-testid="remote-kept">{s.kept}</p>{/if}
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

  {#if s.at_login !== null}
    <section class={card} data-testid="remote-at-login-card">
      <div class={head}>When you sign in to Windows</div>
      <label class="mt-3 flex items-start gap-3 text-sm">
        <input
          type="checkbox"
          class="mt-1"
          data-testid="remote-at-login"
          checked={s.at_login}
          disabled={(!s.linked && !s.at_login) || !!remote.busy}
          onchange={(e) => void remote.setAtLogin(e.currentTarget.checked)}
        />
        <span
          >Start Editmamei Desktop with Remote control on<span class="block text-xs text-brand-light"
            >No window opens. An icon by the clock shows that it is on, and turns it off.{s.linked ? '' : ' Turn on Remote control once first, so you can sign in.'}</span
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

  {#if f}
    <section class={card} data-testid="photo-folder" data-stage={f.stage}>
      <div class="flex items-center justify-between gap-4">
        <div class="min-w-0">
          <div class={head}>Your photo storage in File Explorer</div>
          <p class="mt-1 text-lg font-semibold" role="status" data-testid="photo-folder-stage">{folderText(f)}</p>
        </div>
        {#if f.stage === 'off'}
          <button
            type="button"
            data-testid="photo-folder-on"
            disabled={!s.linked || !!remote.busy}
            onclick={() => void remote.call('remote_folder_on')}
            class="shrink-0 rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light disabled:opacity-50"
          >
            Turn on
          </button>
        {:else}
          <button type="button" data-testid="photo-folder-off" disabled={!!remote.busy} onclick={() => void remote.call('remote_folder_off')} class="{quiet} shrink-0">
            Turn off
          </button>
        {/if}
      </div>
      <p class="mt-2 truncate text-sm" title={f.folder} data-testid="photo-folder-path">{f.folder}</p>
      {#if f.stage === 'off'}
        <p class="mt-2 text-sm text-brand-light">
          The photos in your Editmamei account show up as files in this folder, with a folder for each album. A photo is downloaded
          when you open it. {s.linked ? '' : 'Turn on Remote control once first, so you can sign in.'}
        </p>
        <button type="button" data-testid="photo-folder-choose" disabled={!!remote.busy} onclick={() => void remote.call('remote_folder_choose')} class="{quiet} mt-3">
          Choose another place
        </button>
      {:else}
        <p class="mt-2 text-sm text-brand-light">
          Photos you put in this folder are kept in your account. Saving over a photo keeps the original beside it. Deleting one
          here moves it to the trash of your account. When you turn this off, photos that are only in your account leave the
          folder, and downloaded ones stay.
        </p>
        <div class="mt-3 flex gap-2">
          <button type="button" data-testid="photo-folder-open" onclick={() => void remote.call('remote_folder_open')} class={quiet}>Open the folder</button>
          <button type="button" data-testid="photo-folder-again" onclick={() => void remote.call('remote_folder_again')} class={quiet}>Check now</button>
        </div>
      {/if}
      {#if f.message}<p class="mt-3 text-sm text-terracotta-ink" data-testid="photo-folder-message">{f.message}</p>{/if}
      {#if f.question && asks}
        {@const q = f.question}
        <div class="mt-4 rounded-lg border border-ochre bg-cream p-3 text-sm" role="alert" data-testid="photo-folder-question">
          <p>{asks.ask}</p>
          <div class="mt-3 flex gap-2">
            <button type="button" data-testid="photo-folder-yes" onclick={() => void remote.answerFolder(true, q)} class={quiet}>{asks.yes}</button>
            <button type="button" data-testid="photo-folder-no" onclick={() => void remote.answerFolder(false, q)} class={quiet}>{asks.no}</button>
          </div>
        </div>
      {/if}
      {#if f.left_count}
        <div class="mt-4 text-sm" data-testid="photo-folder-left">
          <p class="font-semibold">Only on this computer, not in your account:</p>
          <ul class="mt-2 max-h-48 space-y-1.5 overflow-y-auto">
            {#each f.left as l (l.file)}
              <li>{l.file}<span class="block text-xs text-brand-light">{LEFT[l.why]}</span></li>
            {/each}
          </ul>
          {#if f.left_count > f.left.length}<p class="mt-2 text-xs text-brand-light">And {f.left_count - f.left.length} more.</p>{/if}
        </div>
      {/if}
      {#if f.stage !== 'off'}
        <label class="mt-4 flex items-start gap-3 text-sm">
          <input
            type="checkbox"
            class="mt-1"
            data-testid="photo-folder-at-login"
            checked={f.at_login}
            disabled={!!remote.busy}
            onchange={(e) => void remote.setFolderAtLogin(e.currentTarget.checked)}
          />
          <span
            >Start when you sign in to Windows<span class="block text-xs text-brand-light"
              >No window opens. Photos that are not downloaded can be opened only while Editmamei Desktop runs.</span
            ></span
          >
        </label>
      {/if}
    </section>
  {/if}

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
