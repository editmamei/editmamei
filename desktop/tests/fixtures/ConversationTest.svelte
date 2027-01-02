<script lang="ts">
  // Renders Conversation with something under each tool card, as the app's panels go there, and a next step in each notice.
  import Conversation from '../../src/lib/chat/Conversation.svelte';
  import type { ChatMsg } from '../../src/lib/chat/types';

  let { messages, running = false }: { messages: ChatMsg[]; running?: boolean } = $props();
</script>

<Conversation {messages} {running}>
  {#snippet underTool(m)}<span data-testid="under-tool">{m.name}</span>{/snippet}
  {#snippet afterNotice(n, last)}<span data-testid="after-notice" data-last={last}>{n.text}</span>{/snippet}
</Conversation>
