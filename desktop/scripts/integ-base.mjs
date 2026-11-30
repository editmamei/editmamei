// Local build base for a tree that needs this branch plus another unmerged branch.
//
// (Re)creates a DETACHED worktree at this branch's HEAD, merges origin/feat/tool-interceptors
// into it, then applies integ-tier-rows.patch (tier rows written against the merged tree).
// No branch is created and nothing is pushed. Any conflict stops the script with a non-zero exit.
//
//   node desktop/scripts/integ-base.mjs [--dir <path>] [--with <ref>]
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..', '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const dir = resolve(opt('--dir', 'E:/Claude/Tools/worktrees/desktop-ce-integ'));
const ref = opt('--with', 'origin/feat/tool-interceptors');

function git(cwd, ...a) {
  return execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
function die(msg) {
  console.error(`integ-base: ${msg}`);
  process.exit(1);
}

const head = git(repo, 'rev-parse', 'HEAD');
if (existsSync(dir)) {
  try {
    git(repo, 'worktree', 'remove', '--force', dir);
  } catch (e) {
    die(`could not remove the old worktree at ${dir}: ${e.stderr || e.message}`);
  }
}
git(repo, 'worktree', 'prune');
git(repo, 'worktree', 'add', '--detach', dir, head);

try {
  git(dir, '-c', 'user.name=integ', '-c', 'user.email=integ@localhost', 'merge', '--no-ff', '--no-edit', ref);
} catch (e) {
  die(`merging ${ref} conflicted or failed:\n${e.stdout || ''}${e.stderr || ''}`);
}
try {
  git(dir, 'apply', resolve(here, 'integ-tier-rows.patch'));
} catch (e) {
  die(`integ-tier-rows.patch does not apply on the merged tree:\n${e.stderr || e.message}`);
}
console.log(`integ-base: ${dir} = ${head.slice(0, 8)} + ${ref} (+ tier rows, uncommitted)`);

// node_modules is shared from the repo so the tree can build and hydrate.
if (!existsSync(resolve(dir, 'node_modules'))) {
  console.log('integ-base: run `npm ci` in the new tree if you need to build it directly.');
}
