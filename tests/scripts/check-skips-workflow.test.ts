import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

// The skip check gates nothing if its step is dropped, loses its report, or compares a job with
// another job's baseline, and every one of those edits leaves CI green. These pin the wiring.

const REPO_ROOT = resolve(__dirname, '..', '..');
const read = (rel: string) => readFileSync(join(REPO_ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

/** One job's text, from its rendered `name:` line to the next job's key. */
function jobByName(workflow: string, name: string): string {
  const at = workflow.indexOf(`\n    name: ${name}\n`);
  expect(at, `a job named "${name}"`).toBeGreaterThan(-1);
  const rest = workflow.slice(at);
  const next = rest.slice(1).search(/\n {2}[a-z][a-z0-9-]*:\n/);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

const REPORT_FLAG = '--outputFile.json=vitest-report.json';

describe('ci.yml runs the skip check in both test jobs', () => {
  const ci = read('.github/workflows/ci.yml');

  for (const [name, key] of [
    ['test (windows)', 'windows'],
    ['test (macos)', 'macos'],
  ] as const) {
    it(`${name} writes the report and checks it against the ${key} baseline`, () => {
      const job = jobByName(ci, name);
      expect(job).toContain(`run: npm test -- --reporter=default --reporter=json ${REPORT_FLAG}`);
      expect(job).toMatch(/- name: skip check\n/);
      expect(job).toContain(`run: node scripts/check-skips.mjs vitest-report.json ${key}\n`);
      expect(job.indexOf('- name: skip check')).toBeGreaterThan(job.indexOf(REPORT_FLAG));
    });
  }
});

describe('release.yml runs the skip check before anything publishes', () => {
  const release = read('.github/workflows/release.yml');

  it('writes the report, then checks it against the windows baseline before npm publish', () => {
    const report = release.indexOf(REPORT_FLAG);
    const check = release.indexOf('run: node scripts/check-skips.mjs vitest-report.json windows\n');
    const publish = release.indexOf('npm publish --provenance');
    expect(report).toBeGreaterThan(-1);
    expect(check).toBeGreaterThan(report);
    expect(publish).toBeGreaterThan(check);
  });
});
