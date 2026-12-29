<script lang="ts">
  // The mindsets, on the Director's page: the built-in ones, the person's own, and the builder.
  import { errorText } from '../lib/errors';
  import { Unsaved } from '../lib/unsaved.svelte';
  import { onMount } from 'svelte';
  import { engine } from '../lib/engine.svelte';
  import { mindsetTool } from '../lib/tool-names';
  import { guardLeaving, openSettings } from '../lib/nav.svelte';
  import { edition } from '../lib/edition.svelte';
  import ProBadge from '../lib/ProBadge.svelte';
  import MindsetPreview from '../lib/MindsetPreview.svelte';
  import { engineErrorSentence } from '../lib/guidance';
  import MindsetCard from '../lib/MindsetCard.svelte';
  import MindsetImages from '../lib/MindsetImages.svelte';
  import { loadTeasers, shortLine, EMPTY_CATALOG, type TeaserCatalog } from '../lib/teasers';
  import {
    castFrom,
    facetRows,
    formProblems,
    newForm,
    optionName,
    mindsetSlug,
    chipLabel,
    saveArgs,
    MINDSETS_FOLDER,
    toggleMany,
    withBaseAnswers,
    wordRows,
    type BuilderQuestion,
    type CardRow,
    type Form
  } from '../lib/mindsets';
  import { openMindsetsFolder } from '../lib/mindsets-folder';

  interface Mine {
    slug: string;
    from: string | null;
    created_at: string;
    is_default: boolean;
  }
  interface Shown {
    name: string;
    kind: string;
    line: string;
    isDefault: boolean;
    rows: CardRow[];
    words: { key: string; title: string; text: string }[];
    method: string[];
    /** Set for a built-in mindset: the card offers Tune it. */
    builtIn?: string;
  }

  let {
    onlist
  }: {
    /** Told which mindsets there are, each time that changes: the built-in ones, then the person's own. */
    onlist?: (mindsets: { id: string; name: string; isDefault?: boolean }[]) => void;
  } = $props();

  const tool = $derived(mindsetTool((n) => engine.hasTool(n)));

  let loading = $state(true);
  let error = $state('');
  let questions = $state<BuilderQuestion[]>([]);
  let maxMindsets = $state(10);
  let mine = $state<Mine[]>([]);
  let skipped = $state<{ file: string; problem: string }[]>([]);
  let folder = $state(MINDSETS_FOLDER);
  let form = $state<Form | null>(null);
  let base = $state<Record<string, unknown> | undefined>(undefined);
  let problems = $state<string[]>([]);
  let busy = $state(false);
  let shown = $state<Shown | null>(null);
  let confirming = $state<string | null>(null);
  let notice = $state('');
  /** The name of a saved mindset the form would overwrite, while the user is asked. */
  let replacing = $state<string | null>(null);

  /** The form as it was when it opened, to tell whether the person changed anything. */
  let formStart = '';
  const dirty = $derived(form !== null && JSON.stringify($state.snapshot(form)) !== formStart);
  const unsaved = new Unsaved();
  /** The builder is on the page. A restart of the engine or a change of plan takes it off with what was entered still in it. */
  const building = $derived(form !== null && !!tool && !loading && !edition.checking && !(edition.isFree && engine.status === 'ready'));

  function openForm(next: Form) {
    form = next;
    formStart = JSON.stringify($state.snapshot(next));
  }

  /** Escape backs out one step: the discard or replace question, then the builder (asking first if it has changes). */
  function onKey(e: KeyboardEvent) {
    if (e.key !== 'Escape' || e.defaultPrevented || !form) return;
    e.preventDefault();
    if (unsaved.asking) unsaved.keep();
    else if (replacing) replacing = null;
    else unlessDirty(() => (form = null));
  }

  /** Runs `action`, after asking first when it would throw away an unsaved form. */
  const unlessDirty = (action: () => void) => unsaved.before(dirty, action);

  // The question stands under a long form, and the step that asked it can be far from there.
  let question = $state<HTMLElement | null>(null);
  $effect(() => {
    if (!unsaved.asking || !question) return;
    question.scrollIntoView({ block: 'nearest' });
    question.focus({ preventScroll: true });
  });

  onMount(() => {
    guardLeaving(unlessDirty);
    return () => guardLeaving(null);
  });

  function discardNow() {
    form = null;
    unsaved.go();
  }

  /** The heading, scrolled to when a builder or a mindset opens from far down the gallery. */
  let top = $state<HTMLElement | null>(null);
  let wasOpen = false;
  $effect(() => {
    const open = form !== null || shown !== null;
    if (open && !wasOpen) top?.scrollIntoView({ block: 'start' });
    wasOpen = open;
  });

  const cast = $derived(castFrom(questions));
  const castName = (id: string | null) => cast.find((c) => c.id === id)?.name ?? id ?? '';

  async function call(args: Record<string, unknown>) {
    const out = await engine.callTool(tool!, args);
    if (out.isError) throw new Error(out.text || 'The engine refused that.');
    return out;
  }

  async function loadList() {
    const out = await call({ op: 'list' });
    mine = (out.data?.mindsets ?? []) as Mine[];
    skipped = (out.data?.skipped ?? []) as { file: string; problem: string }[];
    if (typeof out.data?.folder === 'string') folder = out.data.folder;
    onlist?.([
      ...cast.map((c) => ({ id: c.id, name: c.name })),
      ...mine.map((m) => ({ id: `mine-${m.slug}`, name: m.slug, isDefault: m.is_default }))
    ]);
  }

  async function load() {
    loading = true;
    error = '';
    try {
      await engine.ready().catch(() => {
        throw new Error(engineErrorSentence(engine.error));
      });
      if (!tool) return;
      const q = await call({ op: 'questions' });
      questions = (q.data?.questions ?? []) as BuilderQuestion[];
      maxMindsets = Number(q.data?.max_mindsets ?? 10);
      await loadList();
      void loadCastRows();
    } catch (e) {
      error = errorText(e);
    } finally {
      loading = false;
    }
  }

  /** Each built-in mindset's answers as card rows, read once for the gallery. A mindset that fails to load shows none. */
  let castRows = $state<Record<string, CardRow[]>>({});
  async function loadCastRows() {
    const entries = await Promise.all(
      cast.map(async (c) => {
        try {
          const out = await call({ op: 'questions', from: c.id });
          return [c.id, facetRows(questions, (out.data?.answers ?? {}) as Record<string, unknown>)] as const;
        } catch {
          return [c.id, [] as CardRow[]] as const;
        }
      })
    );
    castRows = Object.fromEntries(entries);
  }

  onMount(() => {
    void load();
    void loadTeasers().then((c) => (catalog = c));
  });

  /** The bundled before/after examples, shown above a built-in mindset's card for every edition. */
  let catalog = $state<TeaserCatalog>(EMPTY_CATALOG);
  function exampleFor(id: string | undefined) {
    const t = id ? catalog.mindsets.find((m) => m.id === id) : undefined;
    return t?.before && t?.after ? t : undefined;
  }
  const shownExample = $derived(exampleFor(shown?.builtIn));

  function startScratch() {
    shown = null;
    notice = '';
    problems = [];
    base = undefined;
    openForm(newForm(questions, null));
  }

  async function tune(id: string) {
    shown = null;
    notice = '';
    problems = [];
    busy = true;
    try {
      const out = await call({ op: 'questions', from: id });
      base = (out.data?.answers ?? {}) as Record<string, unknown>;
      openForm(newForm(questions, id, base));
    } catch (e) {
      error = errorText(e);
    } finally {
      busy = false;
    }
  }

  async function show(slug: string) {
    form = null;
    notice = '';
    busy = true;
    try {
      const out = await call({ op: 'show', name: slug });
      const spec = (out.data?.spec ?? {}) as Record<string, unknown>;
      let base: Record<string, unknown> | undefined;
      if (typeof spec.from === 'string') {
        base = ((await call({ op: 'questions', from: spec.from })).data?.answers ?? {}) as Record<string, unknown>;
      }
      shown = {
        name: slug,
        kind: typeof spec.from === 'string' ? 'Tuned from ' + castName(spec.from) : 'From scratch',
        line: '',
        isDefault: spec.is_default === true,
        rows: facetRows(questions, withBaseAnswers(spec, base)),
        words: wordRows(spec),
        method: ((out.data?.method ?? []) as string[]).map(String)
      };
    } catch (e) {
      error = errorText(e);
    } finally {
      busy = false;
    }
  }

  /** A built-in mindset opened to read: its answers come from the engine's own builder questions. */
  async function viewBuiltIn(id: string) {
    form = null;
    notice = '';
    busy = true;
    try {
      const out = await call({ op: 'questions', from: id });
      const c = cast.find((x) => x.id === id);
      shown = {
        name: c?.name ?? id,
        kind: 'Built in',
        line: c?.line ?? '',
        isDefault: false,
        rows: facetRows(questions, (out.data?.answers ?? {}) as Record<string, unknown>),
        words: [],
        method: [],
        builtIn: id
      };
    } catch (e) {
      error = errorText(e);
    } finally {
      busy = false;
    }
  }

  async function save(confirmed = false) {
    if (!form) return;
    problems = formProblems(form, questions);
    if (problems.length) return;
    const slug0 = mindsetSlug(form.name);
    if (!confirmed && mine.some((m) => m.slug === slug0)) {
      replacing = slug0;
      return;
    }
    replacing = null;
    busy = true;
    error = '';
    let saved = false;
    try {
      const out = await call(saveArgs(form, questions, base));
      const slug = String(out.data?.saved ?? slug0);
      notice = out.data?.replaced ? `Replaced "${slug}".` : `Saved "${slug}".`;
      const first = form.isDefault;
      form = null;
      saved = true;
      await loadList();
      await show(slug);
      // The Director's setting comes before the mark in a mindset, so the newer choice is kept there too.
      if (first && engine.team) await engine.setTeam('mindset', `mine-${slug}`);
    } catch (e) {
      error = errorText(e);
    } finally {
      busy = false;
      // Nothing is unsaved any more, so a step taken while this was saving goes on.
      if (saved) unsaved.go();
    }
  }

  /** Opens the folder of `.mindset` files in the file manager; copying a file in or out is how mindsets are imported and shared. */
  async function openFolder() {
    notice = '';
    error = '';
    try {
      folder = await openMindsetsFolder();
    } catch (e) {
      error = errorText(e);
    }
  }

  async function refresh() {
    notice = '';
    error = '';
    busy = true;
    try {
      await loadList();
    } catch (e) {
      error = errorText(e);
    } finally {
      busy = false;
    }
  }

  async function remove(slug: string) {
    busy = true;
    error = '';
    try {
      await call({ op: 'delete', name: slug });
      confirming = null;
      if (shown?.name === slug) shown = null;
      notice = `Deleted "${slug}".`;
      await loadList();
      if (engine.team?.mindset === `mine-${slug}`) await engine.setTeam('mindset', 'auto');
    } catch (e) {
      error = errorText(e);
    } finally {
      busy = false;
    }
  }

  const chip = (on: boolean) =>
    'rounded-lg border px-3 py-1.5 text-left text-sm transition-colors ' +
    (on
      ? 'border-brand bg-brand text-accent'
      : 'border-prompt-border bg-cream hover:bg-sage');
</script>

<svelte:window onkeydown={onKey} />

{#snippet discardQuestion()}
  <div
    bind:this={question}
    tabindex="-1"
    role="group"
    aria-label="Unsaved mindset"
    class="mt-4 rounded-lg border border-ochre bg-cream p-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-brand"
    data-testid="builder-discard"
  >
    <p>Discard this mindset? What you entered has not been saved.</p>
    <div class="mt-2 flex gap-2">
      <button
        type="button"
        data-testid="builder-discard-yes"
        onclick={discardNow}
        class="rounded-lg bg-terracotta-ink px-3 py-1.5 text-xs font-semibold text-white">Discard it</button
      >
      <button
        type="button"
        data-testid="builder-discard-no"
        onclick={() => unsaved.keep()}
        class="rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-xs font-semibold">Keep it</button
      >
    </div>
  </div>
{/snippet}

<div class="flex items-center justify-between" bind:this={top}>
  <h2 class="flex items-center gap-3 text-2xl font-bold tracking-tight">Mindsets{#if edition.isFree}<ProBadge />{/if}</h2>
  {#if tool && !form && !edition.isFree}
    <div class="flex gap-2">
      <button
        type="button"
        onclick={openFolder}
        data-testid="open-mindsets-folder"
        class="rounded-lg border border-prompt-border bg-cream px-4 py-2 text-sm font-semibold hover:bg-sage"
      >
        Open folder
      </button>
      <button
        type="button"
        onclick={startScratch}
        disabled={busy || loading || mine.length >= maxMindsets}
        data-testid="start-scratch"
        class="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light disabled:opacity-50"
      >
        Build from scratch
      </button>
    </div>
  {/if}
</div>
<p class="mt-1 text-sm text-brand-light">
  {#if edition.isFree}
    A mindset is a way of editing a photo. Look through the built-in ones here; building and using them is part of Editmamei Pro.
  {:else}
    An editing style that is yours: pick how it looks, crops and finishes, or tune one of the built-in mindsets.
    It stays on this computer.
  {/if}
</p>
{#if tool && !edition.isFree}
  <p class="mt-1 text-xs text-brand-light" data-testid="mindsets-folder-line">
    Mindsets are <code>.mindset</code> files in {folder}. Copy a file in to import it, or out to share it, then
    <button type="button" class="font-semibold underline" data-testid="refresh-mindsets" disabled={busy || loading} onclick={refresh}>refresh</button>.
  </p>
{/if}

{#if unsaved.asking && !building}{@render discardQuestion()}{/if}

{#if edition.isFree && engine.status === 'ready'}
  <MindsetPreview />
{:else if loading || edition.checking}
  <p class="mt-6 text-sm text-brand-light" data-testid="mindsets-loading">Loading...</p>
{:else if !tool}
  <div class="mt-6 rounded-xl border border-prompt-border bg-prompt p-5" data-testid="mindsets-need-pro">
    {#if error}
      <p class="text-sm text-terracotta-ink" data-testid="mindsets-error">{error}</p>
      <button
        type="button"
        data-testid="mindsets-retry"
        onclick={() => void load()}
        class="mt-3 rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light"
      >
        Try again
      </button>
    {:else}
      <p class="text-sm">Mindsets are part of Editmamei Pro. Add your license, and they appear here.</p>
      <button
        type="button"
        data-testid="mindsets-go-license"
        onclick={() => openSettings('plan')}
        class="mt-3 rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light"
      >
        Go to Plan and license
      </button>
    {/if}
  </div>
{:else}
  {#if error}
    <p class="mt-4 text-sm text-terracotta-ink" data-testid="mindsets-error">
      {error}
      <button type="button" data-testid="mindsets-retry" onclick={() => void load()} class="ml-2 font-semibold underline">Try again</button>
    </p>
  {/if}
  {#if notice}
    <p class="mt-4 text-sm font-medium" data-testid="mindsets-notice">{notice}</p>
  {/if}
  {#if mine.length >= maxMindsets}
    <p class="mt-4 text-sm text-brand-light" data-testid="mindsets-full">
      You have {maxMindsets} mindsets, the most Editmamei keeps. Delete one to build another.
    </p>
  {/if}
  {#if form || shown}
    <button
      type="button"
      data-testid="back-to-gallery"
      class="mt-6 text-sm font-semibold hover:underline"
      onclick={() =>
        unlessDirty(() => {
          form = null;
          shown = null;
        })}>&larr; All mindsets</button
    >
  {:else}
    <div class="mt-6 space-y-8">
      <section>
        <div class="text-xs font-semibold tracking-wide text-brand/70 uppercase">Yours</div>
        {#if mine.length === 0}
          <p class="mt-2 text-sm text-brand-light" data-testid="mine-empty">None yet. Tune a built-in mindset below, or build one from scratch.</p>
        {/if}
        <ul class="mt-2 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {#each mine as m (m.slug)}
            <li class="rounded-xl border border-prompt-border bg-prompt p-3" data-testid="mine-{m.slug}">
              <div class="flex items-center justify-between gap-2">
                <button type="button" class="text-left text-sm font-semibold hover:underline" onclick={() => unlessDirty(() => void show(m.slug))}>
                  {m.slug}
                </button>
                {#if m.is_default}<span class="rounded-full bg-sage px-2 py-0.5 text-[10px] font-medium">default</span>{/if}
              </div>
              <div class="text-xs text-brand-light">
                {m.from ? 'tuned from ' + castName(m.from) : 'from scratch'} · {m.created_at.slice(0, 10)}
              </div>
              {#if confirming === m.slug}
                <div class="mt-2 flex items-center gap-2 text-xs">
                  <span>Delete it?</span>
                  <button
                    type="button"
                    class="rounded bg-terracotta-ink px-2 py-1 font-semibold text-white"
                    data-testid="confirm-delete-{m.slug}"
                    disabled={busy}
                    onclick={() => remove(m.slug)}>Delete</button
                  >
                  <button type="button" class="rounded border border-prompt-border px-2 py-1" disabled={busy} onclick={() => (confirming = null)}
                    >Keep</button
                  >
                </div>
              {:else}
                <div class="mt-2 flex gap-3">
                  <button
                    type="button"
                    class="text-xs text-terracotta-ink hover:underline"
                    data-testid="delete-{m.slug}"
                    onclick={() => (confirming = m.slug)}>Delete</button
                  >
                </div>
              {/if}
            </li>
          {/each}
        </ul>
        {#if skipped.length}
          <p class="mt-2 text-xs text-terracotta-ink" data-testid="mindsets-skipped">
            Not used: {skipped.map((u) => `${u.file} (${u.problem})`).join(', ')}
          </p>
        {/if}
      </section>

      <section>
        <div class="text-xs font-semibold tracking-wide text-brand/70 uppercase">Built in</div>
        <ul class="mt-2 grid gap-5 sm:grid-cols-2 xl:grid-cols-3" data-testid="cast-list">
          {#each cast as c (c.id)}
            {@const example = exampleFor(c.id)}
            <li class="flex flex-col rounded-xl border border-prompt-border bg-prompt p-4" data-testid="cast-card-{c.id}">
              {#if example}
                {#key example.id}<MindsetImages teaser={example} />{/key}
              {/if}
              <button
                type="button"
                class="mt-3 self-start text-left text-base font-bold hover:underline"
                data-testid="view-{c.id}"
                onclick={() => void viewBuiltIn(c.id)}>{c.name}</button
              >
              <p class="mt-0.5 text-sm text-brand-light">{shortLine(c.line)}</p>
              <!-- Each card's details scroll inside the card, so the gallery keeps an even rhythm. -->
              <div class="mt-3 grid max-h-72 gap-2 overflow-y-auto overscroll-contain pr-1" data-testid="cast-facets-{c.id}">
                {#if castRows[c.id] === undefined}
                  <p class="text-xs text-brand-light">Loading...</p>
                {/if}
                {#each castRows[c.id] ?? [] as r (r.key)}
                  <div class="rounded-lg border border-prompt-border bg-cream p-2.5">
                    <div class="text-[11px] font-semibold tracking-wide text-brand/70 uppercase">{r.title}</div>
                    {#if r.items}
                      <ul class="mt-0.5 space-y-0.5 text-sm font-semibold">
                        {#each r.items as item, i (i)}<li>{item}</li>{/each}
                      </ul>
                    {:else}
                      <div class="text-sm font-semibold">{r.value}</div>
                    {/if}
                    {#if r.note}<div class="mt-0.5 text-xs text-brand-light">{r.note}</div>{/if}
                  </div>
                {/each}
              </div>
              <div class="mt-auto pt-3">
                <button
                  type="button"
                  disabled={busy || mine.length >= maxMindsets}
                  data-testid="tune-{c.id}"
                  class="rounded-lg border border-prompt-border bg-cream px-3 py-1 text-xs font-semibold hover:bg-sage disabled:opacity-50"
                  onclick={() => void tune(c.id)}>Tune it</button
                >
              </div>
            </li>
          {/each}
        </ul>
      </section>
    </div>
  {/if}

  {#if form || shown}
    <div class="mt-3 max-w-4xl">
      {#if form}
        <section class="rounded-xl border border-prompt-border bg-prompt p-5" data-testid="builder">
          <h2 class="text-lg font-bold">
            {form.from ? 'Tune ' + castName(form.from) : 'Build your own'}
          </h2>
          {#if form.from}
            <p class="mt-1 text-xs text-brand-light">
              Anything you leave as it is stays as {castName(form.from)} has it.
            </p>
          {/if}

          <label class="mt-4 block text-sm font-medium" for="mindset-name">Name</label>
          <input
            id="mindset-name"
            data-testid="builder-name"
            bind:value={form.name}
            placeholder="For example: Golden hour streets"
            maxlength="60"
            class="mt-1 w-full rounded-lg border border-prompt-border bg-white px-3 py-2 text-sm"
          />
          {#if form.name.trim() && mindsetSlug(form.name) && mindsetSlug(form.name) !== form.name.trim()}
            <p class="mt-1 text-xs text-brand-light" data-testid="builder-slug">Saved as {mindsetSlug(form.name)}</p>
          {/if}

          {#each questions as q (q.key)}
            <div class="mt-5" data-testid="q-{q.key}">
              <div class="text-sm font-medium">
                {q.ask}{#if q.optional}<span class="ml-1 text-xs text-brand-light">(optional)</span>{/if}
              </div>
              {#if q.kind === 'words'}
                <textarea
                  rows="2"
                  maxlength={q.max}
                  bind:value={form.answers[q.key] as string}
                  class="mt-1 w-full rounded-lg border border-prompt-border bg-white px-3 py-2 text-sm"
                ></textarea>
                <div class="text-right text-xs text-brand-light">
                  {String(form.answers[q.key] ?? '').length} / {q.max}
                </div>
              {:else if q.kind === 'many'}
                {@const picked = (form.answers[q.key] ?? []) as string[]}
                <div class="mt-1 text-xs text-brand-light">
                  Up to {q.max}; the first is where it starts. Picked {picked.length}.
                </div>
                <div class="mt-2 flex max-h-56 flex-wrap gap-2 overflow-y-auto">
                  {#each q.options ?? [] as o (o.value)}
                    <button
                      type="button"
                      title={o.label}
                      data-testid="opt-{q.key}-{o.value}"
                      aria-pressed={picked.includes(o.value)}
                      class={chip(picked.includes(o.value))}
                      onclick={() => (form!.answers[q.key] = toggleMany(picked, o.value, q.max))}
                    >
                      {optionName(o)}
                    </button>
                  {/each}
                </div>
              {:else if (q.options ?? []).length <= 4}
                <div class="mt-2 flex flex-wrap gap-2">
                  {#if form.from}
                    <button
                      type="button"
                      data-testid="opt-{q.key}-keep"
                      aria-pressed={form.answers[q.key] === ''}
                      class={chip(form.answers[q.key] === '')}
                      onclick={() => (form!.answers[q.key] = '')}>Keep as is</button
                    >
                  {/if}
                  {#each q.options ?? [] as o (o.value)}
                    <button
                      type="button"
                      data-testid="opt-{q.key}-{o.value}"
                      title={o.label}
                      aria-pressed={form.answers[q.key] === o.value}
                      class={chip(form.answers[q.key] === o.value)}
                      onclick={() => (form!.answers[q.key] = o.value)}
                    >
                      {chipLabel(o)}
                    </button>
                  {/each}
                </div>
                {@const chosen = (q.options ?? []).find((o) => o.value === form!.answers[q.key])}
                {#if chosen && chosen.label !== chipLabel(chosen)}
                  <div class="mt-2 text-xs text-brand-light" data-testid="hint-{q.key}">{chosen.label}</div>
                {/if}
              {:else}
                <select
                  bind:value={form.answers[q.key] as string}
                  data-testid="sel-{q.key}"
                  class="mt-1 w-full rounded-lg border border-prompt-border bg-white px-3 py-2 text-sm"
                >
                  <option value="">{form.from ? 'Keep as is' : 'Choose...'}</option>
                  {#each q.options ?? [] as o (o.value)}
                    <option value={o.value}>{o.label}</option>
                  {/each}
                </select>
              {/if}
            </div>
          {/each}

          <label class="mt-5 flex items-center gap-2 text-sm">
            <input type="checkbox" bind:checked={form.isDefault} data-testid="builder-default" />
            Use it for an open-ended request (my default)
          </label>

          {#if problems.length}
            <ul class="mt-4 list-disc pl-5 text-sm text-terracotta-ink" data-testid="builder-problems">
              {#each problems as p (p)}<li>{p}</li>{/each}
            </ul>
          {/if}

          {#if replacing}
            <div class="mt-4 rounded-lg border border-ochre bg-cream p-3 text-sm" data-testid="builder-replace">
              <p>You already have a mindset called "{replacing}". Saving replaces it.</p>
              <div class="mt-2 flex gap-2">
                <button
                  type="button"
                  data-testid="builder-replace-yes"
                  disabled={busy}
                  onclick={() => save(true)}
                  class="rounded-lg bg-terracotta-ink px-3 py-1.5 text-xs font-semibold text-white">Replace it</button
                >
                <button
                  type="button"
                  data-testid="builder-replace-no"
                  onclick={() => (replacing = null)}
                  class="rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-xs font-semibold">Keep the old one</button
                >
              </div>
            </div>
          {/if}

          <div class="mt-5 flex gap-3">
            <button
              type="button"
              onclick={() => save()}
              disabled={busy}
              data-testid="builder-save"
              class="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light disabled:opacity-50"
            >
              {busy ? 'Saving...' : 'Save'}
            </button>
            <button
              type="button"
              data-testid="builder-cancel"
              onclick={() => unlessDirty(() => (form = null))}
              class="rounded-lg border border-prompt-border bg-cream px-4 py-2 text-sm font-semibold hover:bg-sage"
              >Cancel</button
            >
          </div>
          {#if unsaved.asking}{@render discardQuestion()}{/if}
        </section>
      {:else if shown}
        {#if shownExample}
          {#key shownExample.id}
            <div class="mb-3" data-testid="card-example"><MindsetImages teaser={shownExample} /></div>
          {/key}
        {/if}
        <MindsetCard
          name={shown.name}
          kind={shown.kind}
          line={shown.line}
          isDefault={shown.isDefault}
          rows={shown.rows}
          words={shown.words}
          method={shown.method}
        />
        {#if shown.builtIn}
          <button
            type="button"
            disabled={busy || mine.length >= maxMindsets}
            data-testid="card-tune"
            class="mt-3 rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light disabled:opacity-50"
            onclick={() => void tune(shown!.builtIn!)}>Tune it</button
          >
        {/if}
      {/if}
    </div>
  {/if}
{/if}
