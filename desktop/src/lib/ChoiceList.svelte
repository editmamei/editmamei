<script lang="ts">
  // A dropdown for choices that are whole sentences. The popup of a native select cannot wrap its lines; this list is as
  // wide as its field and wraps them.
  import { choiceParts, keyMove, typedRow, typedText, type Choice } from './choice-list';

  let {
    value = $bindable(),
    options,
    empty,
    labelledby,
    testid
  }: {
    value: string;
    options: Choice[];
    /** The first row, which stands for no answer. */
    empty: string;
    /** The id of the element that asks the question. */
    labelledby: string;
    testid: string;
  } = $props();

  const id = $props.id();
  const rows = $derived<Choice[]>([{ value: '', label: empty }, ...options]);
  const chosen = $derived(
    Math.max(
      0,
      rows.findIndex((r) => r.value === value)
    )
  );
  let open = $state(false);
  let at = $state(0);
  let button: HTMLButtonElement;
  let list = $state<HTMLElement | null>(null);
  let typed = '';
  let typedAt = 0;

  $effect(() => {
    if (open) list?.scrollIntoView({ block: 'nearest' });
  });
  $effect(() => {
    if (open) list?.children[at]?.scrollIntoView({ block: 'nearest' });
  });

  function show(row: number) {
    at = row;
    open = true;
  }
  function close() {
    open = false;
    typed = '';
  }
  function take(row: number) {
    value = rows[row].value;
    close();
  }
  function onclick() {
    // The keys and the blur need the focus. A press gives a button none in the Mac web view and even takes it away, which
    // would close the list before the click: so the press does nothing with the focus, and the click sets it.
    button.focus();
    if (open) close();
    else show(chosen);
  }
  function onkeydown(e: KeyboardEvent) {
    // Alt with an arrow opens a list too; every other key with these belongs to the system or the app.
    if (e.ctrlKey || e.metaKey || (e.altKey && !e.key.startsWith('Arrow'))) return;
    const text = typedText(typed, e.timeStamp - typedAt, e.key);
    if (text !== null) {
      typed = text;
      typedAt = e.timeStamp;
      const row = typedRow(
        rows.map((r) => r.label),
        typed,
        open ? at : chosen
      );
      if (row >= 0) show(row);
      e.preventDefault();
      return;
    }
    const move = keyMove(e.key, open, open ? at : chosen, rows.length);
    if (!move) return;
    if (!('take' in move && move.passOn)) e.preventDefault();
    if ('take' in move) take(move.take);
    else if ('close' in move) close();
    else show(move.at);
  }
</script>

{#snippet words(label: string)}
  {@const p = choiceParts(label)}
  {#if p.name}<span class="font-semibold">{p.name}:</span>{' '}{/if}{p.note}
{/snippet}

<div class="relative mt-1">
  <button
    bind:this={button}
    type="button"
    role="combobox"
    aria-haspopup="listbox"
    aria-expanded={open}
    aria-controls={open ? `${id}-list` : undefined}
    aria-activedescendant={open ? `${id}-${at}` : undefined}
    aria-labelledby="{labelledby} {id}-value"
    data-testid={testid}
    class="flex w-full items-start gap-2 rounded-lg border border-prompt-border bg-white px-3 py-2 text-left text-sm"
    onmousedown={(e) => e.preventDefault()}
    {onclick}
    {onkeydown}
    onblur={close}
  >
    <span id="{id}-value" class="min-w-0 flex-1 break-words">{@render words(rows[chosen].label)}</span>
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      class="mt-0.5 size-4 shrink-0"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"><path d="M4 6l4 4 4-4" /></svg
    >
  </button>
  {#if open}
    <!-- The focus stays on the button, so a press in the list must not take it. -->
    <!-- svelte-ignore a11y_interactive_supports_focus -->
    <div
      bind:this={list}
      id="{id}-list"
      role="listbox"
      aria-labelledby={labelledby}
      data-testid="{testid}-list"
      class="absolute inset-x-0 top-full z-20 mt-1 max-h-72 overflow-y-auto overscroll-contain rounded-lg border border-prompt-border bg-white p-1 text-sm shadow-lg"
      onmousedown={(e) => e.preventDefault()}
    >
      {#each rows as r, i (r.value)}
        <!-- The keys are handled on the button, which keeps the focus. -->
        <!-- svelte-ignore a11y_click_events_have_key_events, a11y_interactive_supports_focus -->
        <div
          id="{id}-{i}"
          role="option"
          aria-selected={i === chosen}
          data-active={i === at}
          data-value={r.value}
          class="flex cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 {i === at ? 'bg-sage ring-1 ring-brand ring-inset' : ''}"
          onclick={() => take(i)}
          onmousemove={(e) => {
            // A list that scrolls under a pointer at rest is not a pointer that moved.
            if (e.movementX || e.movementY) at = i;
          }}
        >
          <span class="min-w-0 flex-1 break-words">{@render words(r.label)}</span>
          {#if i === chosen}
            <svg
              aria-hidden="true"
              viewBox="0 0 16 16"
              class="mt-0.5 size-4 shrink-0"
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
              stroke-linejoin="round"><path d="M3 8.5l3 3 7-7" /></svg
            >
          {/if}
        </div>
      {/each}
    </div>
  {/if}
</div>
