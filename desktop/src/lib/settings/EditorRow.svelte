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
  <select
    aria-label={label}
    data-testid={testid}
    {value}
    disabled={busy}
    onchange={(e) => pick(e.currentTarget)}
    class="rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-sm"
  >
    {#each options as o (o.value)}
      <option value={o.value}>{o.label}</option>
    {/each}
  </select>
</div>
{#if error}
  <p class="px-5 pb-3 text-sm text-terracotta-ink" role="alert">{error}</p>
{/if}
