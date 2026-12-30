// The set-up snapshot for the app's usage statistics, collected once the engine's start has an outcome.
// What it reads is what the Home and Settings screens already read; Rust decides what may be sent.
import { engine } from './engine.svelte';
import { accountModels } from './account-models.svelte';
import { chat } from './chat/chat.svelte';
import { aiSettings } from './chat/settings.svelte';
import { getLicense, getStatus, launcherPath } from './cli';
import { chatTarget, engineOutcome, launchInfo, sendLaunch } from './telemetry';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const orNull = async <T>(p: Promise<T>): Promise<T | null> => p.catch(() => null);

/** `outcome` is the engine's status when it settled, or `timed_out` when it was still starting after the grace period. */
export async function reportLaunch(outcome: 'ready' | 'error' | 'timed_out'): Promise<void> {
  const engineResult = outcome === 'timed_out' ? 'timed_out' : engineOutcome(outcome, engine.error);
  if (engineResult === 'ready') {
    // The first check of the editor (Home runs it right after the connect) has a few seconds to land.
    for (let i = 0; i < 20 && engine.ping === null; i++) await wait(250);
  }
  // The models the person has set up, as the chat settings know them (one refresh, never longer than a few seconds).
  await Promise.race([chat.refresh().then(() => accountModels.refresh()).catch(() => {}), wait(8_000)]);
  const [status, launcher, license] = await Promise.all([orNull(getStatus()), orNull(launcherPath()), orNull(getLicense())]);
  sendLaunch(
    launchInfo({
      engine: engineResult,
      engineMs: engine.startupMs ?? engine.readyMs,
      status,
      launcher: launcher ?? '',
      license: license?.activated ?? false,
      entries: chat.entries,
      providers: chat.providers,
      chat: chat.choiceValid ? chatTarget(aiSettings, chat.savedTarget) : null,
      approvals: aiSettings.approvals
    })
  );
}
