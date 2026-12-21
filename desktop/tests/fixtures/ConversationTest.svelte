<script lang="ts">
  // Renders Conversation with something under each tool card, as the app's panels go there.
  import Conversation from '../../src/lib/chat/Conversation.svelte';
  import type { ChatMsg } from '../../src/lib/chat/types';

  let { messages }: { messages: ChatMsg[] } = $props();
</script>

<Conversation {messages}>
  {#snippet underTool(m)}<span data-testid="under-tool">{m.name}</span>{/snippet}
</Conversation>
