import type { UpdateSettings } from '../cli';

/** Why the app is not checking for its own updates at launch, whatever the switch was set to; '' when nothing stops it. */
export function launchCheckLock(blocked: UpdateSettings['blocked']): string {
  switch (blocked) {
    case 'offline':
      return 'Off while offline mode is on.';
    case 'unreadable':
      return "Off while your settings file can't be read.";
    case 'nix':
      return 'Nix updates this copy of the app.';
    default:
      return '';
  }
}
