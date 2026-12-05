import { invoke } from '@tauri-apps/api/core';

/**
 * The note Home and Setup show while this copy runs from a place that goes away (a Mac disk image, or unmoved from
 * Downloads): the AI apps can't be pointed at it. Asked once per run; dismissed for the rest of the run.
 */
class AppLocationStore {
  note = $state<string | null>(null);
  dismissed = $state(false);
  private asked = false;

  get visible(): string | null {
    return this.dismissed ? null : this.note;
  }

  async load(ask: () => Promise<string | null> = () => invoke<string | null>('app_location_note')): Promise<void> {
    if (this.asked) return;
    this.asked = true;
    try {
      this.note = await ask();
    } catch {
      this.note = null;
    }
  }

  dismiss(): void {
    this.dismissed = true;
  }
}

export const appLocation = new AppLocationStore();
