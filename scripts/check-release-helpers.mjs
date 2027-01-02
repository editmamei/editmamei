/*
 * Fails a release whose packages lack a render helper (`editmamei-render-*`, one per platform).
 *
 * release.yml builds the helpers in jobs of their own and copies them into packages/ce/dist/bin.
 * A later step that rebuilds packages/ce takes them out again, so this runs last, right before
 * the publish, and looks inside what people get:
 *   - packages/ce/editmamei-<version>.tgz, attached to the GitHub Release;
 *   - packages/editmamei-<version>.mcpb, attached to the GitHub Release;
 *   - the files `npm publish` sends from packages/ce, as `npm pack --dry-run --json` lists them.
 *
 * Usage: node scripts/check-release-helpers.mjs
 *
 * The functions are exported for tests/scripts/check-release-helpers.test.ts.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import AdmZip from 'adm-zip';
import { escapeData } from './check-skips.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** renderHelperName() in src/platform/render-helper.ts for every platform; the test keeps them in step. */
export const HELPERS = [
  'editmamei-render-win-x64.exe',
  'editmamei-render-darwin-arm64',
  'editmamei-render-darwin-x64',
  'editmamei-render-linux-x64',
  'editmamei-render-linux-arm64',
];

/** The helpers that are absent or empty in `files`, a Map of package path to size in bytes. */
export function missingHelpers(files) {
  return HELPERS.filter((name) => !(files.get(`dist/bin/${name}`) > 0));
}

/** The regular files in an npm tarball, without its `package/` folder. */
export function tarballFiles(path) {
  const tar = gunzipSync(readFileSync(path));
  const files = new Map();
  const text = (from, length) => tar.toString('utf8', from, from + length).split('\0')[0];
  for (let at = 0; at + 512 <= tar.length && tar[at] !== 0;) {
    const size = parseInt(text(at + 124, 12), 8) || 0;
    const type = text(at + 156, 1);
    if (type === '0' || type === '') files.set(text(at, 100).replace(/^package\//, ''), size);
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

/** The files in a .mcpb, which is a zip. */
export function bundleFiles(path) {
  const entries = new AdmZip(path).getEntries().filter((e) => !e.isDirectory);
  return new Map(entries.map((e) => [e.entryName, e.header.size]));
}

/** The files `npm publish` would send from `dir`. */
export function publishFiles(dir) {
  // shell: true so the npm.cmd shim resolves on Windows. The list names every bundled dependency's
  // files, which is past spawnSync's default buffer.
  const res = spawnSync('npm pack --dry-run --json', {
    cwd: dir,
    stdio: ['ignore', 'pipe', 'inherit'],
    encoding: 'utf8',
    shell: true,
    maxBuffer: 256 * 1024 * 1024,
  });
  if (res.status !== 0) {
    throw new Error(
      `npm pack --dry-run failed with exit code ${res.status}${res.error ? ` (${res.error.message})` : ''}`
    );
  }
  // npm 11 prints an array; npm 12 prints an object keyed by package name.
  return new Map(Object.values(JSON.parse(res.stdout))[0].files.map((f) => [f.path, f.size]));
}

/** What is wrong with the packages under `<root>/packages`; empty when every helper is in all three. */
export function problems(root, version) {
  const ceDir = join(root, 'packages', 'ce');
  const found = [];
  const check = (label, path, read) => {
    if (!existsSync(path)) {
      found.push(`${label} is not there`);
      return;
    }
    for (const name of missingHelpers(read(path))) found.push(`${label} has no ${name}`);
  };
  const tgz = `editmamei-${version}.tgz`;
  const mcpb = `editmamei-${version}.mcpb`;
  check(tgz, join(ceDir, tgz), tarballFiles);
  check(mcpb, join(root, 'packages', mcpb), bundleFiles);
  check('the package npm publish sends', ceDir, publishFiles);
  return found;
}

function main() {
  const { version } = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
  const found = problems(REPO_ROOT, version);
  for (const why of found) console.log(`::error title=Render helpers::${escapeData(why)}`);
  if (found.length) {
    process.exitCode = 1;
    return;
  }
  console.log(
    `All ${HELPERS.length} render helpers are in the .tgz, the .mcpb and the npm package.`
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
