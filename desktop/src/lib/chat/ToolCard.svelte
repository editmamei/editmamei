<script lang="ts">
  // One tool call: name, arguments, a one-line result summary, and the full result when expanded. It reads nothing from
  // the app: the screen around it passes the names it shows and, where a call can be asked about, the answers.
  import type { CardAnswers } from './approvals';
  import { cardLabel, describeCall, isLook, isLookup, withoutDocumentNote } from './describe';
  import { summarize } from './results';
  import { thumbnail } from './steps';
  import { alwaysAsks, pathArgLines } from './tools';
  import type { ChatMsg, EditorName } from './types';

  type Tool = Extract<ChatMsg, { role: 'tool' }>;
  let {
    call,
    doc,
    editor,
    answers
  }: {
    call: Tool;
    /** The document opened last, which the labels can name. */
    doc?: string;
    editor?: EditorName;
    /** Left out, the card offers no answers (where nothing asks first). */
    answers?: CardAnswers;
  } = $props();
  const plain = $derived(describeCall(call.name, call.args, { doc, editor }));
  const label = $derived(cardLabel(call.name, call.args, { doc, editor }));
  const small = $derived(thumbnail(call));
  /**
   * Moves the keyboard to the card when it appears, not to a button, so a stray Enter or Space cannot approve a call.
   * Tab then reaches Details, Allow, Allow for this chat (when offered) and Deny, in that order.
   */
  const focusOnMount = (node: HTMLElement) => node.focus();
  const asking = $derived(call.approval?.state === 'asking' && !!answers);
  const summary = $derived(
    call.approval?.state === 'asking'
      ? 'waiting for your answer'
      : call.approval?.state === 'denied'
        ? 'declined'
        : call.pending
          ? 'running...'
          : !call.isError && (isLookup(call.name) || (isLook(call.name) && call.images.length > 0))
            ? ''
            : summarize({ text: withoutDocumentNote(call.text), images: call.images, isError: call.isError })
  );
  /** A failed call's sentence shows whole (two lines at most), not cut to one. */
  const failed = $derived(call.isError && !call.pending && call.approval?.state !== 'denied');
  const argText = $derived(JSON.stringify(call.args));
  /** What a yes runs: for a small tool the verb's call, which is the one that was checked. */
  const runs = $derived(call.runs ?? call);
  const pathLines = $derived(pathArgLines(runs.args, runs.name));
  const grantFolder = $derived(asking && answers ? answers.folderToGrant(runs.name, runs.args) : null);
  const outside = $derived(call.approval?.outside === true);
  const writeOutside = $derived(call.approval?.writeOutside === true);
  const overwrite = $derived(call.approval?.overwrite === true);
  const sidecar = $derived(call.approval?.sidecar === true);
  const credits = $derived(call.approval?.credits === true);
  const toAccount = $derived(call.approval?.toAccount === true);
  /** "Allow all" never answers this card, so it is not offered. */
  const always = $derived(alwaysAsks(call.approval));
</script>

{#if asking}
  <div
    class="mb-2 rounded-lg border border-ochre bg-prompt p-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ochre"
    role="alertdialog"
    tabindex="-1"
    aria-labelledby="approval-title-{call.callId}"
    use:focusOnMount
    data-testid="approval-card"
    data-tool={call.name}
  >
    <p class="font-semibold" id="approval-title-{call.callId}" data-testid="approval-plain">
      {#if plain}
        The assistant wants to: {plain}.
      {:else}
        The assistant wants to use the tool "{label}".
      {/if}
      {#if call.approval?.destructive}<span class="text-terracotta-ink"> This can discard work.</span>{/if}
    </p>
    {#if overwrite}
      <p class="mt-1 text-xs font-semibold text-terracotta-ink" data-testid="approval-overwrite">It replaces an existing file.</p>
    {/if}
    {#if sidecar}
      <p class="mt-1 text-xs" data-testid="approval-sidecar">
        It changes the settings file (.xmp) beside the photo. The photo itself stays as it is, and the old settings are kept in a copy.
      </p>
    {/if}
    {#if credits}
      <p class="mt-1 text-xs font-semibold text-terracotta-ink" data-testid="approval-credits">It spends your Adobe credits.</p>
    {/if}
    {#if toAccount}
      <p class="mt-1 text-xs" data-testid="approval-to-account">
        It uploads this file to your Editmamei account. The photos you keep there stay as they are.
      </p>
    {/if}
    {#if outside || writeOutside}
      <p class="mt-1 text-xs" data-testid="approval-outside">
        {outside && writeOutside
          ? 'It opens and saves files outside your working folder.'
          : outside
            ? 'It opens a file outside your working folder.'
            : 'It saves a file outside your working folder.'}
        Settings &rarr; General sets the folder the assistant may use without asking.
      </p>
    {/if}
    {#if pathLines.length}
      <ul class="mt-1 space-y-0.5 text-xs break-all" data-testid="approval-paths">
        {#each pathLines as l (l)}<li class="font-mono">{l}</li>{/each}
      </ul>
    {/if}
    <details class="mt-1 text-xs" data-testid="approval-details">
      <summary class="cursor-pointer text-brand-light">Details</summary>
      <div class="mt-1 font-mono">{runs.name}</div>
      <pre class="mt-1 max-h-32 overflow-auto break-all whitespace-pre-wrap">{JSON.stringify(runs.args)}</pre>
    </details>
    <div class="mt-2 flex flex-wrap gap-2">
      <button
        type="button"
        data-testid="approval-allow"
        onclick={() => answers?.decide(call.callId, call.name, 'allow')}
        class="rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-accent hover:bg-brand-light">Allow</button
      >
      {#if grantFolder}
        <button
          type="button"
          data-testid="approval-allow-folder"
          title={`For this chat, ${grantFolder} counts like your working folder: the assistant can list and open its files without asking about each one. Replacing an existing file still asks.`}
          onclick={() => answers?.decide(call.callId, call.name, 'allow-folder')}
          class="rounded-lg border border-prompt-border bg-cream px-3 py-1.5 text-xs font-semibold hover:bg-sage">Allow this folder for this chat</button
        >
      {/if}
      {#if !call.approval?.everyTime && !call.approval?.destructive}
        <button
          type="button"
          data-testid="approval-allow-chat"
          onclick={() => answers?.decide(call.callId, call.name, 'allow-chat')}
          class="rounded-lg border border-prompt-border bg-cream px-3 py-1.5 text-xs font-semibold hover:bg-sage">Allow for this chat</button
        >
      {/if}
      {#if !always}
      <button
        type="button"
        data-testid="approval-allow-all"
        onclick={() => answers?.allowAll()}
        class="rounded-lg border border-prompt-border bg-cream px-3 py-1.5 text-xs font-semibold hover:bg-sage">Allow all from now on</button
      >
      {/if}
      <button
        type="button"
        data-testid="approval-deny"
        onclick={() => answers?.decide(call.callId, call.name, 'deny')}
        class="rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-xs font-semibold hover:bg-sage">Deny</button
      >
    </div>
  </div>
{/if}
<details class="group rounded-lg border border-prompt-border bg-cream text-xs" data-testid="tool-card" data-tool={call.name}>
  <summary class="flex cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-0.5 px-3 py-2">
    <span
      class="h-2 w-2 shrink-0 rounded-full {call.pending ? 'animate-pulse bg-ochre' : call.isError ? 'bg-terracotta' : 'bg-celadon'}"
    ></span>
    <span
      class="min-w-0 truncate font-semibold {failed ? 'flex-1' : 'max-w-[60%] shrink-0'}"
      title={label}
      data-testid="tool-card-label">{label}</span
    >
    {#if !failed}
      <span class="min-w-0 flex-1 truncate text-brand-light">{summary}</span>
    {/if}
    {#if small}
      <img
        src={`data:${small.mimeType};base64,${small.data}`}
        alt="Result preview"
        class="h-8 w-8 shrink-0 rounded object-cover"
      />
    {/if}
    {#if failed}
      <!-- On a line of its own under the label, lined up with it, so the sentence has the card's width. -->
      <span class="line-clamp-2 basis-full pl-4 text-terracotta-ink" data-testid="tool-card-error">{summary}</span>
    {/if}
  </summary>
  <div class="space-y-2 border-t border-prompt-border px-3 py-2">
    <div class="text-brand-light">Tool: <span class="font-mono">{call.name}</span></div>
    <div>
      <div class="text-[10px] font-semibold tracking-wide text-brand-light uppercase">Arguments</div>
      <pre class="mt-1 overflow-x-auto whitespace-pre-wrap break-all">{argText}</pre>
    </div>
    {#if !call.pending}
      <div>
        <div class="text-[10px] font-semibold tracking-wide text-brand-light uppercase">Result</div>
        <pre class="mt-1 max-h-60 overflow-auto whitespace-pre-wrap break-words">{call.text || '(no text)'}</pre>
      </div>
      {#each call.images as img, i (i)}
        <img src={`data:${img.mimeType};base64,${img.data}`} alt="Tool result" class="max-h-64 rounded border border-prompt-border" />
      {/each}
    {/if}
  </div>
</details>
