<script lang="ts">
  import { clampPct, nudge, pctFromPointer } from './before-after';

  interface Props {
    /** Image sources (data URLs or paths). With neither, a placeholder shows where the example will be. */
    before?: string | null;
    after?: string | null;
    label?: string;
  }
  let { before = null, after = null, label = 'Before and after' }: Props = $props();

  let pct = $state(50);
  let box: HTMLDivElement | undefined = $state();
  let dragging = false;

  const hasPair = $derived(!!before && !!after);

  function move(e: PointerEvent) {
    if (!box) return;
    const r = box.getBoundingClientRect();
    pct = pctFromPointer(e.clientX, r.left, r.width);
  }
  function down(e: PointerEvent) {
    dragging = true;
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    move(e);
  }
  function up() {
    dragging = false;
  }
  function onmove(e: PointerEvent) {
    if (dragging) move(e);
  }
  function key(e: KeyboardEvent) {
    const next = nudge(pct, e.key);
    if (next !== pct) {
      e.preventDefault();
      pct = next;
    }
  }
</script>

<div
  bind:this={box}
  class="relative aspect-[3/2] w-full touch-none overflow-hidden rounded-lg border border-prompt-border bg-cream select-none"
  data-testid="before-after"
  data-placeholder={hasPair ? 'false' : 'true'}
  role="slider"
  tabindex="0"
  aria-label={label}
  aria-valuemin="0"
  aria-valuemax="100"
  aria-valuenow={Math.round(clampPct(pct))}
  onpointerdown={down}
  onpointermove={onmove}
  onpointerup={up}
  onpointercancel={up}
  onkeydown={key}
>
  {#if hasPair}
    <img src={after} alt="After" class="absolute inset-0 h-full w-full object-cover" draggable="false" />
    <img
      src={before}
      alt="Before"
      class="absolute inset-0 h-full w-full object-cover"
      style="clip-path: inset(0 {100 - pct}% 0 0)"
      draggable="false"
    />
  {:else}
    <!-- Where the example photo goes: two soft tones, so the slider still has something to move over. -->
    <div class="absolute inset-0 bg-gradient-to-br from-sage to-cream"></div>
    <div class="absolute inset-0 bg-gradient-to-br from-brand/25 to-ochre/30" style="clip-path: inset(0 {100 - pct}% 0 0)"></div>
    <div class="absolute inset-x-0 bottom-2 text-center text-[11px] text-brand-light" data-testid="before-after-note">Example photo coming</div>
  {/if}
  <span class="pointer-events-none absolute top-2 left-2 rounded bg-brand/70 px-1.5 py-0.5 text-[10px] font-semibold text-paper">Before</span>
  <span class="pointer-events-none absolute top-2 right-2 rounded bg-brand/70 px-1.5 py-0.5 text-[10px] font-semibold text-paper">After</span>
  <div class="pointer-events-none absolute inset-y-0 w-0.5 bg-paper shadow" style="left: {pct}%">
    <span class="absolute top-1/2 -left-3 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full bg-paper text-[10px] text-brand shadow">&harr;</span>
  </div>
</div>
