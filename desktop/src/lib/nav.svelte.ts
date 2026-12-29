import type { ScreenId, SettingsSection } from './nav';
import type { ExpertId } from './team/team';

/** Which screen is showing, which section of Settings, and whose page is open on Home. A module-level rune so the argv handoff and every link can switch them. */
export const nav = $state<{ current: ScreenId; section: SettingsSection; expert: ExpertId | null }>({
  current: 'home',
  section: 'apps',
  expert: null
});

/** Opens Settings at a section: how the setup steps, the plan badge and every "Unlock with Pro" button reach one. */
export function openSettings(section: SettingsSection): void {
  nav.section = section;
  nav.current = 'settings';
}

/** Opens a screen from the sidebar. Home is the team there, not the page of the expert that was open last. */
export function openScreen(id: ScreenId): void {
  nav.expert = null;
  nav.current = id;
}

let cameFrom: ExpertId | null = null;

export function openExpert(id: ExpertId): void {
  nav.expert = id;
  nav.current = 'home';
}

/** Back from an expert's page to the team. */
export function closeExpert(): void {
  cameFrom = nav.expert;
  nav.expert = null;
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
