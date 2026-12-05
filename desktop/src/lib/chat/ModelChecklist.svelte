<script lang="ts">
  // A provider's models as a list to tick: the ticked ones are the chat's choices. Shows what the provider's list said
  // about each one, takes a search when the list is long, and a model the list did not name can be added by its name.
  import { infoChips, modelLabel } from './models';
  import type { ModelListing } from './openai';

  let {
    listings,
    chosen,
    ontoggle,
    testid,
    max = 100
  }: {
    listings: ModelListing[];
    chosen: string[];
    ontoggle: (id: string, on: boolean, listing: ModelListing | undefined) => void;
    testid: string;
    max?: number;
  } = $props();

  let search = $state('');
  let typed = $state('');

  /** Ticked models first (also those the list no longer names, so they can be unticked), then the rest of the list. */
  const rows = $derived.by(() => {
    const byId = new Map(listings.map((l) => [l.id, l]));
    const ticked = chosen.map((id) => byId.get(id) ?? { id, info: {} });
    const rest = listings.filter((l) => !chosen.includes(l.id));
    const q = search.trim().toLowerCase();
    const match = (l: ModelListing) => !q || l.id.toLowerCase().includes(q) || modelLabel(l.id, l.name).toLowerCase().includes(q);
    return [...ticked, ...rest.filter(match)];
  });
  const full = $derived(chosen.length >= max);

  function addTyped() {
    const id = typed.trim();
    if (!id || id.length >= 200 || full) return;
    if (!chosen.includes(id)) ontoggle(id, true, listings.find((l) => l.id === id));
    typed = '';
  }
</script>

<div data-testid={testid}>
  {#if listings.length > 8}
    <input
      type="search"
      bind:value={search}
      placeholder="Search {listings.length} models"
      aria-label="Search models"
      spellcheck="false"
      data-testid="{testid}-search"
      class="mt-1 w-full rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-sm font-normal"
    />
  {/if}
  {#if rows.length}
    <ul class="mt-2 max-h-72 divide-y divide-prompt-border overflow-y-auto rounded-lg border border-prompt-border bg-white">
      {#each rows as l (l.id)}
        {@const on = chosen.includes(l.id)}
        {@const label = modelLabel(l.id, l.name)}
        <li>
          <label class="flex cursor-pointer items-start gap-2 px-3 py-2 font-normal hover:bg-sage">
            <input
              type="checkbox"
              checked={on}
              disabled={!on && full}
              onchange={(e) => ontoggle(l.id, e.currentTarget.checked, listings.find((x) => x.id === l.id))}
              data-testid="{testid}-item"
              class="mt-0.5"
            />
            <span class="min-w-0 flex-1">
              <span class="block truncate text-sm {on ? 'font-semibold' : ''}" data-testid="{testid}-label">{label}</span>
              {#if label !== l.id}<span class="block truncate font-mono text-[11px] text-brand-light">{l.id}</span>{/if}
              {#if infoChips(l.info).length}
                <span class="mt-0.5 flex flex-wrap gap-1">
                  {#each infoChips(l.info) as c (c)}<span class="rounded bg-cream px-1.5 text-[11px] text-brand-light">{c}</span>{/each}
                </span>
              {/if}
            </span>
          </label>
        </li>
      {/each}
    </ul>
  {:else if search.trim()}
    <p class="mt-2 text-xs font-normal text-brand-light">No model matches.</p>
  {/if}
  <div class="mt-2 flex items-center gap-2">
    <input
      type="text"
      bind:value={typed}
      placeholder="Add a model by name"
      aria-label="Model name"
      spellcheck="false"
      maxlength="199"
      onkeydown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          addTyped();
        }
      }}
      data-testid="{testid}-typed"
      class="min-w-0 flex-1 rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-sm font-normal"
    />
    <button
      type="button"
      onclick={addTyped}
      disabled={!typed.trim() || full}
      data-testid="{testid}-add"
      class="rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-xs font-semibold hover:bg-sage disabled:opacity-40">Add</button
    >
  </div>
  <p class="mt-1 text-xs font-normal text-brand-light">
    {chosen.length} switched on{full ? ` (the most is ${max})` : ''}. The chat's model menu lists the ones you tick.
  </p>
</div>
