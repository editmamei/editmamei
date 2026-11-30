import type { ScreenId } from './nav';

/** Which screen is showing. A module-level rune so the argv handoff can switch it. */
export const nav = $state<{ current: ScreenId }>({ current: 'home' });

/** True when a launch (or a second launch forwarded by single-instance) asked for the setup screen. */
export function wantsSetup(argv: string[]): boolean {
  return argv.includes('--setup');
}
