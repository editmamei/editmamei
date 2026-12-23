// Stages the engine into src-tauri/resources/engine/ and builds the launcher into
// src-tauri/resources/editmamei-engine.exe and the render helper (render-helper/) into src-tauri/resources/editmamei-render.exe.
// Run after `npm run build` in the repo root.
//
//   node scripts/stage-engine.mjs [--engine-source <dir>] [--target win-x64|darwin-arm64|darwin-x64|linux-x64|linux-arm64]
//
// --engine-source stages dist/ and the production node_modules from another built tree (default: this repo's root).
// It may be an edition package (`packages/ce` from `npm run build:ce`, what npm users get): that has its production
// node_modules already installed and no lockfile, so they are copied as they are, and only this target's Go core is kept.
// --target picks the platform whose Node runtime is staged (default: this machine). It must match this machine, because
// the launcher and the production dependencies are built here.
// --node-version overrides the pinned Node release below.
import { createHash } from 'node:crypto';
import { chmodSync, closeSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';

const here = dirname(fileURLToPath(import.meta.url));
const desktop = resolve(here, '..');
const argv = process.argv.slice(2);
const sourceAt = argv.indexOf('--engine-source');
const repo = sourceAt >= 0 && argv[sourceAt + 1] ? resolve(argv[sourceAt + 1]) : resolve(desktop, '..');
const tauri = join(desktop, 'src-tauri');
const resources = join(tauri, 'resources');
const out = join(resources, 'engine');

const TARGETS = {
  'win-x64': { platform: 'win32', arch: 'x64' },
  'darwin-arm64': { platform: 'darwin', arch: 'arm64' },
  'darwin-x64': { platform: 'darwin', arch: 'x64' },
  'linux-x64': { platform: 'linux', arch: 'x64' },
  'linux-arm64': { platform: 'linux', arch: 'arm64' }
};
const hostTarget = Object.keys(TARGETS).find((k) => TARGETS[k].platform === process.platform && TARGETS[k].arch === process.arch);
const targetAt = argv.indexOf('--target');
const target = targetAt >= 0 ? argv[targetAt + 1] : hostTarget;
if (!target || !TARGETS[target]) {
  throw new Error(`unsupported target ${target ?? `${process.platform}-${process.arch}`}; choose one of ${Object.keys(TARGETS).join(', ')}`);
}
if (target !== hostTarget) {
  throw new Error(`target ${target} does not match this machine (${hostTarget ?? `${process.platform}-${process.arch}`}); stage on a matching machine`);
}
const win = target === 'win-x64';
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

/** Downloads a file from nodejs.org and returns its bytes. */
async function download(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** Pulls only `<archive root>/bin/node` out of a Node tarball, by its exact member name (nothing else is extracted). */
function extractNodeBinary(tarball, member, dest) {
  const dir = mkdtempSync(join(tmpdir(), 'editmamei-node-'));
  try {
    const r = spawnSync('tar', ['-xzf', tarball, '-C', dir, member], { stdio: 'inherit' });
    if (r.status !== 0) throw new Error(`could not extract ${member} from ${tarball}`);
    cpSync(join(dir, member), dest);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function stageNode(dest) {
  const base = `https://nodejs.org/dist/v${NODE_VERSION}`;
  // Windows ships the bare executable; macOS and Linux ship a tarball that holds bin/node.
  const archive = win ? 'win-x64/node.exe' : `node-v${NODE_VERSION}-${target}.tar.gz`;
  const cache = join(tauri, 'target', 'node-cache', `v${NODE_VERSION}`, target);
  const cached = join(cache, win ? 'node.exe' : 'node');
  if (!existsSync(cached)) {
    mkdirSync(cache, { recursive: true });
    const sums = await fetch(`${base}/SHASUMS256.txt`).then((r) => {
      if (!r.ok) throw new Error(`Node ${NODE_VERSION}: SHASUMS256.txt answered ${r.status}`);
      return r.text();
    });
    const line = sums.split(/\r?\n/).find((l) => l.trim().endsWith(` ${archive}`));
    if (!line) throw new Error(`Node ${NODE_VERSION}: no ${archive} in SHASUMS256.txt`);
    const want = line.trim().split(/\s+/)[0];
    const buf = await download(`${base}/${archive}`);
    const got = createHash('sha256').update(buf).digest('hex');
    if (got !== want) throw new Error(`Node ${NODE_VERSION}: ${archive} checksum mismatch (got ${got}, want ${want})`);
    if (win) {
      writeFileSync(cached, buf);
    } else {
      const tarball = join(cache, 'node.tar.gz');
      writeFileSync(tarball, buf);
      extractNodeBinary(tarball, `node-v${NODE_VERSION}-${target}/bin/node`, cached);
      rmSync(tarball);
    }
    console.log(`downloaded Node ${NODE_VERSION} (sha256 ${want.slice(0, 16)}... verified)`);
  }
  // re-check the cached copy too, so a damaged cache can't slip into a build
  const sumFile = join(cache, 'sha256');
  const have = createHash('sha256').update(readFileSync(cached)).digest('hex');
  if (existsSync(sumFile) && readFileSync(sumFile, 'utf8').trim() !== have) throw new Error(`cached Node ${NODE_VERSION} changed; delete ${cache}`);
  writeFileSync(sumFile, have);
  cpSync(cached, dest);
  if (!win) chmodSync(dest, 0o755);
  console.log(`node runtime: v${NODE_VERSION} (${target})`);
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

// 2. package manifest, then production dependencies only: an edition package brings them installed; a source tree
// installs them from its lockfile.
cpSync(join(repo, 'package.json'), join(out, 'package.json'));
const editionPackage = !existsSync(join(repo, 'package-lock.json')) && existsSync(join(repo, 'node_modules'));
if (editionPackage) {
  cpSync(join(repo, 'node_modules'), join(out, 'node_modules'), { recursive: true });
} else {
  cpSync(join(repo, 'package-lock.json'), join(out, 'package-lock.json'));
  run('npm', ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], out);
  rmSync(join(out, 'package-lock.json'));
}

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
// An edition package carries the Go core for every platform; the app needs only this target's.
// The core is Photoshop-only, so a Linux build (GIMP only) keeps none.
const coreDir = join(out, 'dist', 'bin');
if (existsSync(coreDir)) {
  const keep = TARGETS[target].platform === 'linux' ? null : `editmamei-core-${target}${exe}`;
  if (keep && !existsSync(join(coreDir, keep))) throw new Error(`the engine has no Go core for ${target} (${keep})`);
  for (const f of readdirSync(coreDir)) if (f.startsWith('editmamei-core-') && f !== keep) rmSync(join(coreDir, f));
}
// 3b. the sandboxed raw decoder, where the engine looks for it (src/raw/developers.ts): the same files on every platform.
const libraw = join(desktop, 'libraw');
for (const f of ['run.mjs', 'dcraw_emu.mjs', 'dcraw_emu.wasm', 'raw-identify.mjs', 'raw-identify.wasm', 'SOURCE.md', 'COPYRIGHT', 'LICENSE.LGPL', 'LICENSE.CDDL'])
  cpSync(join(libraw, f), join(out, 'dist', 'bin', 'libraw', 'wasm', f));
const edition = /EDITION\s*=\s*'(\w+)'/.exec(readFileSync(join(out, 'dist', 'edition.js'), 'utf8'))?.[1] ?? 'unknown';
console.log(`engine edition: ${edition}`);

// 4. render helper: its own package (render-helper/), so its build doesn't run tauri-build. Staged first, because
// the launcher's build below runs tauri-build, which insists every bundle.resources path already exists.
run('cargo', ['build', '--release', '--manifest-path', join(desktop, 'render-helper', 'Cargo.toml')], desktop);
cpSync(join(desktop, 'render-helper', 'target', 'release', 'editmamei-render' + exe), join(resources, 'editmamei-render' + exe));

// 4b. launcher. Drop a placeholder for its own resource path first; it is overwritten with the real binary below.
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

// 5. macOS: the app's own signature fails while any program nested in the bundle is unsigned, so every Mach-O file
// that is not already validly signed (Node's official binary is) gets an ad-hoc signature here.
const MACHO_MAGIC = new Set([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca]);
function isMachO(p) {
  let fd;
  try {
    fd = openSync(p, 'r');
    const head = Buffer.alloc(4);
    return readSync(fd, head, 0, 4, 0) === 4 && MACHO_MAGIC.has(head.readUInt32BE(0));
  } catch {
    return false;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
function machOFiles(dir, found = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) machOFiles(p, found);
    else if (entry.isFile() && isMachO(p)) found.push(p);
  }
  return found;
}
if (TARGETS[target].platform === 'darwin' && process.platform === 'darwin') {
  const files = [join(resources, 'editmamei-engine'), join(resources, 'editmamei-render'), ...machOFiles(out)];
  let signed = 0;
  for (const f of files) {
    const verified = spawnSync('codesign', ['--verify', '--strict', f], { stdio: 'ignore' }).status === 0;
    if (verified) continue;
    run('codesign', ['--force', '--sign', '-', f], resources);
    signed++;
  }
  console.log(`ad-hoc signed ${signed} of ${files.length} Mach-O files in the bundle's resources`);
}

console.log('\nstaged engine size breakdown:');
for (const [name, p] of [
  ['node', join(out, 'node' + exe)],
  ['node_modules', join(out, 'node_modules')],
  ['dist', join(out, 'dist')],
  ['total', out],
  ['launcher', join(resources, 'editmamei-engine' + exe)],
  ['render helper', join(resources, 'editmamei-render' + exe)]
]) {
  console.log(`  ${name.padEnd(13)} ${mb(size(p))}`);
}
