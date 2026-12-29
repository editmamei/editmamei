<script lang="ts">
  // What a person sets on one expert's page. A choice is saved as it is made, and the engine reads it at its next call.
  import type { TeamKey } from '../../../../src/core/team-settings';
  import type { DefaultEditorSetting } from '../cli';
  import { isMissing } from '../default-editor';
  import { editorChoices } from '../editor-choices.svelte';
  import { engine } from '../engine.svelte';
  import { errorText } from '../errors';
  import DefaultEditor from '../settings/DefaultEditor.svelte';
  import EditorRow from '../settings/EditorRow.svelte';
  import { teamContext } from './context.svelte';
  import { orderLine, OWN_WORDS_RULE, picksFirst, settingsOf, writtenValue, type TeamSetting } from './settings';
  import { expertOf, type ExpertId } from './team';

  let {
    id,
    mindsets = []
  }: {
    id: ExpertId;
    /** The mindsets the Director can try first. */
    mindsets?: readonly { id: string; name: string; isDefault?: boolean }[];
  } = $props();

  const context = $derived({ ...teamContext(), team: engine.team, followed: engine.teamFollowed });
  const settings = $derived(settingsOf(id, context));
  const known = $derived(engine.status === 'ready' && engine.verbSurface);

  const showEditor = $derived(known && expertOf(id).usesEditor === true && context.editor !== null);
  const design = $derived(engine.team?.design_editor ?? 'auto');
  const designChoices = $derived(editorChoices(design).map((o) => (o.value === 'auto' ? { ...o, label: 'Same as photos' } : o)));
  // With one editor there is nothing to choose.
  const showDesignEditor = $derived(showEditor && id === 'designer' && engine.team !== null && (designChoices.length > 2 || design !== 'auto'));

  const first = $derived(engine.team?.mindset ?? 'auto');
  const showFirst = $derived(id === 'director' && picksFirst(context) && mindsets.length > 0);
  const firstGone = $derived(first !== 'auto' && !mindsets.some((m) => m.id === first));
  const marked = $derived(first === 'auto' ? mindsets.find((m) => m.isDefault) : undefined);

  const any = $derived(settings.length > 0 || showEditor || showFirst);
  const setsTeam = $derived(settings.length > 0 || showDesignEditor || showFirst);

  let busy = $state<TeamKey | null>(null);
  let failed = $state<{ key: TeamKey; text: string } | null>(null);

  const saved = (key: TeamKey): string => engine.team?.[key] ?? '';

  async function save(key: TeamKey, field: HTMLSelectElement | HTMLInputElement, value: string | null) {
    failed = null;
    if (value === null) {
      failed = { key, text: OWN_WORDS_RULE };
      return;
    }
    busy = key;
    try {
      await engine.setTeam(key, value);
      if (field instanceof HTMLInputElement) field.value = saved(key);
    } catch (e) {
      failed = { key, text: errorText(e) };
      // What someone wrote stays, to be put right; a choice goes back to the one that counts.
      if (field instanceof HTMLSelectElement) field.value = saved(key) || 'auto';
    }
    busy = null;
  }
</script>

{#snippet choice(key: TeamKey, label: string, help: string, value: string, options: readonly (readonly [string, string])[])}
  <div class="flex items-center justify-between gap-4">
    <div>
      <div class="text-sm font-semibold">{label}</div>
      <div class="text-xs text-brand-light">{help}</div>
    </div>
    <select
      aria-label={label}
      data-testid="team-{key}"
      {value}
      disabled={busy === key}
      onchange={(e) => save(key, e.currentTarget, e.currentTarget.value)}
      class="max-w-64 rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-sm"
    >
      {#each options as [v, text] (v)}<option value={v}>{text}</option>{/each}
    </select>
  </div>
{/snippet}

{#snippet written(s: TeamSetting)}
  <label class="flex items-center justify-between gap-4">
    <span>
      <span class="block text-sm font-semibold">{s.label}</span>
      <span class="block text-xs text-brand-light">{s.help}</span>
    </span>
    <input
      type="text"
      data-testid="team-{s.key}"
      value={saved(s.key)}
      placeholder={s.example ? `For example: ${s.example}` : ''}
      maxlength="80"
      disabled={busy === s.key}
      onchange={(e) => save(s.key, e.currentTarget, writtenValue(s.key, e.currentTarget.value))}
      class="w-64 rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-sm"
    />
  </label>
{/snippet}

{#snippet problem(key: TeamKey)}
  {#if failed?.key === key}<p class="mt-2 text-sm text-terracotta-ink" role="alert">{failed.text}</p>{/if}
{/snippet}

{#if any}
  <section class="rounded-xl border border-prompt-border bg-prompt" aria-labelledby="team-settings" data-testid="team-settings">
    <div class="px-5 pt-5 pb-1">
      <h2 id="team-settings" class="text-base font-bold tracking-tight">How you want it</h2>
      {#if setsTeam}
        <p class="mt-1 text-xs text-brand-light" data-testid="team-order">
          {orderLine(id, context.plan)} It counts in the chat here and in the AI apps on this computer.
        </p>
      {/if}
    </div>
    <div class="divide-y divide-prompt-border">
      {#if showEditor}
        <DefaultEditor
          label="Photo editor"
          help="Where a photo opens when you name no editor. The whole team uses it, and a photo that is open stays where it is."
        />
      {/if}
      {#if showDesignEditor}
        <EditorRow
          label="Editor for new designs"
          help="Where a new page starts when you name no editor."
          options={designChoices}
          value={design}
          testid="team-design_editor"
          missing={isMissing(designChoices, design as DefaultEditorSetting) ? 'It is not on this computer now, so new designs start in another editor.' : ''}
          save={(v) => engine.setTeam('design_editor', v)}
        />
      {/if}
      {#if showFirst}
        <div class="px-5 py-4">
          {@render choice('mindset', 'The mindset it tries first', 'When your words leave the look open.', first, [
            ['auto', 'The one that fits'],
            ...mindsets.map((m) => [m.id, m.name] as const),
            ...(firstGone ? [[first, `${first.replace(/^mine-/, '')} (not found)`] as const] : [])
          ])}
          {#if marked}
            <p class="mt-2 text-xs text-brand-light" data-testid="team-marked">
              Your default mindset, "{marked.name}", is offered to your AI apps first.
            </p>
          {/if}
          {@render problem('mindset')}
        </div>
      {/if}
      {#each settings as s (s.key)}
        <div class="px-5 py-4">
          {#if s.options}
            {@render choice(s.key, s.label, s.help, saved(s.key) || 'auto', [['auto', s.auto], ...s.options])}
          {:else}
            {@render written(s)}
          {/if}
          {@render problem(s.key)}
        </div>
      {/each}
    </div>
  </section>
{/if}
