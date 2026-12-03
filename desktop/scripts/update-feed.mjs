// Signs Editmamei Desktop's update files and writes the update feed, latest.json. Signing is local, like the
// Pro module's: the private key never goes to CI.
//
//   node scripts/update-feed.mjs --version 0.11.8 --dir <folder with the CI build files> --key <private-key-path>
//        [--password-file <file>] [--notes "<text>"] [--base-url https://downloads.editmamei.com/desktop/] [--upload]
//
// --dir holds the update file of each platform, from the CI workflow's artifacts:
//   Editmamei Desktop_<version>_x64-setup.exe        windows-x86_64 (the NSIS installer itself)
//   Editmamei-Desktop_<version>_aarch64.app.tar.gz   darwin-aarch64
//   Editmamei-Desktop_<version>_x64.app.tar.gz       darwin-x86_64
// Each gets a .sig beside it, and latest.json is written to --dir. The key's password comes from
// TAURI_SIGNING_PRIVATE_KEY_PASSWORD or --password-file.
//
// --upload puts the three update files under desktop/<version>/ in the downloads bucket, then latest.json at
// desktop/latest.json (last, so the feed never names a file that isn't there yet). Without it nothing leaves this
// computer.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { REQUIRED_PLATFORMS, buildFeed, pickUpdateFiles } from './update-feed-lib.mjs';

const BUCKET = 'editmamei-desktop-builds';
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback;
};
const win = process.platform === 'win32';

function run(cmd, cmdArgs, env) {
  const r = spawnSync(cmd, cmdArgs, {
    stdio: 'inherit',
    shell: win,
    env: { ...process.env, ...env },
  });
  if (r.status !== 0)
    throw new Error(`${cmd} ${cmdArgs[0]} ${cmdArgs[1] ?? ''} failed (${r.status})`);
}

const version = opt('--version');
const dir = opt('--dir') && resolve(opt('--dir'));
const key = opt('--key', process.env.TAURI_SIGNING_PRIVATE_KEY);
if (!version || !dir || !key)
  throw new Error('pass --version, --dir and --key (or TAURI_SIGNING_PRIVATE_KEY)');
const passwordFile = opt('--password-file');
const password = passwordFile
  ? readFileSync(passwordFile, 'utf8').trim()
  : process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD;
if (password === undefined)
  throw new Error('pass --password-file or set TAURI_SIGNING_PRIVATE_KEY_PASSWORD');
const baseUrl = opt('--base-url', 'https://downloads.editmamei.com/desktop/');

const picked = pickUpdateFiles(readdirSync(dir));
const missing = REQUIRED_PLATFORMS.filter((p) => !picked[p]);
if (missing.length) throw new Error(`no update file for ${missing.join(', ')} in ${dir}`);
for (const [platform, name] of Object.entries(picked)) {
  if (!name.includes(`_${version}_`))
    throw new Error(`${name} (${platform}) is not version ${version}`);
}

const files = {};
for (const [platform, name] of Object.entries(picked)) {
  const path = join(dir, name);
  // The password goes through the environment, not the command line.
  run('npx', ['tauri', 'signer', 'sign', '-f', key, path], {
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: password,
  });
  if (!existsSync(`${path}.sig`)) throw new Error(`signing ${name} wrote no .sig`);
  files[platform] = { name, signature: readFileSync(`${path}.sig`, 'utf8') };
}

const feed = buildFeed({
  version,
  notes: opt('--notes', ''),
  pubDate: new Date().toISOString(),
  baseUrl,
  files,
});
const feedPath = join(dir, 'latest.json');
writeFileSync(feedPath, JSON.stringify(feed, null, 2) + '\n');
console.log(`wrote ${feedPath} for ${version}: ${Object.keys(files).join(', ')}`);

if (args.includes('--upload')) {
  for (const { name } of Object.values(files)) {
    run('npx', [
      'wrangler',
      'r2',
      'object',
      'put',
      `${BUCKET}/desktop/${version}/${name}`,
      '--file',
      join(dir, name),
      '--remote',
    ]);
  }
  run('npx', [
    'wrangler',
    'r2',
    'object',
    'put',
    `${BUCKET}/desktop/latest.json`,
    '--file',
    feedPath,
    '--remote',
    '--content-type',
    'application/json',
    '--cache-control',
    'no-cache',
  ]);
  console.log(
    `uploaded; the feed is ${new URL('latest.json', baseUrl.endsWith('/') ? baseUrl : baseUrl + '/').href}`
  );
}
