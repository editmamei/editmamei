import { edition } from '../edition.svelte';
import { engine } from '../engine.svelte';
import { setup } from '../setup.svelte';
import type { TeamContext } from './team';

/** What the team can do here depends on the plan and the editor, as the app knows them now. */
export const teamContext = (): TeamContext => ({
  plan: engine.status === 'ready' ? edition.value : null,
  starting: edition.checking || setup.restarting,
  editor: setup.noEditor ? null : engine.editor,
  has: (tool) => engine.hasTool(tool)
});
