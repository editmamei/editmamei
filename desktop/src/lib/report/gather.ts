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
import { buildDiagnostics, chatFacts, engineBundle, publicModelName, type AppFacts } from './report';

/** How long an answer from the engine may take. A report is often about an engine that hangs, and Send waits for this. */
const ENGINE_LIMIT = 10_000;

/** The answer, or null when it failed or did not come in time. */
async function inTime<T>(answer: Promise<T>): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), ENGINE_LIMIT)));
  try {
    return await Promise.race([answer.catch(() => null), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** The diagnostics, or null when they could not be put together at all. */
export async function gatherDiagnostics(): Promise<Record<string, unknown> | null> {
  try {
    return await collect();
  } catch {
    return null;
  }
}

async function collect(): Promise<Record<string, unknown>> {
  const [bundle, status, settings, unreadable, chatNow] = await Promise.all([
    inTime(engineBundle()),
    inTime(getStatus()),
    inTime(getSettings()),
    inTime(settingsUnreadable()),
    chatFacts(aiSettings, chat.savedTarget, chat.checking ? null : chat.choiceValid, publicModelName)
  ]);
  const facts: AppFacts = {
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
  };
  try {
    return buildDiagnostics(facts, bundle);
  } catch {
    // An engine that answers in a shape this app doesn't know: the log and the errors say the most then.
    return buildDiagnostics({ ...facts, status: null }, bundle);
  }
}
