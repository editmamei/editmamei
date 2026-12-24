// Collects what a report's diagnostics hold, from the stores the screens use and the engine. A part that can't be read
// is left out rather than stopping the report: a broken set-up is when one is sent.
import { version } from '../../../package.json';
import { chat } from '../chat/chat.svelte';
import { aiSettings } from '../chat/settings.svelte';
import { getSettings, getStatus } from '../cli';
import { proToolsPresent } from '../edition';
import { edition } from '../edition.svelte';
import { engine } from '../engine.svelte';
import { nav } from '../nav.svelte';
import { recentErrors } from './app-errors';
import { buildDiagnostics, chatFacts, engineBundle } from './report';

export async function gatherDiagnostics(): Promise<Record<string, unknown>> {
  const [bundle, status, settings] = await Promise.all([engineBundle(), getStatus().catch(() => null), getSettings().catch(() => null)]);
  return buildDiagnostics(
    {
      version,
      screen: nav.current,
      engine: {
        status: engine.status,
        error: engine.error,
        server_version: engine.serverVersion,
        tool_count: engine.toolCount,
        editor: engine.editor,
        photoshop_found: engine.photoshopFound,
        panels: engine.panelsAvailable
      },
      plan: { shown: edition.checking ? 'unknown' : edition.value, pro_tools_listed: proToolsPresent(engine.toolNames) },
      settings,
      chat: chatFacts(aiSettings, chat.savedTarget, chat.choiceValid, chat.workMode),
      status,
      log: [...engine.logs],
      errors: recentErrors()
    },
    bundle
  );
}
