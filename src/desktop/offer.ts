/**
 * The one-line mention of Editmamei Desktop that may ride the update notice.
 *
 * Shown at most `DESKTOP_OFFER_MAX` times in total (the count lives in settings.json under
 * `install.desktop_offer_shown`), never on the desktop channel, never when Desktop is already
 * installed, and not at all when the `desktop_offer` setting is off. Like the update check it
 * is inert under the test runner. Filesystem and settings only: no network, no installer.
 */

import { loadSettings, saveSettings, type LoadSettingsOptions } from '../core/settings.js';
import { isDesktopInstalled } from './state.js';

export const DESKTOP_OFFER_MAX = 2;

export const DESKTOP_OFFER_LINE =
  'Editmamei Desktop is also available, an app that sets up and updates Editmamei for your AI apps: ' +
  'run `npx -y editmamei install --desktop` to try it.';

export interface TakeDesktopOfferOptions extends LoadSettingsOptions {
  channel: string;
  env?: Record<string, string | undefined>;
  /** Overrides the installed-Desktop check (tests). */
  desktopInstalled?: boolean;
}

/** The offer line (and counts it) when one is due, else an empty string. Never throws. */
export function takeDesktopOffer(opts: TakeDesktopOfferOptions): string {
  try {
    const env = opts.env ?? process.env;
    if (env.VITEST !== undefined || env.NODE_ENV === 'test') return '';
    if (opts.channel === 'desktop') return '';
    if (opts.desktopInstalled ?? isDesktopInstalled(env)) return '';
    const { settings, degraded } = loadSettings({ dir: opts.dir });
    if (degraded || settings.desktop_offer === false) return '';
    const shown = settings.install?.desktop_offer_shown ?? 0;
    if (shown >= DESKTOP_OFFER_MAX) return '';
    settings.install = { ...settings.install, desktop_offer_shown: shown + 1 };
    saveSettings(settings, { dir: opts.dir });
    return DESKTOP_OFFER_LINE;
  } catch {
    return '';
  }
}
