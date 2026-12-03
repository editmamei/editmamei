// Pure helpers for scripts/update-feed.mjs: which update file serves which platform, and the feed itself.

/** Tauri updater platform keys, from the name of an update file. Null for any other file. */
export function platformOf(name) {
  if (/_x64-setup\.exe$/i.test(name)) return 'windows-x86_64';
  if (/_aarch64\.app\.tar\.gz$/i.test(name)) return 'darwin-aarch64';
  if (/_x64\.app\.tar\.gz$/i.test(name)) return 'darwin-x86_64';
  return null;
}

export const REQUIRED_PLATFORMS = ['windows-x86_64', 'darwin-aarch64', 'darwin-x86_64'];

/** Picks one update file per platform from a folder listing; refuses two files for one platform. */
export function pickUpdateFiles(names) {
  const picked = {};
  for (const name of names) {
    const platform = platformOf(name);
    if (!platform) continue;
    if (picked[platform])
      throw new Error(`two update files for ${platform}: ${picked[platform]} and ${name}`);
    picked[platform] = name;
  }
  return picked;
}

/**
 * The static feed Tauri's updater reads. `files` maps a platform to { name, signature }; each URL is
 * <base><version>/<name>, the layout the downloads page already uses.
 */
export function buildFeed({ version, notes, pubDate, baseUrl, files }) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`bad version: ${version}`);
  const base = new URL(baseUrl.endsWith('/') ? baseUrl : baseUrl + '/');
  if (base.protocol !== 'https:') throw new Error('the feed must be served over https');
  const platforms = {};
  for (const [platform, { name, signature }] of Object.entries(files)) {
    if (!signature || !signature.trim()) throw new Error(`no signature for ${platform}`);
    platforms[platform] = {
      signature: signature.trim(),
      url: new URL(`${version}/${encodeURIComponent(name)}`, base).href,
    };
  }
  return { version, notes: notes ?? '', pub_date: pubDate, platforms };
}
