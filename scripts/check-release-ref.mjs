/*
 * Decides whether .github/workflows/release.yml may run from the ref it was started on.
 *
 * `main` may do both: publish, and run dry. The tag of the version in package.json may run dry
 * only, so a release can be rehearsed on its own commit before `main` moves to it. Every other
 * ref is refused, and so is any dry_run value that is not exactly 'true' or 'false'.
 *
 * Usage: REF=<refs/...> DRY_RUN=<true|false> node scripts/check-release-ref.mjs
 *
 * Plain Node, no dependencies. `refusal` is exported for tests/scripts/release-workflow.test.ts.
 */

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { escapeData } from './check-skips.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Why the run is refused, or null when it may go on. */
export function refusal({ ref, dryRun, version }) {
  if (dryRun !== 'true' && dryRun !== 'false') {
    return `dry_run has to be 'true' or 'false' (got '${dryRun}')`;
  }
  if (ref === 'refs/heads/main') return null;
  if (dryRun === 'false') return `releases run from main only (got ${ref})`;
  if (version && ref === `refs/tags/v${version}`) return null;
  return `a dry run goes from main or from the tag v${version} (got ${ref})`;
}

function main() {
  const { version } = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
  const { REF: ref, DRY_RUN: dryRun } = process.env;
  const why = refusal({ ref, dryRun, version });
  if (why) {
    console.log(`::error title=Release ref::${escapeData(why)}`);
    process.exitCode = 1;
    return;
  }
  console.log(`${dryRun === 'true' ? 'Rehearsing' : 'Publishing'} ${version} from ${ref}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
