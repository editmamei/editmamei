/**
 * Where the Desktop installer feed lives. Kept apart from the installer so the install command can
 * ask "is there a real feed to offer?" without loading anything that downloads or runs code.
 */

/** Placeholder feed location; override with EDITMAMEI_DESKTOP_FEED. */
export const DESKTOP_FEED_URL = 'https://updates.example.invalid/desktop/latest.json';

export function resolveDesktopFeedUrl(
  env: Record<string, string | undefined> = process.env
): string {
  const override = env.EDITMAMEI_DESKTOP_FEED?.trim();
  return override ? override : DESKTOP_FEED_URL;
}

/** False while the feed is still the placeholder, so the app is not offered before it can be installed. */
export function desktopFeedConfigured(
  env: Record<string, string | undefined> = process.env
): boolean {
  return resolveDesktopFeedUrl(env) !== DESKTOP_FEED_URL;
}
