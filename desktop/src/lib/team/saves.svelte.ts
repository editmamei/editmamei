import type { TeamKey } from '../../../../src/core/team-settings';
import { engine } from '../engine.svelte';
import { errorText } from '../errors';
import { OWN_WORDS_RULE } from './settings';

/** The saves of one expert's page: which settings are being saved, and what went wrong with each. */
export class TeamSaves {
  busy = $state<Partial<Record<TeamKey, boolean>>>({});
  failed = $state<Partial<Record<TeamKey, string>>>({});

  /** Saves `value` (null: text the setting can't hold). False when it was not saved. */
  async save(key: TeamKey, value: string | null): Promise<boolean> {
    delete this.failed[key];
    if (value === null) {
      this.failed[key] = OWN_WORDS_RULE;
      return false;
    }
    this.busy[key] = true;
    try {
      await engine.setTeam(key, value);
      return true;
    } catch (e) {
      this.failed[key] = errorText(e);
      return false;
    } finally {
      delete this.busy[key];
    }
  }
}
