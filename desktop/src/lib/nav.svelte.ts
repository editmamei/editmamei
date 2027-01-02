import type { ScreenId, SettingsSection } from './nav';
import type { ExpertId } from './team/team';

/** Which screen is showing, which section of Settings, and whose page is open on Home. A module-level rune so the argv handoff and every link can switch them. */
class Nav {
  #current = $state<ScreenId>('home');
  section = $state<SettingsSection>('apps');
  expert = $state<ExpertId | null>(null);
  /** The chat has been shown since the app started. From then on it stays, out of sight on the other screens (App.svelte). */
  chatOpened = $state(false);

  get current(): ScreenId {
    return this.#current;
  }
  set current(id: ScreenId) {
    this.#current = id;
    if (id === 'chat') this.chatOpened = true;
  }
}
export const nav = new Nav();

let guard: ((go: () => void) => void) | null = null;

/**
 * Has a page with unsaved work asked before it is left: it gets the step the person took, and runs it when they agree.
 * Give null when the page goes.
 */
export function guardLeaving(ask: ((go: () => void) => void) | null): void {
  guard = ask;
}

/** Runs `go`, or hands it to the page that has to ask first. */
export function leaving(go: () => void): void {
  if (guard) guard(go);
  else go();
}

/** Opens Settings at a section: how the setup steps, the plan badge and every "Unlock with Pro" button reach one. */
export function openSettings(section: SettingsSection): void {
  leaving(() => {
    nav.section = section;
    nav.current = 'settings';
  });
}

/** Opens a screen from the sidebar. Home is the team there, not the page of the expert that was open last. */
export function openScreen(id: ScreenId): void {
  leaving(() => {
    nav.expert = null;
    nav.current = id;
  });
}

let cameFrom: ExpertId | null = null;

export function openExpert(id: ExpertId): void {
  nav.expert = id;
  nav.current = 'home';
}

/** Back from an expert's page to the team. */
export function closeExpert(): void {
  leaving(() => {
    cameFrom = nav.expert;
    nav.expert = null;
  });
}

/** Whose page was just closed, asked once: the keyboard goes back to that card. */
export function takeCameFrom(): ExpertId | null {
  const id = cameFrom;
  cameFrom = null;
  return id;
}

/** True when a launch (or a second launch forwarded by single-instance) asked for the setup screen. */
export function wantsSetup(argv: string[]): boolean {
  return argv.includes('--setup');
}
