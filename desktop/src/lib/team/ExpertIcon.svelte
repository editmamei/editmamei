<script lang="ts">
  import type { ExpertId } from './team';
  // One object per expert, on the dark tile it is drawn for. The same drawings as on editmamei.com: change both together.
  // Decoration only, since the name is beside it.
  let { expert, class: size = 'size-14' }: { expert: ExpertId; class?: string } = $props();

  /** Where the spark sits, clear of each drawing. */
  const sparks: Record<ExpertId, [number, number]> = {
    director: [56, 12],
    retoucher: [11, 15],
    colorist: [55, 13],
    critic: [54, 12],
    designer: [31, 13],
    filmmaker: [13, 7],
    composer: [11, 17],
    producer: [55, 10]
  };
  const spark = $derived.by(() => {
    const [x, y] = sparks[expert];
    const r = 6.5;
    const k = r * 0.12;
    return `M${x} ${y - r}Q${x + k} ${y - k} ${x + r} ${y}Q${x + k} ${y + k} ${x} ${y + r}Q${x - k} ${y + k} ${x - r} ${y}Q${x - k} ${y - k} ${x} ${y - r}Z`;
  });
</script>

<!-- Windows high contrast would take the ground away from under the drawing. -->
<span class="grid flex-none place-items-center rounded-xl bg-brand-deep p-1.5 forced-color-adjust-none {size}" aria-hidden="true">
  <svg viewBox="0 0 64 64" fill="none" aria-hidden="true" class="size-full">
    <circle cx="32" cy="35" r="26" class="fill-brand-light" />
    {#if expert === 'director'}
      <!-- The director plans the work, so it holds the game plan: from here, around, to there. -->
      <g transform="rotate(-7 32 35)">
        <rect x="12" y="11" width="40" height="48" rx="5" class="fill-accent" />
        <rect x="16.5" y="17" width="31" height="37.5" rx="2" class="fill-paper" />
        <rect x="23" y="7" width="18" height="10" rx="3.5" class="fill-terracotta" />
        <circle cx="24" cy="46" r="4" class="stroke-brand-deep" stroke-width="3" />
        <path
          d="M24.5 37.5C25 26 36 24.5 38.5 33.5"
          class="stroke-brand-deep"
          stroke-width="3"
          stroke-linecap="round"
        />
        <path
          d="m33.5 32.5 5.2 3 3-5.2"
          class="stroke-brand-deep"
          stroke-width="3"
          stroke-linecap="round"
          stroke-linejoin="round"
        />
        <path
          d="m36.5 42.5 6.5 6.5m0-6.5-6.5 6.5"
          class="stroke-terracotta"
          stroke-width="3.5"
          stroke-linecap="round"
        />
      </g>
    {:else if expert === 'retoucher'}
      <g transform="rotate(-38 32 35)">
        <rect x="5" y="24" width="54" height="22" rx="11" class="fill-accent" />
        <rect x="21" y="24" width="22" height="22" class="fill-paper" />
        {#each [[28, 31], [36, 31], [28, 39], [36, 39]] as [x, y] (`${x}-${y}`)}
          <circle cx={x} cy={y} r="1.9" class="fill-brand-deep" />
        {/each}
        {#each [[12.5, 35], [51.5, 35]] as [x, y] (x)}
          <circle cx={x} cy={y} r="1.6" class="fill-brand-deep" />
        {/each}
      </g>
    {:else if expert === 'colorist'}
      <path
        d="M31 14C17 14 7 23.5 7 35.5S16.5 56 28.5 56c4.2 0 5.7-2.7 4.7-5.7-1.2-3.6.8-6.3 4.8-6.3h7.5C52.5 44 56 40 56 34 56 22 45 14 31 14Z"
        class="fill-accent"
      />
      <circle cx="18" cy="35" r="4.6" class="fill-terracotta" />
      <circle cx="25" cy="24.5" r="4.6" class="fill-paper" />
      <circle cx="37.5" cy="23" r="4.6" class="fill-ochre" />
      <circle cx="46.5" cy="32" r="4.6" class="fill-brand-light" />
      <circle cx="24" cy="46.5" r="3.4" class="fill-brand-deep" />
    {:else if expert === 'critic'}
      <path d="m41 45 13 13" class="stroke-terracotta" stroke-width="8" stroke-linecap="round" />
      <circle cx="28" cy="31" r="18.5" class="fill-paper stroke-accent" stroke-width="6" />
      <circle cx="32" cy="33" r="7" class="fill-brand-deep" />
      <circle cx="34.5" cy="35" r="2" class="fill-paper" />
      <!-- The heavy lid is what makes it doubt you. -->
      <path d="M12.5 31a15.5 15.5 0 0 1 31 0Z" class="fill-celadon" />
      <path d="M12.5 31h31" class="stroke-brand-deep" stroke-width="2.6" stroke-linecap="round" />
    {:else if expert === 'designer'}
      <path
        fill-rule="evenodd"
        d="M9 15.5c0-2.7 3.2-4 5.1-2.1l38 38c1.9 1.9.6 5.1-2.1 5.1H12a3 3 0 0 1-3-3Zm9.5 17.3V47h14.2Z"
        class="fill-accent"
      />
      <path d="M9 24h5M9 31h5M9 38h5M9 45h5" class="stroke-brand-deep" stroke-width="2" />
      <g transform="rotate(42 42 32)">
        <path d="M37 14h10v31l-5 9-5-9Z" class="fill-paper" />
        <path d="M37 17.5V13a4 4 0 0 1 4-4h2a4 4 0 0 1 4 4v4.5Z" class="fill-terracotta" />
        <path d="M37 17.5h10V21H37Z" class="fill-ochre" />
        <path d="m40.2 50.8 1.8 3.2 1.8-3.2Z" class="fill-brand-deep stroke-brand-deep" />
      </g>
    {:else if expert === 'filmmaker'}
      <rect x="9" y="29" width="45" height="28" rx="4" class="fill-accent" />
      <path d="M27 37.5v12l10.5-6Z" class="fill-brand-deep" />
      <rect x="9" y="24" width="45" height="8" rx="2" class="fill-paper" />
      <path d="m17 24-4 8h7l4-8Zm14 0-4 8h7l4-8Zm14 0-4 8h7l4-8Z" class="fill-brand-deep" />
      <g transform="rotate(-17 11 23)">
        <rect x="9" y="14.5" width="45" height="8" rx="2" class="fill-paper" />
        <path d="m13 14.5 4 8h7l-4-8Zm14 0 4 8h7l-4-8Zm14 0 4 8h7l-4-8Z" class="fill-brand-deep" />
      </g>
    {:else if expert === 'composer'}
      <g transform="rotate(-8 32 34)">
        <path d="M24 15.5 52 10v9.5L24 25Z" class="fill-accent" />
        <path
          d="M26 18v31M50 13v31"
          class="stroke-accent"
          stroke-width="4.5"
          stroke-linecap="round"
        />
        <ellipse
          cx="19.5"
          cy="49.5"
          rx="9"
          ry="7"
          transform="rotate(-18 19.5 49.5)"
          class="fill-paper"
        />
        <ellipse
          cx="43.5"
          cy="44.5"
          rx="9"
          ry="7"
          transform="rotate(-18 43.5 44.5)"
          class="fill-terracotta"
        />
      </g>
    {:else}
      <g transform="rotate(-20 32 54)">
        <rect x="17" y="14" width="29" height="36" rx="3.5" class="fill-celadon" />
      </g>
      <g transform="rotate(16 32 54)">
        <rect x="18" y="14" width="29" height="36" rx="3.5" class="fill-accent" />
      </g>
      <g transform="rotate(-2 32 36)">
        <rect x="16" y="17" width="31" height="39" rx="3.5" class="fill-paper" />
        <rect x="19.5" y="20.5" width="24" height="25" rx="1.5" class="fill-brand" />
        <circle cx="37" cy="27" r="3.2" class="fill-ochre" />
        <path
          d="m19.5 43 8-10.5 6 7 4-4.5 6 7v2a1.5 1.5 0 0 1-1.5 1.5H21a1.5 1.5 0 0 1-1.5-1.5Z"
          class="fill-accent"
        />
      </g>
    {/if}
    <path d={spark} class="fill-celadon" />
  </svg>
</span>
