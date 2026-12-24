<script lang="ts">
  import { errorText } from '../lib/errors';
  import { onMount } from 'svelte';
  import { activateLicense, deactivateLicense, getLicense, isLicenseKeyShape, LICENSE_KEY_MAX, openUpgradePage, type LicenseReport } from '../lib/cli';
  import { edition } from '../lib/edition.svelte';
  import { PRO_ADDS } from '../lib/gating';
  import { chat } from '../lib/chat/chat.svelte';
  import { engine } from '../lib/engine.svelte';
  import { activationSentence, formatDate, licenseReasonSentence, proUnlocked } from '../lib/guidance';

  let lic = $state<LicenseReport | null>(null);
  let loadError = $state('');
  let key = $state('');
  let busy = $state(false);
  let activating = $state(false);
  /** `at`: the section the message belongs to, so it shows next to what the user just did. */
  let message = $state<{ at: 'activate' | 'deactivate'; ok: boolean; text: string; detail?: string } | null>(null);
  let confirming = $state(false);

  let upgradeError = $state('');

  async function refresh() {
    loadError = '';
    try {
      lic = await getLicense();
    } catch (e) {
      loadError = errorText(e);
    }
    await edition.refresh();
  }

  async function upgrade() {
    upgradeError = '';
    try {
      await openUpgradePage();
    } catch (e) {
      upgradeError = errorText(e);
    }
  }
  onMount(() => void refresh());

  async function activate(e?: SubmitEvent) {
    e?.preventDefault();
    const k = key.trim();
    if (!k || busy) return;
    if (!isLicenseKeyShape(k)) {
      message = { at: 'activate', ok: false, text: "That doesn't look like a license key. Check it and paste it again." };
      return;
    }
    busy = true;
    activating = true;
    message = null;
    try {
      const out = await activateLicense(k);
      if (out.code === 0) {
        key = '';
        message = {
          at: 'activate',
          ok: true,
          text: chat.busy
            ? 'Activated. The engine is restarting to load the Pro tools, so the chat turn that is running will stop.'
            : 'Activated. Pro tools are loading.'
        };
        await refresh();
        // The engine only loads Pro tools when it starts, so start it again and say what showed up.
        try {
          await engine.restart();
          if (engine.status !== 'ready') throw new Error('The engine did not start.');
          message = { at: 'activate', ok: true, text: 'Activated. ' + proUnlocked((t) => engine.hasTool(t)) };
        } catch {
          message = { at: 'activate', ok: true, text: "Activated, but the engine didn't restart. Click Restart engine on Home." };
        }
      } else {
        message = {
          at: 'activate',
          ok: false,
          text:
            activationSentence(out.stderr || out.stdout) ??
            'The key was not accepted. Check that you pasted all of it, then try again.'
        };
      }
    } catch (err) {
      message = {
        at: 'activate',
        ok: false,
        text: 'Activation did not finish. Check your internet connection, then try again.',
        detail: errorText(err)
      };
    }
    activating = false;
    busy = false;
    await refresh();
  }

  async function deactivate() {
    confirming = false;
    busy = true;
    message = null;
    try {
      const out = await deactivateLicense();
      message = out.code === 0
        ? { at: 'deactivate', ok: true, text: 'This computer is deactivated. You can activate it again, or use your key on another computer.' }
        : { at: 'deactivate', ok: false, text: 'This computer could not be deactivated. Try again in a moment.', detail: (out.stdout + out.stderr).trim() };
      // The engine keeps the tools it started with, so start it again: the plan is read from them.
      if (out.code === 0) await engine.restart().catch(() => {});
    } catch (e) {
      message = { at: 'deactivate', ok: false, text: 'This computer could not be deactivated. Try again in a moment.', detail: errorText(e) };
    }
    busy = false;
    await refresh();
  }
</script>

{#snippet note(at: 'activate' | 'deactivate')}
  {#if message && message.at === at}
    <div
      class="mt-3 rounded-lg border p-3 text-sm {message.ok
        ? 'border-prompt-border bg-sage/50'
        : 'border-terracotta/40 bg-terracotta/10 text-terracotta-ink'}"
      role={message.ok ? 'status' : 'alert'}
      data-testid="license-message"
    >
      <p class="font-medium">{message.text}</p>
      {#if message.detail}
        <details class="mt-2">
          <summary class="cursor-pointer text-xs">Details</summary>
          <pre class="mt-1 max-h-40 overflow-auto text-xs whitespace-pre-wrap">{message.detail}</pre>
        </details>
      {/if}
    </div>
  {/if}
{/snippet}

<h2 class="text-xl font-bold tracking-tight">Plan and license</h2>
<p class="mt-2 text-sm font-medium" data-testid="plan-line">
  {edition.checking ? 'Checking your plan...' : edition.isPro ? 'You are on Editmamei Pro.' : 'You are on the Free plan.'}
</p>

<section class="mt-4 rounded-xl border border-prompt-border bg-prompt p-5" data-testid="pro-adds">
  <div class="text-xs font-semibold tracking-wide text-brand/70 uppercase">What Pro adds</div>
  <ul class="mt-3 space-y-2 text-sm">
    {#each PRO_ADDS as f (f.id)}
      <li><span class="font-semibold">{f.title}.</span> <span class="text-brand-light">{f.text}</span></li>
    {/each}
  </ul>
  <p class="mt-3 text-xs text-brand-light">Signing in, opening your cloud photos and the chat don't need Pro.</p>
  {#if !edition.isPro}
    <div class="mt-4 flex flex-wrap items-center gap-3">
      <button
        type="button"
        data-testid="upgrade-button"
        onclick={upgrade}
        class="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light">Upgrade to Pro</button
      >
      <span class="text-xs text-brand-light">Opens editmamei.com in your browser. Paste your license key below when you have it.</span>
    </div>
    {#if upgradeError}<p class="mt-2 text-sm text-terracotta-ink" data-testid="upgrade-error">{upgradeError}</p>{/if}
  {/if}
</section>

{#if loadError}
  <p class="mt-4 text-sm text-terracotta-ink">
    Could not read your license: {loadError}
    <button type="button" onclick={() => void refresh()} class="ml-2 font-semibold underline">Try again</button>
  </p>
{/if}

<section class="mt-4 rounded-xl border border-prompt-border bg-prompt p-5" data-testid="license-status">
  <div class="text-xs font-semibold tracking-wide text-brand/70 uppercase">Status</div>
  {#if !lic}
    <p class="mt-3 text-sm text-brand-light">Checking...</p>
  {:else if !lic.activated}
    <p class="mt-3 text-sm">No license is active on this computer.</p>
  {:else}
    <dl class="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
      <dt class="text-brand-light">License</dt>
      <dd class="font-medium">{lic.display_key}</dd>
      <dt class="text-brand-light">Status</dt>
      <dd class="font-medium">{lic.status}</dd>
      <dt class="text-brand-light">Expires</dt>
      <dd class="font-medium">{lic.expires_at ? formatDate(lic.expires_at) : 'Never'}</dd>
      <dt class="text-brand-light">Last checked</dt>
      <dd class="font-medium">{formatDate(lic.last_validated_at)}</dd>
      <dt class="text-brand-light">Unlocked</dt>
      <dd class="font-medium">{lic.entitled ? 'Yes' : 'No'}</dd>
    </dl>
    {#if !lic.entitled}
      <p class="mt-2 text-sm text-terracotta-ink" data-testid="license-reason">{licenseReasonSentence(lic.reason)}</p>
    {/if}
    {#if lic.offline}
      <p class="mt-2 text-xs text-brand-light">Offline: showing the last saved check.</p>
    {/if}
  {/if}
</section>

<form class="mt-4 rounded-xl border border-prompt-border bg-prompt p-5" onsubmit={activate} data-testid="license-form">
  <div class="text-xs font-semibold tracking-wide text-brand/70 uppercase">Activate</div>
  <label for="license-key" class="mt-3 block text-sm font-medium">License key</label>
  <div class="mt-1 flex gap-2">
    <input
      id="license-key"
      data-testid="license-key"
      type="text"
      bind:value={key}
      maxlength={LICENSE_KEY_MAX * 2}
      placeholder="Paste your license key"
      autocomplete="off"
      spellcheck="false"
      disabled={busy}
      class="min-w-0 flex-1 rounded-lg border border-prompt-border bg-white px-3 py-2 text-sm outline-none focus:border-brand"
    />
    <button
      type="submit"
      data-testid="license-activate"
      disabled={busy || key.trim() === ''}
      class="shrink-0 rounded-lg border border-brand bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light disabled:cursor-default disabled:border-prompt-border disabled:bg-cream disabled:text-brand/45"
    >
      {activating ? 'Activating...' : 'Activate'}
    </button>
  </div>
  {@render note('activate')}
</form>

<section class="mt-4 rounded-xl border border-prompt-border bg-cream p-5">
  <div class="text-xs font-semibold tracking-wide text-brand/70 uppercase">Move to another computer</div>
  {#if !confirming}
    <button
      type="button"
      disabled={busy || !lic?.activated}
      onclick={() => (confirming = true)}
      class="mt-3 rounded-lg border border-terracotta/50 bg-prompt px-4 py-2 text-sm font-semibold text-terracotta-ink hover:bg-terracotta/10 disabled:cursor-default disabled:border-prompt-border disabled:bg-cream disabled:text-brand/45"
    >
      Deactivate this computer
    </button>
  {:else}
    <p class="mt-3 text-sm">
      This frees this computer's seat. Editmamei locks here until you activate again. Continue?
    </p>
    <div class="mt-3 flex gap-2">
      <button
        type="button"
        onclick={() => (confirming = false)}
        class="rounded-lg border border-prompt-border bg-prompt px-4 py-2 text-sm font-semibold hover:bg-cream"
      >
        Cancel
      </button>
      <button
        type="button"
        onclick={deactivate}
        class="rounded-lg bg-terracotta-ink px-4 py-2 text-sm font-semibold text-white hover:brightness-110"
      >
        Yes, deactivate
      </button>
    </div>
  {/if}
  {@render note('deactivate')}
</section>

