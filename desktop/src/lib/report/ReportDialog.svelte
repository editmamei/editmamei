<script lang="ts">
  // "Report a problem": what happened, the kind, optional diagnostics (shown exactly as sent), an optional picture
  // of this window (off until turned on), and an optional email. Rust sends it, or saves it to a file in offline
  // mode. Report text is shown as plain text only.
  import { tick } from 'svelte';
  import { version } from '../../../package.json';
  import { engine } from '../engine.svelte';
  import { nav } from '../nav.svelte';
  import { getStatus } from '../cli';
  import { errorText } from '../errors';
  import CopyLine from '../chat/CopyLine.svelte';
  import { reportUi } from './report-ui.svelte';
  import { openPrivacyPage } from '../telemetry';
  import { recentErrors } from './app-errors';
  import {
    KINDS,
    MAX_DESCRIPTION,
    buildDiagnostics,
    buildDraft,
    engineBundle,
    formProblem,
    previewBody,
    reportMeta,
    saveReport,
    sendReport,
    type Form,
    type ReportMeta,
    type Screenshot
  } from './report';
  import { takeScreenshot } from './screenshot';

  let dialog: HTMLDialogElement | undefined = $state();
  let textarea: HTMLTextAreaElement | undefined = $state();

  const blank = (): Form => ({ kind: 'bug', description: '', email: '', includeDiagnostics: true, includeScreenshot: false });
  let form = $state<Form>(blank());
  let meta = $state<ReportMeta | null>(null);
  let diagnostics = $state.raw<Record<string, unknown> | null>(null);
  let gathering = $state(false);
  let shot = $state.raw<(Screenshot & { url: string }) | null>(null);
  let shooting = $state(false);
  let shotError = $state('');
  let busy = $state(false);
  let error = $state('');
  let sentId = $state('');
  let savedPath = $state('');

  const offline = $derived(meta?.offline === true);
  const draft = $derived(buildDraft(form, diagnostics, shot));
  const preview = $derived(meta ? JSON.stringify(previewBody(draft, meta), null, 2) : '');
  const done = $derived(sentId !== '' || savedPath !== '');

  const focusRing = 'outline-none focus-visible:ring-2 focus-visible:ring-ochre focus-visible:ring-offset-2';

  function reset() {
    form = blank();
    meta = null;
    diagnostics = null;
    shot = null;
    shotError = '';
    error = '';
    sentId = '';
    savedPath = '';
    busy = false;
  }

  async function gather() {
    gathering = true;
    try {
      const [m, bundle, status] = await Promise.all([reportMeta(), engineBundle(), getStatus().catch(() => null)]);
      meta = m;
      diagnostics = buildDiagnostics(
        {
          version,
          screen: nav.current,
          engine: {
            status: engine.status,
            error: engine.error,
            server_version: engine.serverVersion,
            tool_count: engine.toolCount,
            editor: engine.editor,
            photoshop_found: engine.photoshopFound,
            panels: engine.panelsAvailable
          },
          status,
          log: [...engine.logs],
          errors: recentErrors()
        },
        bundle
      );
    } catch (e) {
      error = errorText(e);
    }
    gathering = false;
  }

  $effect(() => {
    if (!dialog) return;
    if (reportUi.open && !dialog.open) {
      reset();
      dialog.showModal();
      void tick().then(() => textarea?.focus());
      void gather();
    } else if (!reportUi.open && dialog.open) {
      dialog.close();
    }
  });

  function close() {
    reportUi.open = false;
  }

  async function retakeShot() {
    shooting = true;
    shotError = '';
    try {
      shot = await takeScreenshot(document.getElementById('app') ?? document.body, dialog ?? null);
    } catch (e) {
      shot = null;
      shotError = errorText(e) || 'The picture could not be taken.';
    }
    shooting = false;
  }

  function toggleShot() {
    if (form.includeScreenshot) void retakeShot();
    else {
      shot = null;
      shotError = '';
    }
  }

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    error = formProblem(form) ?? '';
    if (error) return;
    if (form.includeScreenshot && !shot) {
      error = 'The picture of the window is not ready. Wait for it, or turn it off.';
      return;
    }
    busy = true;
    try {
      if (offline) savedPath = await saveReport(draft);
      else sentId = await sendReport(draft);
    } catch (err) {
      error = errorText(err);
    }
    busy = false;
  }
</script>

<dialog
  bind:this={dialog}
  onclose={close}
  aria-labelledby="report-title"
  data-testid="report-dialog"
  class="m-auto max-h-[90vh] w-[min(640px,92vw)] overflow-y-auto rounded-2xl border border-prompt-border bg-paper p-0 text-brand shadow-xl backdrop:bg-brand-deep/50"
>
  <div class="p-6">
    <div class="flex items-start justify-between gap-4">
      <h2 id="report-title" class="text-xl font-bold tracking-tight">Report a problem</h2>
      <button
        type="button"
        onclick={close}
        data-testid="report-close"
        class="rounded-lg px-2 py-1 text-sm text-brand-light hover:bg-sage {focusRing}"
        >Close</button
      >
    </div>

    {#if sentId}
      <div class="mt-4 space-y-3 text-sm" data-testid="report-sent">
        <p class="font-semibold">Thank you. Your report was sent.</p>
        <div>
          <div class="text-brand-light">Your report ID</div>
          <CopyLine text={sentId} testid="report-id" />
        </div>
        <p class="text-brand-light">
          Keep this ID. If you want us to delete the report, email support@editmamei.com with it. Reports are deleted on
          their own after 90 days.
        </p>
      </div>
    {:else if savedPath}
      <div class="mt-4 space-y-3 text-sm" data-testid="report-saved">
        <p class="font-semibold">Saved. Nothing was sent.</p>
        <p class="text-brand-light">The report is in this file:</p>
        <code class="block rounded-lg border border-prompt-border bg-white px-3 py-2 font-mono text-xs break-all select-all">{savedPath}</code>
        <p class="text-brand-light">You can attach it to an email to support@editmamei.com whenever you like.</p>
      </div>
    {:else}
      <form class="mt-4 space-y-5" onsubmit={submit} novalidate>
        {#if offline}
          <p class="rounded-lg border border-ochre bg-cream p-3 text-sm" data-testid="report-offline">
            Offline mode is on, so this app sends nothing. You can save the report to a file and send it to us another way.
          </p>
        {/if}

        <div>
          <label for="report-description" class="text-sm font-semibold">What happened?</label>
          <textarea
            id="report-description"
            bind:this={textarea}
            bind:value={form.description}
            required
            maxlength={MAX_DESCRIPTION}
            rows="5"
            data-testid="report-description"
            placeholder="For example: I asked for a warmer look, and the colors in Photoshop did not change."
            class="mt-1 w-full rounded-lg border border-prompt-border bg-white px-3 py-2 text-sm {focusRing}"
          ></textarea>
          <div class="text-right text-xs text-brand-light">{form.description.length.toLocaleString('en-US')} / {MAX_DESCRIPTION.toLocaleString('en-US')}</div>
        </div>

        <div>
          <label for="report-kind" class="text-sm font-semibold">What kind of problem is it?</label>
          <select
            id="report-kind"
            bind:value={form.kind}
            data-testid="report-kind"
            class="mt-1 w-full rounded-lg border border-prompt-border bg-white px-3 py-2 text-sm {focusRing}"
          >
            {#each KINDS as k (k.id)}
              <option value={k.id}>{k.label}</option>
            {/each}
          </select>
        </div>

        <div class="rounded-xl border border-prompt-border bg-prompt p-4">
          <label class="flex items-start gap-3 text-sm">
            <input type="checkbox" bind:checked={form.includeDiagnostics} data-testid="report-diagnostics" class="mt-0.5 h-4 w-4 {focusRing}" />
            <span>
              <span class="font-semibold">Include diagnostics</span>
              <span class="block text-brand-light">
                Technical details that help us find the cause: the app and editor versions, recent log lines and errors.
                Keys and passwords we recognize are removed, and file paths are cut down to file names.
              </span>
            </span>
          </label>
          <details class="mt-3" data-testid="report-preview">
            <summary class="cursor-pointer rounded text-sm font-medium text-brand-light {focusRing}">See exactly what's sent</summary>
            {#if gathering}
              <p class="mt-2 text-xs text-brand-light">Gathering the details...</p>
            {:else}
              <pre class="mt-2 max-h-72 overflow-auto rounded-lg border border-prompt-border bg-white p-3 text-xs whitespace-pre-wrap break-all" data-testid="report-preview-json">{preview}</pre>
            {/if}
          </details>
        </div>

        <div class="rounded-xl border border-prompt-border bg-prompt p-4">
          <label class="flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              bind:checked={form.includeScreenshot}
              onchange={toggleShot}
              data-testid="report-screenshot"
              class="mt-0.5 h-4 w-4 {focusRing}"
            />
            <span>
              <span class="font-semibold">Include a picture of this window</span>
              <span class="block text-brand-light">Only this app's window, without this form. Off unless you turn it on.</span>
            </span>
          </label>
          {#if form.includeScreenshot}
            <p class="mt-3 text-sm font-medium text-terracotta-ink" data-testid="report-screenshot-warning">It may show your photo or your chat.</p>
            {#if shooting}
              <p class="mt-2 text-xs text-brand-light">Taking the picture...</p>
            {:else if shot}
              <img src={shot.url} alt="Preview of what will be sent" class="mt-2 max-h-56 rounded-lg border border-prompt-border" data-testid="report-screenshot-preview" />
              <button type="button" onclick={() => void retakeShot()} class="mt-2 rounded-lg border border-prompt-border bg-cream px-3 py-1.5 text-xs font-semibold hover:bg-sage {focusRing}">Take it again</button>
            {:else if shotError}
              <p class="mt-2 text-xs text-terracotta-ink">{shotError}</p>
            {/if}
          {/if}
        </div>

        <div>
          <label for="report-email" class="text-sm font-semibold">Your email, if you would like a reply <span class="font-normal text-brand-light">(optional)</span></label>
          <input
            id="report-email"
            type="email"
            bind:value={form.email}
            autocomplete="email"
            maxlength="254"
            data-testid="report-email"
            class="mt-1 w-full rounded-lg border border-prompt-border bg-white px-3 py-2 text-sm {focusRing}"
          />
          <p class="mt-1 text-xs text-brand-light">Used only to answer this report, and deleted with it.</p>
        </div>

        {#if error}
          <p class="text-sm text-terracotta-ink" role="alert" data-testid="report-error">{error}</p>
        {/if}

        <div class="flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            onclick={() => void openPrivacyPage('problems').catch(() => {})}
            data-testid="report-privacy-link"
            class="mr-auto rounded text-xs font-medium text-brand underline hover:text-brand-light {focusRing}">How reports are handled</button
          >
          <button type="button" onclick={close} class="rounded-lg border border-prompt-border bg-cream px-4 py-2 text-sm font-semibold hover:bg-sage {focusRing}">Cancel</button>
          <button
            type="submit"
            disabled={busy || gathering || !meta}
            data-testid="report-submit"
            class="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light disabled:opacity-50 {focusRing}"
          >
            {#if offline}{busy ? 'Saving...' : 'Save report to a file'}{:else}{busy ? 'Sending...' : 'Send report'}{/if}
          </button>
        </div>
      </form>
    {/if}

    {#if done}
      <div class="mt-5 flex justify-end">
        <button type="button" onclick={close} class="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light {focusRing}">Done</button>
      </div>
    {/if}
  </div>
</dialog>
