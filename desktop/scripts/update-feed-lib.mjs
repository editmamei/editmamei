// Pure helpers for scripts/update-feed.mjs: which update file serves which platform, and the feed itself.

/** Tauri updater platform keys, from the name of an update file. Null for any other file. */
export function platformOf(name) {
  if (/_x64-setup\.exe$/i.test(name)) return 'windows-x86_64';
  if (/_aarch64\.app\.tar\.gz$/i.test(name)) return 'darwin-aarch64';
  if (/_x64\.app\.tar\.gz$/i.test(name)) return 'darwin-x86_64';
  // Linux: Tauri names the packages `<name>_<v>_amd64.deb` / `_arm64.deb` and `<name>-<v>-<n>.x86_64.rpm` / `.aarch64.rpm`.
  // The updater looks for `linux-<arch>-<deb|rpm>` first, then `linux-<arch>`.
  if (/_amd64\.deb$/i.test(name)) return 'linux-x86_64-deb';
  if (/_arm64\.deb$/i.test(name)) return 'linux-aarch64-deb';
  if (/\.x86_64\.rpm$/i.test(name)) return 'linux-x86_64-rpm';
  if (/\.aarch64\.rpm$/i.test(name)) return 'linux-aarch64-rpm';
  return null;
}

/** The plain `linux-<arch>` keys serve a Linux install whose package type is unknown: the .deb. */
export function withDefaultKeys(files) {
  const out = { ...files };
  for (const arch of ['x86_64', 'aarch64']) {
    if (files[`linux-${arch}-deb`]) out[`linux-${arch}`] = files[`linux-${arch}-deb`];
  }
  return out;
}

/** Every Desktop release covers all five platforms, so the feed needs every one (owner, 2026-12-05). */
export const REQUIRED_PLATFORMS = [
  'windows-x86_64',
  'darwin-aarch64',
  'darwin-x86_64',
  'linux-x86_64-deb',
  'linux-aarch64-deb',
  'linux-x86_64-rpm',
  'linux-aarch64-rpm'
];

/**
 * The version a signature (the text of a .sig file) was made for, or null when it names none. The app refuses an update
 * whose signature names no version, or another one than the feed.
 */
export function signedVersion(signature) {
  const text = Buffer.from(signature.trim(), 'base64').toString('utf8');
  const comment = text.split(/\r?\n/).find((l) => l.startsWith('trusted comment: ')) ?? '';
  const field = comment.slice('trusted comment: '.length).split('\t').find((f) => f.startsWith('version:'));
  return field?.slice('version:'.length) || null;
}

/** The characters an update file's name may hold (CI names them `Editmamei Desktop_<v>_...`). */
const SAFE_NAME = /^[A-Za-z0-9 ._-]+$/;

/**
 * Picks one update file per platform from a folder listing; refuses two files for one platform, and any update
 * file whose name holds characters outside letters, digits, space, dot, underscore and hyphen.
 */
export function pickUpdateFiles(names) {
  const picked = {};
  for (const name of names) {
    const platform = platformOf(name);
    if (!platform) continue;
    if (!SAFE_NAME.test(name))
      throw new Error(`unexpected characters in the update file name ${JSON.stringify(name)}`);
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
