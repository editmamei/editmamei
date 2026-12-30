<script lang="ts">
  // The Photos page of the account, as a browser shows it, in a frame of the app. The page comes from the account's server, so it has
  // what the web page has. It holds no sign-in, no address and no path: it asks for everything by message (photos-door.ts).
  import { onMount, untrack } from 'svelte';
  import { getCurrentWebview } from '@tauri-apps/api/webview';
  import { connectLinkState as link } from './connect-state.svelte';
  import { errorCode, errorText } from './errors';
  import { libraryPage, pickPhotos, whenAdded } from './library';
  import { buildSrcdoc, PANEL_CSP } from './panel-host';
  import { PhotosDoor, type PhotosHost, type PhotosMode } from './photos-door';
  import { remote } from './remote-state.svelte';

  let { mode = 'manage', active = true, open, visit, pick, say }: {
    mode?: PhotosMode;
    /** It is on the screen, so what is dropped on the window is for it. */
    active?: boolean;
    say: PhotosHost['say'];
  } & Partial<Pick<PhotosHost, 'open' | 'visit' | 'pick'>> = $props();

  let frame: HTMLIFrameElement | undefined = $state();
  let html = $state.raw('');
  let error = $state('');
  let old = $state(false);
  /** The page is up. */
  let shown = $state(false);
  let dragging = $state(false);

  const nothing = async () => {};
  const door = new PhotosDoor(
    untrack(() => mode),
    {
      choose: pickPhotos,
      open: (id) => (open ?? nothing)(id),
      visit: (to) => (visit ?? nothing)(to),
      pick: (id) => (pick ?? nothing)(id),
      say: (sentence) => say(sentence),
      signedOut: () => void link.noteFailure()
    },
    // The frame has no origin that could be named. What is sent goes to this one window.
    (message, give = []) => frame?.contentWindow?.postMessage(message, '*', give)
  );

  async function load() {
    error = '';
    old = false;
    try {
      html = buildSrcdoc((await libraryPage()).html);
    } catch (e) {
      old = errorCode(e) === 'old_app';
      error = errorText(e);
    }
  }

  /** Has the page read again what it shows. */
  export function refresh(): void {
    if (html) door.tell('changed');
    else void load();
  }

  function hear(event: MessageEvent<unknown>) {
    // Only this page's own window. Anything else in the app, or another frame, is not it.
    if (!frame?.contentWindow || event.source !== frame.contentWindow) return;
    void door.hear(event.data).then(() => (shown = door.open));
  }

  onMount(() => {
    void load();
    return whenAdded(() => door.tell('changed'));
  });

  // The photo folder says when the account has changed.
  let seen: string | undefined;
  $effect(() => {
    const folder = remote.status?.photo_folder;
    const now = folder ? `${folder.rev} ${folder.stage}` : '';
    if (seen !== undefined && now !== seen) untrack(() => door.tell('changed'));
    seen = now;
  });

  onMount(() => {
    if (mode !== 'manage') return;
    let unlisten: (() => void) | undefined;
    let gone = false;
    const listening = (async () =>
      getCurrentWebview().onDragDropEvent((ev) => {
        const p = ev.payload;
        // A question or form of the app may lie over the page.
        const can = active && door.takesDrops && !document.querySelector('dialog[open]');
        if (p.type === 'enter' || p.type === 'over') dragging = can;
        else {
          dragging = false;
          if (p.type === 'drop' && can) door.dropped(p.paths);
        }
      }))();
    listening
      .then((u) => (gone ? u() : (unlisten = u)))
      .catch(() => {
        // No drop target outside the app window (tests); the page's button still works.
      });
    return () => {
      gone = true;
      unlisten?.();
    };
  });
</script>

<svelte:window onmessage={hear} />

<div class="relative min-h-96 flex-1" data-testid="photos-frame">
  {#if error}
    <div class="max-w-2xl rounded-xl border border-prompt-border bg-prompt p-5 text-sm" role="alert" data-testid="photos-error">
      <p>{error}{old ? ' You can still see your photos in your browser.' : ''}</p>
      {#if !old}
        <button type="button" data-testid="photos-again" onclick={() => void load()} class="mt-3 rounded-lg border border-prompt-border bg-cream px-4 py-2 text-sm font-semibold hover:bg-sage">Try again</button>
      {/if}
    </div>
  {:else}
    {#if !shown}<p class="text-sm text-brand-light" role="status">Loading your photos...</p>{/if}
    {#if html}
      <!-- No allow-same-origin: the page gets an origin of its own and can reach nothing of the app. Forms are for Enter in its
           dialogs; its policy keeps any from being sent. -->
      <iframe
        bind:this={frame}
        title="Your cloud photos"
        sandbox="allow-scripts allow-forms"
        {...{ csp: PANEL_CSP }}
        srcdoc={html}
        class="absolute inset-0 h-full w-full rounded-lg {dragging ? 'ring-2 ring-ochre' : ''} {shown ? '' : 'opacity-0'}"
        data-testid="photos-page"
      ></iframe>
    {/if}
  {/if}
</div>
