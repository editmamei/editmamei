import { engine } from './engine.svelte';
import { getLicense, type LicenseReport } from './cli';
import { deriveEdition, proToolsPresent, type Edition } from './edition';
import { proToolsLocked } from './tool-names';

/** The plan, used by every screen: one store. Free until the engine says otherwise; unknown while it starts. */
class EditionStore {
  license = $state<LicenseReport | null>(null);

  /** The engine has not finished starting, so the plan is not known yet. */
  get checking(): boolean {
    return engine.status === 'idle' || engine.status === 'starting';
  }

  /** The running engine has Pro tools that do their work. */
  get toolsLoaded(): boolean {
    return proToolsPresent(engine.toolNames) && !proToolsLocked(engine.tools);
  }

  get value(): Edition {
    if (!this.toolsLoaded) return 'free';
    return deriveEdition(engine.toolNames, this.license);
  }

  /** The license works, and the running engine has no Pro tools. The tools stay as on Free, and no screen calls it that. */
  get notLoaded(): boolean {
    return !this.checking && this.license?.entitled === true && !this.toolsLoaded;
  }

  get isPro(): boolean {
    return this.value === 'pro';
  }

  get isFree(): boolean {
    return !this.checking && this.value === 'free';
  }

  /**
   * Reads the license status again (after the engine starts, and after a key is activated or removed). A read that fails
   * keeps the last answer: with none, the tools of a license that has run out would read as Pro.
   */
  async refresh(): Promise<void> {
    try {
      this.license = await getLicense();
    } catch {
      // The last answer stands.
    }
  }
}

export const edition = new EditionStore();
