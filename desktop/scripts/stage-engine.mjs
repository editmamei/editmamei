// Stages the engine into src-tauri/resources/engine/ and builds the launcher into
// src-tauri/resources/editmamei-engine.exe. Run after `npm run build` in the repo root.
//
//   node scripts/stage-engine.mjs [--engine-source <dir>]
//
// --engine-source stages dist/ and the production node_modules from another built tree (default: this repo's root).
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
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

if (!existsSync(join(repo, 'dist', 'index.js'))) {
  throw new Error(`engine is not built: run "npm run build" in ${repo} first`);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

console.log(`engine source: ${repo}`);

// 1. node runtime (the Node that runs this script)
cpSync(process.execPath, join(out, 'node' + exe));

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
