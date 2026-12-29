<script lang="ts">
  // Settings for the engine's one verb surface over every editor: which editor a call goes to by default.
  import DefaultEditor from './DefaultEditor.svelte';
</script>

<section class="mt-6 rounded-xl border border-prompt-border bg-prompt" data-testid="settings-engine-two">
  <DefaultEditor
    label="Default editor"
    help="Which editor opens and edits a photo when nothing else says. Automatic uses the best one found. The same choice is on the pages of your team."
  />
</section>
