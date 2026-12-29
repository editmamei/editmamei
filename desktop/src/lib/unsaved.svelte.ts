/** Work that is not saved, and the step someone took that would throw it away: it waits until they say. */
export class Unsaved {
  private step = $state.raw<(() => void) | null>(null);

  /** A step waits, so the question has to be on the page: nothing else goes on until it is answered. */
  get asking(): boolean {
    return this.step !== null;
  }

  /** Runs `step`, or holds it when there is unsaved work. */
  before(dirty: boolean, step: () => void): void {
    if (dirty) this.step = step;
    else step();
  }

  keep(): void {
    this.step = null;
  }

  /** The work was discarded or saved: the step that waited goes on. */
  go(): void {
    const step = this.step;
    this.step = null;
    step?.();
  }
}
