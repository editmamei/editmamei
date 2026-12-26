// Signs Editmamei Desktop's update files and writes the update feed, latest.json. Signing is local, like the
// Pro module's: the private key never goes to CI.
//
//   node scripts/update-feed.mjs --version 0.11.8 --dir <folder with the CI build files> --key <private-key-path>
//        [--password-file <file>] [--notes "<text>"] [--base-url https://downloads.editmamei.com/desktop/]
//        [--upload [--wrangler <path to wrangler/bin/wrangler.js>]]
//
// --dir holds the update file of each platform, from the CI workflow's artifacts:
//   Editmamei Desktop_<version>_x64-setup.exe        windows-x86_64 (the NSIS installer itself)
//   Editmamei-Desktop_<version>_aarch64.app.tar.gz   darwin-aarch64
//   Editmamei-Desktop_<version>_x64.app.tar.gz       darwin-x86_64
// and the Linux packages (required: every release covers all five platforms):
//   Editmamei Desktop_<version>_amd64.deb / _arm64.deb         linux-x86_64-deb / linux-aarch64-deb (also linux-x86_64 / linux-aarch64)
//   Editmamei Desktop-<version>-1.x86_64.rpm / .aarch64.rpm    linux-x86_64-rpm / linux-aarch64-rpm
// Each gets a .sig beside it, made for this version (the app refuses any other), and latest.json is written to --dir. The key's password comes from
// TAURI_SIGNING_PRIVATE_KEY_PASSWORD or --password-file.
//
// --upload puts the update files under desktop/<version>/ in the downloads bucket, then latest.json at
// desktop/latest.json (last, so the feed never names a file that isn't there yet). Without it nothing leaves this
// computer.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { REQUIRED_PLATFORMS, buildFeed, pickUpdateFiles, signedVersion, withDefaultKeys } from './update-feed-lib.mjs';

const BUCKET = 'editmamei-desktop-builds';
const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(desktop, 'package.json'));
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback;
};

// Each CLI is run as a script under this Node, never through a shell: arguments reach it exactly as given (file names
// with spaces included), and nothing in a name can become a command.
function runNode(script, cliArgs, env) {
  const childEnv = { ...process.env, ...env };
  delete childEnv.TAURI_SIGNING_PRIVATE_KEY; // the key is passed by path only
  const r = spawnSync(process.execPath, [script, ...cliArgs], {
    stdio: 'inherit',
    shell: false,
    env: childEnv,
  });
  if (r.status !== 0) throw new Error(`${cliArgs.slice(0, 3).join(' ')} failed (${r.status})`);
}

const version = opt('--version');
const dir = opt('--dir') && resolve(opt('--dir'));
const key = opt('--key') && resolve(opt('--key'));
if (!version || !dir || !key) throw new Error('pass --version, --dir and --key <private-key-path>');
if (!existsSync(key)) throw new Error(`no key file at ${key}`);
const tauriCli = require.resolve('@tauri-apps/cli/tauri.js');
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
  if (!name.includes(`_${version}_`) && !name.includes(`-${version}-`))
    throw new Error(`${name} (${platform}) is not version ${version}`);
}

const files = {};
for (const [platform, name] of Object.entries(picked)) {
  const path = join(dir, name);
  // The password goes through the environment, not the command line.
  runNode(tauriCli, ['signer', 'sign', '-f', key, '--app-version', version, path], {
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: password,
  });
  if (!existsSync(`${path}.sig`)) throw new Error(`signing ${name} wrote no .sig`);
  const signature = readFileSync(`${path}.sig`, 'utf8');
  const signedFor = signedVersion(signature);
  if (signedFor !== version) throw new Error(`${name} is signed for ${signedFor ?? 'no version'}, not ${version}`);
  files[platform] = { name, signature };
}

const feed = buildFeed({
  version,
  notes: opt('--notes', ''),
  pubDate: new Date().toISOString(),
  baseUrl,
  files: withDefaultKeys(files),
});
const feedPath = join(dir, 'latest.json');
writeFileSync(feedPath, JSON.stringify(feed, null, 2) + '\n');
console.log(`wrote ${feedPath} for ${version}: ${Object.keys(feed.platforms).join(', ')}`);

if (args.includes('--upload')) {
  let wrangler = opt('--wrangler');
  if (!wrangler) {
    try {
      wrangler = require.resolve('wrangler/bin/wrangler.js');
    } catch {
      throw new Error(
        'wrangler is not installed here: pass --wrangler <path to wrangler/bin/wrangler.js>'
      );
    }
  }
  // no-cache on the update files too: a re-signed version must never be served beside a stale file.
  for (const { name } of Object.values(files)) {
    runNode(wrangler, [
      'r2',
      'object',
      'put',
      `${BUCKET}/desktop/${version}/${name}`,
      '--file',
      join(dir, name),
      '--remote',
      '--cache-control',
      'no-cache',
    ]);
  }
  runNode(wrangler, [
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
