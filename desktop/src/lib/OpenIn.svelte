<script lang="ts">
  // The question which editor opens a photo. It is asked each time and changes no setting.
  import { tick } from 'svelte';
  import type { EditorName, OpenChoice } from './tool-names';

  let { name, choices, onpick, onclose }: {
    /** What the photo is called. */
    name: string;
    choices: OpenChoice[];
    onpick: (editor: EditorName) => void;
    onclose: () => void;
  } = $props();

  let dialog: HTMLDialogElement | undefined = $state();
  let list: HTMLUListElement | undefined = $state();
  const focusRing = 'outline-none focus-visible:ring-2 focus-visible:ring-ochre focus-visible:ring-offset-2';

  $effect(() => {
    if (!dialog || dialog.open) return;
    dialog.showModal();
    void tick().then(() => list?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus());
  });
</script>

<dialog
  bind:this={dialog}
  {onclose}
  aria-labelledby="open-in-title"
  data-testid="open-in"
  class="m-auto max-h-[90vh] w-[min(420px,92vw)] overflow-y-auto rounded-2xl border border-prompt-border bg-paper p-6 text-brand shadow-xl backdrop:bg-brand-deep/50"
>
  <h2 id="open-in-title" class="text-xl font-bold tracking-tight">Open in...</h2>
  <p class="mt-1 truncate text-sm text-brand-light" title={name}>{name}</p>
  <ul bind:this={list} class="mt-4 space-y-2">
    {#each choices as c (c.editor)}
      <li>
        <button
          type="button"
          data-testid="open-in-{c.editor}"
          disabled={!!c.why}
          aria-describedby={c.why ? `open-in-why-${c.editor}` : undefined}
          onclick={() => onpick(c.editor)}
          class="w-full rounded-lg border border-prompt-border bg-cream px-4 py-3 text-left text-sm font-semibold hover:bg-sage disabled:opacity-60 disabled:hover:bg-cream {focusRing}"
        >
          {c.editor}
        </button>
        {#if c.why}<p id="open-in-why-{c.editor}" class="mt-1 text-xs text-brand-light">{c.why}</p>{/if}
      </li>
    {/each}
  </ul>
  <div class="mt-5 flex justify-end">
    <button type="button" data-testid="open-in-cancel" onclick={onclose} class="rounded-lg border border-prompt-border bg-cream px-4 py-2 text-sm font-semibold hover:bg-sage {focusRing}">Cancel</button>
  </div>
</dialog>
