import { engine } from './engine.svelte';
import { getLicense, type LicenseReport } from './cli';
import { deriveEdition, type Edition } from './edition';

/** The plan, used by every screen: one store. Free until the engine says otherwise; unknown while it starts. */
class EditionStore {
  license = $state<LicenseReport | null>(null);

  /** The engine has not finished starting, so the plan is not known yet. */
  get checking(): boolean {
    return engine.status === 'idle' || engine.status === 'starting';
  }

  get value(): Edition {
    return deriveEdition(engine.toolNames, this.license);
  }

  get isPro(): boolean {
    return this.value === 'pro';
  }

  get isFree(): boolean {
    return !this.checking && this.value === 'free';
  }

  /** Reads the license status again (after the engine starts, and after a key is activated or removed). */
  async refresh(): Promise<void> {
    try {
      this.license = await getLicense();
    } catch {
      this.license = null;
    }
  }
}

export const edition = new EditionStore();
