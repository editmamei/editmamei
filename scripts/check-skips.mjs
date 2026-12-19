/*
 * Compares the tests a Vitest or Go run skipped with the checked-in baseline,
 * tests/skip-baseline.json, and fails on any difference.
 *
 * A skipped test exits 0, so a suite can lose coverage while CI stays green:
 * a missing build output, a changed runner image or an environment check that
 * stopped matching all look like a pass. Counting skips per file (per package
 * for Go) and requiring the counts to match a reviewed list turns each of those
 * into a red job. A deliberate skip is still possible; it just has to be
 * written down, by changing the baseline in the same pull request.
 *
 * Any mismatch fails, including a count that went DOWN. A fixed skip that left
 * its old allowance behind would let a new skip in the same file pass
 * unnoticed later.
 *
 * Usage: node scripts/check-skips.mjs <vitest-json-report> <job>
 *        node scripts/check-skips.mjs <go-test-json-report> <job> --go
 * where <job> is a key under `jobs` (or `go`) in the baseline (windows, macos).
 *
 * Plain Node, no dependencies. The pure functions are exported for
 * tests/scripts/check-skips.test.ts.
 */

import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BASELINE_PATH = join(REPO_ROOT, 'tests', 'skip-baseline.json');

/** Vitest statuses that mean the test ran. Everything else (skipped, pending, todo) did not. */
const RAN = new Set(['passed', 'failed']);

/**
 * Skipped-test counts per test file, keyed by the repo-relative path with
 * forward slashes, for files with at least one skip. Throws on a report that
 * is not a Vitest JSON report, or one that ran no tests: an empty report would
 * otherwise read as "nothing skipped".
 */
export function countSkips(report, rootDir) {
  if (!report || !Array.isArray(report.testResults)) {
    throw new Error('not a Vitest JSON report: no testResults array');
  }
  let total = 0;
  const counts = {};
  for (const file of report.testResults) {
    const results = Array.isArray(file.assertionResults) ? file.assertionResults : [];
    total += results.length;
    const skipped = results.filter((r) => !RAN.has(r.status)).length;
    if (skipped === 0) continue;
    const name = String(file.name ?? '');
    const rel = isAbsolute(name) ? relative(rootDir, name) : name;
    const key = rel.replace(/\\/g, '/');
    counts[key] = (counts[key] ?? 0) + skipped;
  }
  if (total === 0) throw new Error('the report lists no tests, so it cannot show what was skipped');
  return sortKeys(counts);
}

/**
 * Skipped-test counts per Go package, from the output of `go test -json`: one
 * JSON event per line. A package with no test files also reports "skip", with
 * no test name; that is not a skipped test. Throws on a line that is not JSON
 * and on a report that ran no tests.
 */
export function countGoSkips(ndjson) {
  let total = 0;
  const counts = {};
  for (const line of ndjson.split('\n')) {
    if (line.trim() === '') continue;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      throw new Error('not a `go test -json` report: a line is not JSON');
    }
    if (!event.Test || !['pass', 'fail', 'skip'].includes(event.Action)) continue;
    total++;
    if (event.Action === 'skip') counts[event.Package] = (counts[event.Package] ?? 0) + 1;
  }
  if (total === 0) throw new Error('the report lists no tests, so it cannot show what was skipped');
  return sortKeys(counts);
}

/**
 * Every file whose count differs from the baseline, as
 * `{ file, expected, actual }`, sorted by file. A file missing from either
 * side counts as 0 there.
 */
export function compareSkips(actual, expected) {
  const files = new Set([...Object.keys(actual), ...Object.keys(expected)]);
  const diffs = [];
  for (const file of [...files].sort()) {
    const a = actual[file] ?? 0;
    const e = expected[file] ?? 0;
    if (a !== e) diffs.push({ file, expected: e, actual: a });
  }
  return diffs;
}

/** The baseline's counts for one job. Throws when the job has no entry. */
export function baselineFor(baseline, job, section = 'jobs') {
  const entry = baseline?.[section]?.[job];
  if (!entry || typeof entry !== 'object') {
    throw new Error(`the skip baseline has no "${section}" entry for job "${job}"`);
  }
  return entry;
}

function sortKeys(obj) {
  return Object.fromEntries(Object.entries(obj).sort(([a], [b]) => a.localeCompare(b)));
}

// GitHub reads `::error ...::` lines as workflow commands; a test path is
// repository content, so escape what would let it end the command early.
export const escapeData = (s) =>
  String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

function main() {
  const [reportPath, job, flag] = process.argv.slice(2);
  const section = flag === '--go' ? 'go' : 'jobs';
  if (!reportPath || !job || (flag !== undefined && flag !== '--go')) {
    console.log('usage: node scripts/check-skips.mjs <json-report> <job> [--go]');
    process.exitCode = 2;
    return;
  }

  let actual;
  let expected;
  try {
    const report = readFileSync(reportPath, 'utf8');
    actual = section === 'go' ? countGoSkips(report) : countSkips(JSON.parse(report), REPO_ROOT);
    expected = baselineFor(JSON.parse(readFileSync(BASELINE_PATH, 'utf8')), job, section);
  } catch (err) {
    console.log(`::error title=Skip check::${escapeData(err.message)}`);
    process.exitCode = 1;
    return;
  }

  const diffs = compareSkips(actual, expected);
  const total = Object.values(actual).reduce((sum, n) => sum + n, 0);
  if (diffs.length === 0) {
    console.log(
      `Skipped ${section === 'go' ? 'Go tests' : 'tests'} match the baseline for "${job}": ${total} in ${Object.keys(actual).length} ${section === 'go' ? 'packages' : 'files'}.`
    );
    return;
  }

  for (const { file, expected: e, actual: a } of diffs) {
    console.log(
      `::error title=Skip check::${escapeData(file)}: ${a} skipped, baseline ${e} for "${job}".`
    );
  }
  console.log('');
  console.log('Skips are counted so that a test cannot stop running unnoticed.');
  console.log(`If the change is deliberate, record it: set ${section}.${job} in`);
  console.log('tests/skip-baseline.json to the counts below, in the same pull request.');
  console.log('If it is not, find out why the test skipped on this runner.');
  console.log('');
  console.log(JSON.stringify(actual, null, 2));
  process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
