<script lang="ts">
  import { onMount } from 'svelte';
  import { engine } from '../lib/engine.svelte';
  import { nav } from '../lib/nav.svelte';
  import { engineErrorSentence } from '../lib/guidance';
  import MindsetCard from '../lib/MindsetCard.svelte';
  import {
    castFrom,
    facetRows,
    formProblems,
    newForm,
    optionName,
    chipLabel,
    saveArgs,
    toggleMany,
    withBaseAnswers,
    wordRows,
    type BuilderQuestion,
    type CardRow,
    type Form
  } from '../lib/mindsets';
  import {
    exportMindsetFile,
    importDecision,
    importMindsetFile,
    importPlan,
    saveKeysFromSchema,
    type ImportPlan
  } from '../lib/mindset-file';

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

  const tool = $derived(
    engine.hasTool('ps_my_mindset') ? 'ps_my_mindset' : engine.hasTool('gimp_my_mindset') ? 'gimp_my_mindset' : null
  );

  let loading = $state(true);
  let error = $state('');
  let questions = $state<BuilderQuestion[]>([]);
  let maxMindsets = $state(10);
  let mine = $state<Mine[]>([]);
  let unreadable = $state<string[]>([]);
  let form = $state<Form | null>(null);
  let base = $state<Record<string, unknown> | undefined>(undefined);
  let problems = $state<string[]>([]);
  let busy = $state(false);
  let shown = $state<Shown | null>(null);
  let confirming = $state<string | null>(null);
  let notice = $state('');
  /** The name of a saved mindset the form would overwrite, while the user is asked. */
  let replacing = $state<string | null>(null);
  /** An imported mindset whose name is taken, while the user is asked. */
  let importing = $state<Extract<ImportPlan, { slug: string }> | null>(null);

  /** The form as it was when it opened, to tell whether the person changed anything. */
  let formStart = '';
  /** What the person asked for while a form with changes was open: it runs if they agree to discard. */
  let pendingDiscard = $state<(() => void) | null>(null);
  const dirty = $derived(form !== null && JSON.stringify($state.snapshot(form)) !== formStart);

  function openForm(next: Form) {
    form = next;
    formStart = JSON.stringify($state.snapshot(next));
  }

  /** Runs `action`, after asking first when it would throw away an unsaved form. */
  function unlessDirty(action: () => void) {
    if (dirty) pendingDiscard = action;
    else action();
  }

  function discardNow() {
    const action = pendingDiscard;
    pendingDiscard = null;
    form = null;
    action?.();
  }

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
    unreadable = (out.data?.unreadable ?? []) as string[];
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
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      loading = false;
    }
  }

  onMount(() => void load());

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
      error = e instanceof Error ? e.message : String(e);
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
      error = e instanceof Error ? e.message : String(e);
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
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }

  async function save(confirmed = false) {
    if (!form) return;
    problems = formProblems(form, questions);
    if (problems.length) return;
    const slug0 = form.name.trim().toLowerCase();
    if (!confirmed && mine.some((m) => m.slug === slug0)) {
      replacing = slug0;
      return;
    }
    replacing = null;
    busy = true;
    error = '';
    try {
      const out = await call(saveArgs(form, questions, base));
      const slug = String(out.data?.saved ?? form.name.trim().toLowerCase());
      notice = out.data?.replaced ? `Replaced "${slug}".` : `Saved "${slug}".`;
      form = null;
      await loadList();
      await show(slug);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }

  async function exportOne(slug: string) {
    notice = '';
    error = '';
    busy = true;
    try {
      const out = await call({ op: 'show', name: slug });
      const path = await exportMindsetFile(slug, out.data?.spec);
      if (path) notice = `Exported "${slug}" to ${path}.`;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }

  async function importOne() {
    notice = '';
    error = '';
    importing = null;
    busy = true;
    try {
      const text = await importMindsetFile();
      if (text === null) return;
      const plan = importPlan(text, saveKeysFromSchema(engine.tools.find((t) => t.name === tool)?.inputSchema));
      if ('problem' in plan) {
        error = plan.problem;
        return;
      }
      // A mindset is never replaced without asking.
      const next = importDecision(plan.slug, mine, maxMindsets);
      if (next === 'ask') {
        importing = plan;
        return;
      }
      if (next === 'full') {
        error = `You already have ${maxMindsets} mindsets, the most Editmamei keeps. Delete one to import another.`;
        return;
      }
      await saveImported(plan);
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
    }
  }

  async function saveImported(plan: Extract<ImportPlan, { slug: string }>) {
    importing = null;
    busy = true;
    error = '';
    try {
      const out = await call(plan.args);
      const slug = String(out.data?.saved ?? plan.slug);
      form = null;
      await loadList();
      await show(slug);
      notice = out.data?.replaced ? `Imported "${slug}" and replaced the one you had.` : `Imported "${slug}".`;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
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
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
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

<div class="flex items-center justify-between">
  <h1 class="text-3xl font-bold tracking-tight">Mindsets</h1>
  {#if tool && !form}
    <div class="flex gap-2">
      <button
        type="button"
        onclick={importOne}
        disabled={busy || loading || mine.length >= maxMindsets}
        title={mine.length >= maxMindsets ? `You already have ${maxMindsets} mindsets, the most Editmamei keeps.` : ''}
        data-testid="import-mindset"
        class="rounded-lg border border-prompt-border bg-cream px-4 py-2 text-sm font-semibold hover:bg-sage disabled:opacity-50"
      >
        Import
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
  An editing style that is yours: pick how it looks, crops and finishes, or tune one of the built-in mindsets.
  It stays on this computer.
</p>

{#if loading}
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
        onclick={() => (nav.current = 'license')}
        class="mt-3 rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-accent hover:bg-brand-light"
      >
        Go to License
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
      You have {maxMindsets} mindsets, the most Editmamei keeps. Delete one to import or build another.
    </p>
  {/if}
  {#if importing}
    <div class="mt-4 rounded-lg border border-ochre bg-cream p-3 text-sm" data-testid="import-replace">
      <p>You already have a mindset called "{importing.slug}". Importing replaces it.</p>
      <div class="mt-2 flex gap-2">
        <button
          type="button"
          data-testid="import-replace-yes"
          disabled={busy}
          onclick={() => saveImported(importing!)}
          class="rounded-lg bg-terracotta-ink px-3 py-1.5 text-xs font-semibold text-white">Replace it</button
        >
        <button
          type="button"
          data-testid="import-replace-no"
          onclick={() => (importing = null)}
          class="rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-xs font-semibold"
          >Keep the old one</button
        >
      </div>
    </div>
  {/if}

  <div class="mt-6 grid gap-6 lg:grid-cols-[18rem_1fr]">
    <div class="space-y-6">
      <section>
        <div class="text-xs font-semibold tracking-wide text-terracotta-ink uppercase">Yours</div>
        {#if mine.length === 0}
          <p class="mt-2 text-sm text-brand-light" data-testid="mine-empty">None yet.</p>
        {/if}
        <ul class="mt-2 space-y-2">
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
                    class="text-xs font-medium hover:underline"
                    data-testid="export-{m.slug}"
                    disabled={busy}
                    onclick={() => exportOne(m.slug)}>Export</button
                  >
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
        {#if unreadable.length}
          <p class="mt-2 text-xs text-terracotta-ink">Not usable: {unreadable.join(', ')}</p>
        {/if}
      </section>

      <section>
        <div class="text-xs font-semibold tracking-wide text-terracotta-ink uppercase">Built in</div>
        <ul class="mt-2 space-y-2" data-testid="cast-list">
          {#each cast as c (c.id)}
            <li class="rounded-xl border border-prompt-border bg-prompt p-3">
              <button
                type="button"
                class="text-left text-sm font-semibold hover:underline"
                data-testid="view-{c.id}"
                onclick={() => unlessDirty(() => void viewBuiltIn(c.id))}>{c.name}</button
              >
              <div class="text-xs text-brand-light">{c.line}</div>
              <button
                type="button"
                disabled={busy || mine.length >= maxMindsets}
                data-testid="tune-{c.id}"
                class="mt-2 rounded-lg border border-prompt-border bg-cream px-3 py-1 text-xs font-semibold hover:bg-sage disabled:opacity-50"
                onclick={() => unlessDirty(() => void tune(c.id))}>Tune it</button
              >
            </li>
          {/each}
        </ul>
      </section>
    </div>

    <div>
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
            placeholder="street-light"
            maxlength="40"
            class="mt-1 w-full rounded-lg border border-prompt-border bg-white px-3 py-2 text-sm"
          />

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
          {#if pendingDiscard}
            <div class="mt-4 rounded-lg border border-ochre bg-cream p-3 text-sm" data-testid="builder-discard">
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
                  onclick={() => (pendingDiscard = null)}
                  class="rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-xs font-semibold">Keep editing</button
                >
              </div>
            </div>
          {/if}
        </section>
      {:else if shown}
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
      {:else}
        <p class="text-sm text-brand-light">
          Open any mindset to read it, tune a built-in one, or build one from scratch.
        </p>
      {/if}
    </div>
  </div>
{/if}
