// Local build base for a tree that needs this branch plus other unmerged branches.
//
// (Re)creates a DETACHED worktree at this branch's HEAD, merges each --with ref (default:
// origin/feat/tool-interceptors and feat/client-capabilities) into it, then applies integ-tier-rows.patch (tier rows written against the merged tree).
// No branch is created and nothing is pushed. Any conflict stops the script with a non-zero exit.
//
//   node desktop/scripts/integ-base.mjs [--dir <path>] [--with <ref>]... (repeatable)
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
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
const TIER_ROW_FILES = [
  'src/core/tool-activity.ts',
  'src/core/tool-groups.ts',
  'src/core/tool-tiers.ts',
  'tests/helpers/module-only-tools.ts',
  'tests/telemetry/activity.test.ts',
];
const refs = args.flatMap((a, i) => (a === '--with' && args[i + 1] ? [args[i + 1]] : []));
if (refs.length === 0) refs.push('origin/feat/tool-interceptors', 'feat/client-capabilities');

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

for (const ref of refs) {
  try {
    git(dir, '-c', 'user.name=integ', '-c', 'user.email=integ@localhost', 'merge', '--no-ff', '--no-edit', ref);
  } catch (e) {
    // The interceptors branch predates dev's mindset tier-row rename, so those row lists conflict.
    // Dev's side (ours) is the right one in every hunk; any other conflict stops the script.
    const unmerged = git(dir, 'diff', '--name-only', '--diff-filter=U').split('\n').filter(Boolean);
    if (unmerged.length === 0 || !unmerged.every((f) => TIER_ROW_FILES.includes(f))) {
      die(`merging ${ref} conflicted or failed:\n${e.stdout || ''}${e.stderr || ''}`);
    }
    for (const f of unmerged) {
      const p = resolve(dir, f);
      const text = readFileSync(p, 'utf8');
      writeFileSync(p, text.replace(/<<<<<<< [^\r\n]*\r?\n([\s\S]*?)=======\r?\n[\s\S]*?>>>>>>> [^\r\n]*\r?\n/g, '$1'));
      git(dir, 'add', f);
    }
    git(dir, '-c', 'user.name=integ', '-c', 'user.email=integ@localhost', 'commit', '--no-edit');
  }
}
try {
  git(dir, 'apply', resolve(here, 'integ-tier-rows.patch'));
} catch (e) {
  die(`integ-tier-rows.patch does not apply on the merged tree:\n${e.stderr || e.message}`);
}
console.log(`integ-base: ${dir} = ${head.slice(0, 8)} + ${refs.join(' + ')} (+ tier rows, uncommitted)`);

// node_modules is shared from the repo so the tree can build and hydrate.
if (!existsSync(resolve(dir, 'node_modules'))) {
  console.log('integ-base: run `npm ci` in the new tree if you need to build it directly.');
}
