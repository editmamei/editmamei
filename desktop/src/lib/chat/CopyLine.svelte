<script lang="ts">
  // A line of text to copy (a command or an address), with a Copy button. The text stays selectable if copying is refused.
  let { text, testid }: { text: string; testid: string } = $props();
  let note = $state('');

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      note = 'Copied.';
    } catch {
      note = 'Select the text and press Ctrl+C.';
    }
  }
</script>

<div class="mt-1 flex flex-wrap items-center gap-2">
  <code class="rounded-lg border border-prompt-border bg-white px-3 py-1.5 font-mono text-xs select-all" data-testid={testid}>{text}</code>
  <button
    type="button"
    data-testid="{testid}-copy"
    onclick={copy}
    class="rounded-lg border border-prompt-border bg-cream px-3 py-1.5 text-xs font-semibold hover:bg-sage">Copy</button
  >
  {#if note}<span class="text-xs text-brand-light" role="status">{note}</span>{/if}
</div>
