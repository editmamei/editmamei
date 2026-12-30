<script lang="ts">
  // One choice of an editor, as a row of a settings card. A failed save puts the choice back.
  import type { EditorOption } from '../default-editor';
  import { errorText } from '../errors';

  let {
    label,
    help,
    options,
    value,
    save,
    testid,
    missing = ''
  }: {
    label: string;
    help: string;
    options: readonly Pick<EditorOption, 'label' | 'value'>[];
    value: string;
    save: (value: string) => Promise<void>;
    testid: string;
    /** What happens while the chosen editor is not on this computer. */
    missing?: string;
  } = $props();

  let busy = $state(false);
  let error = $state('');

  async function pick(select: HTMLSelectElement) {
    busy = true;
    error = '';
    try {
      await save(select.value);
    } catch (e) {
      error = errorText(e);
      select.value = value;
    }
    busy = false;
  }
</script>

<div class="flex items-center justify-between gap-4 px-5 py-4">
  <div>
    <div class="text-sm font-semibold">{label}</div>
    <div class="text-xs text-brand-light">{help}</div>
    {#if missing}<div class="mt-1 text-xs text-terracotta-ink" data-testid="{testid}-missing">{missing}</div>{/if}
  </div>
  <div class="relative shrink-0">
    <select
      aria-label={label}
      data-testid={testid}
      {value}
      disabled={busy}
      onchange={(e) => pick(e.currentTarget)}
      class="appearance-none rounded-lg border border-prompt-border bg-white py-1.5 pr-8 pl-3 text-sm text-brand hover:bg-sage disabled:opacity-60 disabled:hover:bg-white"
    >
      {#each options as o (o.value)}
        <option value={o.value}>{o.label}</option>
      {/each}
    </select>
    <svg
      aria-hidden="true"
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      class="pointer-events-none absolute top-1/2 right-2.5 h-3 w-3 -translate-y-1/2 text-brand"
    >
      <path d="M3 4.5 6 7.5l3-3" />
    </svg>
  </div>
</div>
{#if error}
  <p class="px-5 pb-3 text-sm text-terracotta-ink" role="alert">{error}</p>
{/if}
