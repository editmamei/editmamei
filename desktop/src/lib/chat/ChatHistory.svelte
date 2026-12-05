<script lang="ts">
  import { errorText } from '../errors';
  import { openSettings } from '../nav.svelte';
  import { chat } from './chat.svelte';
  import { relativeDate, type SavedChat } from './history';
  import { chatDelete, chatsDeleteAll, chatsList, historyPrefs } from './history.svelte';

  let open = $state(false);
  let chats = $state.raw<SavedChat[]>([]);
  let loaded = $state(false);
  let error = $state('');
  let confirmAll = $state(false);
  /** The chat whose Delete was clicked once: a second click on "Delete" removes it. */
  let confirmId = $state<string | null>(null);
  let toggleButton = $state<HTMLButtonElement>();
  let now = $state(Math.floor(Date.now() / 1000));

  async function refresh() {
    try {
      chats = await chatsList();
      error = '';
    } catch (e) {
      error = errorText(e);
    }
    loaded = true;
    now = Math.floor(Date.now() / 1000);
  }

  // Read the list when the drawer opens and after each save.
  $effect(() => {
    void chat.savedTick;
    if (open) void refresh();
  });

  /** Which edge of the button the drawer hangs from: it opens toward the side with room, so it never slides under the sidebar. */
  let alignLeft = $state(false);
  const DRAWER_WIDTH = 320;

  function place() {
    const b = toggleButton?.getBoundingClientRect();
    const pane = toggleButton?.closest('main')?.getBoundingClientRect();
    if (!b) return;
    const left = pane?.left ?? 0;
    const right = pane?.right ?? window.innerWidth;
    // Right-aligned reaches left to b.right - width; prefer it, and switch only when that would leave the pane.
    alignLeft = b.right - DRAWER_WIDTH < left && b.left + DRAWER_WIDTH <= right;
  }

  function toggle() {
    if (!open) place();
    open = !open;
    confirmAll = false;
    confirmId = null;
  }

  /** Escape backs out one step: a pending confirm first, then the drawer itself. */
  function onKey(e: KeyboardEvent) {
    if (!open || e.key !== 'Escape') return;
    e.preventDefault();
    if (confirmId || confirmAll) {
      confirmId = null;
      confirmAll = false;
      return;
    }
    open = false;
    toggleButton?.focus();
  }

  async function openChat(id: string) {
    if (chat.busy) return;
    try {
      await chat.openSaved(id);
      error = '';
      open = false;
    } catch (e) {
      error = errorText(e);
    }
  }

  async function remove(id: string) {
    confirmId = null;
    // Stop saving it first, so a save waiting to run cannot write it back.
    chat.detachHistory(id);
    try {
      await chatDelete(id);
    } catch (e) {
      error = errorText(e);
    }
    await refresh();
  }

  async function removeAll() {
    chat.detachHistory();
    try {
      await chatsDeleteAll();
      confirmAll = false;
    } catch (e) {
      error = errorText(e);
    }
    await refresh();
  }
</script>

<svelte:window onkeydown={onKey} onresize={() => open && place()} />

<div class="relative" data-testid="chat-history">
  <button
    type="button"
    bind:this={toggleButton}
    onclick={toggle}
    aria-expanded={open}
    data-testid="chat-history-toggle"
    class="rounded-lg border border-prompt-border bg-white px-3 py-1.5 text-xs font-semibold hover:bg-sage {open ? 'bg-sage' : ''}"
  >
    Chats
  </button>
  {#if open}
    <div
      class="absolute {alignLeft ? 'left-0' : 'right-0'} z-20 mt-2 w-80 max-w-[90vw] rounded-xl border border-prompt-border bg-prompt shadow-lg"
      data-testid="chat-history-panel"
    >
      <div class="max-h-72 overflow-y-auto">
        {#if !loaded}
          <p class="px-4 py-3 text-xs text-brand-light">Loading...</p>
        {:else if !chats.length}
          <p class="px-4 py-3 text-xs text-brand-light" data-testid="chat-history-empty">
            {historyPrefs.keep
              ? 'No saved chats yet. Chats are saved here after each reply.'
              : 'Saving chats is off, so none are saved. Turn it on in Settings, General.'}
          </p>
        {:else}
          {#if !historyPrefs.keep}
            <p class="border-b border-prompt-border px-4 py-2 text-xs text-brand-light" data-testid="chat-history-off">
              Saving chats is off: new chats are not saved.
            </p>
          {/if}
          <ul>
            {#each chats as c (c.id)}
              <li class="flex items-center gap-1 border-b border-prompt-border last:border-b-0 {c.id === chat.savedId ? 'bg-sage' : ''}" data-testid="chat-history-row">
                <button
                  type="button"
                  onclick={() => void openChat(c.id)}
                  disabled={chat.busy}
                  title={chat.busy ? 'Wait for the reply to finish, or stop it, to open another chat.' : 'Open this chat'}
                  class="min-w-0 flex-1 px-4 py-2 text-left hover:bg-sage disabled:opacity-50"
                >
                  <span class="block truncate text-sm font-semibold">{c.title}</span>
                  <span class="block text-[11px] text-brand-light">{relativeDate(c.updated, now)}</span>
                </button>
                {#if confirmId === c.id}
                  <button
                    type="button"
                    onclick={() => void remove(c.id)}
                    aria-label={`Yes, delete ${c.title}`}
                    data-testid="chat-history-delete-confirm"
                    class="rounded bg-terracotta-ink px-2 py-1 text-xs font-semibold text-white hover:brightness-95">Delete</button
                  >
                  <button
                    type="button"
                    onclick={() => (confirmId = null)}
                    data-testid="chat-history-delete-cancel"
                    class="mr-2 rounded px-2 py-1 text-xs text-brand-light hover:bg-white">Keep</button
                  >
                {:else}
                  <button
                    type="button"
                    onclick={() => ((confirmId = c.id), (confirmAll = false))}
                    aria-label={`Delete ${c.title}`}
                    title="Delete this chat"
                    data-testid="chat-history-delete"
                    class="mr-2 rounded px-2 py-1 text-xs text-brand-light hover:bg-white hover:text-terracotta-ink">Delete</button
                  >
                {/if}
              </li>
            {/each}
          </ul>
        {/if}
      </div>
      {#if error}<p class="border-t border-prompt-border px-4 py-2 text-xs text-terracotta-ink" data-testid="chat-history-error">{error}</p>{/if}
      <div class="flex flex-wrap items-center gap-2 border-t border-prompt-border px-4 py-2 text-xs">
        {#if confirmAll}
          <span class="text-brand-light"
            >{chats.length === 1 ? 'Delete the saved chat?' : `Delete all ${chats.length} saved chats?`}</span
          >
          <button type="button" onclick={() => void removeAll()} data-testid="chat-history-delete-all-confirm" class="rounded-lg bg-terracotta-ink px-2 py-1 font-semibold text-white hover:brightness-95">Delete all</button>
          <button type="button" onclick={() => (confirmAll = false)} class="rounded-lg border border-prompt-border bg-white px-2 py-1 font-semibold hover:bg-sage">Cancel</button>
        {:else}
          <button
            type="button"
            onclick={() => ((confirmAll = true), (confirmId = null))}
            disabled={!chats.length}
            data-testid="chat-history-delete-all"
            class="font-semibold text-brand-light underline hover:text-terracotta-ink disabled:opacity-40">Delete all</button
          >
          <button type="button" onclick={() => openSettings('general')} class="ml-auto text-brand-light underline hover:text-brand">Settings</button>
        {/if}
      </div>
    </div>
  {/if}
</div>
