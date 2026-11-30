<script lang="ts">
  let { title, blurb }: { title: string; blurb: string } = $props();
</script>

<h1 class="text-3xl font-bold tracking-tight">{title}</h1>
<p class="mt-2 text-brand-light">{blurb}</p>
<div class="mt-6 rounded-xl border border-prompt-border bg-prompt p-6 text-sm text-brand-light">
  Not built yet.
</div>
