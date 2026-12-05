import { errorText } from './errors';
import { installOutcome, useDesktop, type ClientReport } from './cli';

/** The "Use Editmamei Desktop" run, kept outside the Setup screen so it carries on (and its result stays) when you leave and come back. */
class SetupRun {
  /** The label of the run in progress ('' when none): an app's name, or 'all'. */
  busy = $state('');
  result = $state<{ outcome: 'ok' | 'partial' | 'failed'; text: string } | null>(null);

  async run(ids: ClientReport['id'][], label: string): Promise<void> {
    if (this.busy) return;
    this.busy = label;
    this.result = null;
    try {
      const out = await useDesktop(ids);
      this.result = {
        outcome: installOutcome(out),
        text: (out.stdout + (out.stderr ? '\n' + out.stderr : '')).trim()
      };
    } catch (e) {
      this.result = { outcome: 'failed', text: errorText(e) };
    } finally {
      this.busy = '';
    }
  }
}

export const setupRun = new SetupRun();
