<script lang="ts">
  import { onMount } from 'svelte';
  import BeforeAfter from './BeforeAfter.svelte';
  import { teaserImage, type Teaser } from './teasers';

  let { teaser }: { teaser: Teaser } = $props();
  let before = $state<string | null>(null);
  let after = $state<string | null>(null);

  onMount(() => {
    if (teaser.before && teaser.after) {
      void teaserImage(teaser.before).then((v) => (before = v));
      void teaserImage(teaser.after).then((v) => (after = v));
    }
  });
</script>

<BeforeAfter {before} {after} label="{teaser.name}, before and after" />
