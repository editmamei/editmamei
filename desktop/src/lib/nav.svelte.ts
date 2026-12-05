import type { ScreenId, SettingsSection } from './nav';

/** Which screen is showing, and which section of Settings. A module-level rune so the argv handoff and every link can switch them. */
export const nav = $state<{ current: ScreenId; section: SettingsSection }>({ current: 'home', section: 'apps' });

/** Opens Settings at a section: how Home's checklist, the plan badge and every "Unlock with Pro" button reach one. */
export function openSettings(section: SettingsSection): void {
  nav.section = section;
  nav.current = 'settings';
}

/** True when a launch (or a second launch forwarded by single-instance) asked for the setup screen. */
export function wantsSetup(argv: string[]): boolean {
  return argv.includes('--setup');
}
