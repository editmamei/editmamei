// Builds a signed Editmamei Desktop installer and writes a Tauri-updater `latest.json` beside it.
// Local use only: nothing is uploaded anywhere.
//
//   node scripts/release-local.mjs --key <private-key-path> [--out <dir>] [--notes "<text>"]
//        --base-url <where latest.json and the installer will be served> [--set-version 0.1.1] [--skip-stage] [--engine-source <dir>]
//
// The engine must already be built (`npm run build` in the repo root, or in the tree --engine-source names). The private key can also
// come from TAURI_SIGNING_PRIVATE_KEY; the prototype key has an empty password. Output:
//   <out>/<installer>.exe       the NSIS installer
//   <out>/latest.json           { version, notes, pub_date, platforms: { "windows-x86_64": { signature, url } } }
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const desktop = resolve(here, '..');
const tauri = join(desktop, 'src-tauri');
const win = process.platform === 'win32';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback;
};

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));

function setVersion(version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`bad version: ${version}`);
  // Line-level edits so the files keep their formatting.
  const patch = (file, re, replacement) => {
    const text = readFileSync(file, 'utf8');
    if (!re.test(text)) throw new Error(`no version field found in ${file}`);
    writeFileSync(file, text.replace(re, replacement));
  };
  patch(join(desktop, 'package.json'), /^(\s*"version": ")[^"]*(",?)$/m, `$1${version}$2`);
  patch(join(tauri, 'Cargo.toml'), /^version = ".*"$/m, `version = "${version}"`);
  console.log(`version set to ${version} (package.json, which tauri.conf.json reads, and Cargo.toml)`);
}

function run(cmd, cmdArgs, cwd, env) {
  const r = spawnSync(cmd, cmdArgs, {
    cwd,
    stdio: 'inherit',
    shell: win && (cmd === 'npm' || cmd === 'npx'),
    env: { ...process.env, ...env }
  });
  if (r.status !== 0) throw new Error(`${cmd} ${cmdArgs.join(' ')} failed (${r.status})`);
}

const keyArg = opt('--key', process.env.TAURI_SIGNING_PRIVATE_KEY);
if (!keyArg) throw new Error('pass --key <private-key-path> or set TAURI_SIGNING_PRIVATE_KEY');
const out = resolve(opt('--out', join(desktop, 'release-out')));
const baseUrl = opt('--base-url', undefined);
if (!baseUrl) throw new Error('pass --base-url <address of the update feed>, for example https://updates.example.com/desktop/ (or http://127.0.0.1:8123/ for a local test)');
const notes = opt('--notes', '');

const newVersion = opt('--set-version', undefined);
if (newVersion) setVersion(newVersion);
const version = readJson(join(desktop, 'package.json')).version;

if (!args.includes('--skip-stage')) run('node', [join(here, 'stage-engine.mjs'), ...(opt('--engine-source', '') ? ['--engine-source', resolve(opt('--engine-source', ''))] : [])], desktop);
run('node', [join(here, 'fetch-fonts.mjs')], desktop);
// Plain-http feeds exist only for local update tests: the committed config keeps the updater https-only,
// and this build opts in through a throwaway config file.
const tauriArgs = ['tauri', 'build'];
if (baseUrl.startsWith('http:')) {
  mkdirSync(out, { recursive: true });
  const localConf = join(out, 'tauri.local-feed.conf.json');
  writeFileSync(localConf, JSON.stringify({ plugins: { updater: { dangerousInsecureTransportProtocol: true } } }));
  tauriArgs.push('--config', localConf);
}
run('npx', tauriArgs, desktop, {
  TAURI_SIGNING_PRIVATE_KEY: keyArg,
  TAURI_SIGNING_PRIVATE_KEY_PASSWORD: process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? ''
});

const bundleDir = join(tauri, 'target', 'release', 'bundle', 'nsis');
const installerName = `Editmamei Desktop_${version}_x64-setup.exe`;
const installer = join(bundleDir, installerName);
const sigFile = `${installer}.sig`;
if (!existsSync(installer) || !existsSync(sigFile)) {
  throw new Error(`build did not produce ${installerName} and its .sig in ${bundleDir}`);
}

mkdirSync(out, { recursive: true });
const publishedName = `Editmamei-Desktop_${version}_x64-setup.exe`;
copyFileSync(installer, join(out, publishedName));
const base = baseUrl.endsWith('/') ? baseUrl : baseUrl + '/';
const latest = {
  version,
  notes,
  pub_date: new Date().toISOString(),
  platforms: {
    'windows-x86_64': {
      signature: readFileSync(sigFile, 'utf8').trim(),
      url: base + publishedName
    }
  }
};
writeFileSync(join(out, 'latest.json'), JSON.stringify(latest, null, 2) + '\n');
console.log(`\nwrote ${join(out, publishedName)} and latest.json (v${version})`);
