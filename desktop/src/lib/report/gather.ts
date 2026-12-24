// Collects what a report's diagnostics hold, from the stores the screens use and the engine. A part that can't be read
// is left out rather than stopping the report: a broken set-up is when one is sent.
import { version } from '../../../package.json';
import { chat } from '../chat/chat.svelte';
import { aiSettings } from '../chat/settings.svelte';
import { getSettings, getStatus, settingsUnreadable } from '../cli';
import { proToolsPresent } from '../edition';
import { edition } from '../edition.svelte';
import { engine } from '../engine.svelte';
import { nav } from '../nav.svelte';
import { recentErrors } from './app-errors';
import { buildDiagnostics, chatFacts, engineBundle, publicModelName } from './report';

/** The diagnostics, or null when they could not be put together at all (an engine that answers in a shape this app doesn't know). */
export async function gatherDiagnostics(): Promise<Record<string, unknown> | null> {
  try {
    return await collect();
  } catch {
    return null;
  }
}

async function collect(): Promise<Record<string, unknown>> {
  const [bundle, status, settings, unreadable, chatNow] = await Promise.all([
    engineBundle(),
    getStatus().catch(() => null),
    getSettings().catch(() => null),
    settingsUnreadable().catch(() => null),
    chatFacts(aiSettings, chat.savedTarget, chat.checking ? null : chat.choiceValid, publicModelName)
  ]);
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
      plan: {
        shown: edition.checking ? 'unknown' : edition.value,
        pro_tools_listed: engine.status === 'ready' ? proToolsPresent(engine.toolNames) : null
      },
      // Not known to be readable: the engine's answer may be its stand-ins, so none is given.
      settings: unreadable ? 'unreadable' : unreadable === false ? settings : null,
      chat: chatNow,
      status,
      log: [...engine.logs],
      errors: recentErrors()
    },
    bundle
  );
}
