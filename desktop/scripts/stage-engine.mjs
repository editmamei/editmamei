// Stages the engine into src-tauri/resources/engine/ and builds the launcher into
// src-tauri/resources/editmamei-engine.exe. Run after `npm run build` in the repo root.
//
//   node scripts/stage-engine.mjs [--engine-source <dir>]
//
// --engine-source stages dist/ and the production node_modules from another built tree (default: this repo's root).
// --node-version overrides the pinned Node release below.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const desktop = resolve(here, '..');
const argv = process.argv.slice(2);
const sourceAt = argv.indexOf('--engine-source');
const repo = sourceAt >= 0 && argv[sourceAt + 1] ? resolve(argv[sourceAt + 1]) : resolve(desktop, '..');
const tauri = join(desktop, 'src-tauri');
const resources = join(tauri, 'resources');
const out = join(resources, 'engine');
const win = process.platform === 'win32';
const exe = win ? '.exe' : '';

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, stdio: 'inherit', shell: win && cmd === 'npm' });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (${r.status})`);
}

function size(p) {
  const st = statSync(p);
  if (!st.isDirectory()) return st.size;
  return readdirSync(p).reduce((n, f) => n + size(join(p, f)), 0);
}
const mb = (n) => (n / 1048576).toFixed(1) + ' MB';

/** The Node release the app ships: the newest Active LTS line when this was last checked (2026-11-30). */
const NODE_VERSION = (argv.indexOf('--node-version') >= 0 && argv[argv.indexOf('--node-version') + 1]) || '26.13.1';

async function stageNode(dest) {
  if (!win) {
    // macOS packaging isn't set up yet; until it is, ship the build machine's Node there.
    console.warn(`warning: pinned Node download is Windows-only so far; copying ${process.version} from this machine`);
    cpSync(process.execPath, dest);
    return;
  }
  const base = `https://nodejs.org/dist/v${NODE_VERSION}`;
  const cache = join(tauri, 'target', 'node-cache', `v${NODE_VERSION}`);
  const cached = join(cache, 'node.exe');
  if (!existsSync(cached)) {
    mkdirSync(cache, { recursive: true });
    const sums = await fetch(`${base}/SHASUMS256.txt`).then((r) => {
      if (!r.ok) throw new Error(`Node ${NODE_VERSION}: SHASUMS256.txt answered ${r.status}`);
      return r.text();
    });
    const line = sums.split('\n').find((l) => l.trim().endsWith(' win-x64/node.exe'));
    if (!line) throw new Error(`Node ${NODE_VERSION}: no win-x64/node.exe in SHASUMS256.txt`);
    const want = line.trim().split(/\s+/)[0];
    const res = await fetch(`${base}/win-x64/node.exe`);
    if (!res.ok) throw new Error(`Node ${NODE_VERSION}: node.exe answered ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    const got = createHash('sha256').update(buf).digest('hex');
    if (got !== want) throw new Error(`Node ${NODE_VERSION}: node.exe checksum mismatch (got ${got}, want ${want})`);
    writeFileSync(cached, buf);
    console.log(`downloaded Node ${NODE_VERSION} (sha256 ${want.slice(0, 16)}... verified)`);
  }
  // re-check the cached copy too, so a damaged cache can't slip into a build
  const sumFile = join(cache, 'sha256');
  const have = createHash('sha256').update(readFileSync(cached)).digest('hex');
  if (existsSync(sumFile) && readFileSync(sumFile, 'utf8').trim() !== have) throw new Error(`cached Node ${NODE_VERSION} changed; delete ${cache}`);
  writeFileSync(sumFile, have);
  cpSync(cached, dest);
  console.log(`node runtime: v${NODE_VERSION} (win-x64)`);
}

if (!existsSync(join(repo, 'dist', 'index.js'))) {
  throw new Error(`engine is not built: run "npm run build" in ${repo} first`);
}

/** The newest modification time under a folder, ignoring node_modules. */
function newest(dir) {
  let t = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules') continue;
    const p = join(dir, e.name);
    t = Math.max(t, e.isDirectory() ? newest(p) : statSync(p).mtimeMs);
  }
  return t;
}
const sourceDir = join(repo, 'src');
if (existsSync(sourceDir) && newest(sourceDir) > statSync(join(repo, 'dist', 'index.js')).mtimeMs) {
  console.warn(`warning: ${join(repo, 'dist')} is older than the engine source in ${sourceDir}. Run "npm run build" in ${repo} first, or this installer will carry a stale engine.`);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

console.log(`engine source: ${repo}`);

// 1. node runtime: a pinned release from nodejs.org, checked against its published SHA-256 list,
// so the shipped runtime never depends on whatever Node happens to be on the build machine.
await stageNode(join(out, 'node' + exe));

// 2. package manifest + lockfile, then production dependencies only
cpSync(join(repo, 'package.json'), join(out, 'package.json'));
cpSync(join(repo, 'package-lock.json'), join(out, 'package-lock.json'));
run('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], out);
rmSync(join(out, 'package-lock.json'));

// 2b. onnxruntime-web ships four wasm variants; src/detection/runtime.ts loads the plain
// `ort-wasm-simd-threaded` pair under Node (the jsep/asyncify/jspi builds are for browser
// GPU/JSPI backends). Verified by removing them and creating a session, and by removing the
// plain pair, which fails. Source maps are dead weight in a shipped app.
const ortDist = join(out, 'node_modules', 'onnxruntime-web', 'dist');
if (existsSync(ortDist)) {
  const before = size(ortDist);
  for (const f of readdirSync(ortDist)) {
    const unusedVariant = /^ort-wasm-simd-threaded\.(jsep|asyncify|jspi)\.(wasm|mjs)$/.test(f);
    if (unusedVariant || f.endsWith('.map')) rmSync(join(ortDist, f));
  }
  console.log(`pruned onnxruntime-web dist: ${mb(before)} -> ${mb(size(ortDist))}`);
}

// 3. built engine (skip type declarations and source maps)
cpSync(join(repo, 'dist'), join(out, 'dist'), {
  recursive: true,
  filter: (src) => !/\.(d\.ts|d\.ts\.map|js\.map)$/.test(src)
});

// 4. launcher. tauri-build (build.rs) insists the bundle.resources paths exist, so drop a
// placeholder first; it is overwritten with the real binary below.
writeFileSync(join(resources, 'editmamei-engine' + exe), '');
run(
  'cargo',
  ['build', '--release', '--bin', 'editmamei-engine', '--manifest-path', join(tauri, 'Cargo.toml')],
  tauri
);
cpSync(
  join(tauri, 'target', 'release', 'editmamei-engine' + exe),
  join(resources, 'editmamei-engine' + exe)
);

console.log('\nstaged engine size breakdown:');
for (const [name, p] of [
  ['node', join(out, 'node' + exe)],
  ['node_modules', join(out, 'node_modules')],
  ['dist', join(out, 'dist')],
  ['total', out],
  ['launcher', join(resources, 'editmamei-engine' + exe)]
]) {
  console.log(`  ${name.padEnd(13)} ${mb(size(p))}`);
}
