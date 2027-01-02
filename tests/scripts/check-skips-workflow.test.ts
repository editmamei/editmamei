import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

// The skip check gates nothing if its step is dropped, disabled in place (an `if:` or
// `continue-on-error`), loses its report, or compares a job with another job's baseline, and
// every one of those edits leaves CI green. These pin the wiring.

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

/** The `skip check` step: its `- name:` line up to the next step, blank line or job. */
function skipCheckStep(text: string): string {
  const at = text.indexOf('- name: skip check\n');
  expect(at, 'a skip check step').toBeGreaterThan(-1);
  const rest = text.slice(at);
  const end = rest.slice(1).search(/\n\s*(?:- |\n)|\n {2}[a-z]/);
  return (end === -1 ? rest : rest.slice(0, end + 1)).trimEnd();
}

/** A step that runs and can fail: no `continue-on-error`, and any `if:` is exactly `expectedIf`. */
function expectGatingStep(step: string, key: string, expectedIf: string | null) {
  expect(step).not.toMatch(/continue-on-error/);
  expect(step).toMatch(
    new RegExp(`\\n {6,8}run: node scripts/check-skips\\.mjs vitest-report\\.json ${key}$`)
  );
  const ifs = step.match(/\n {6,8}if: .*/g) ?? [];
  expect(ifs.map((l) => l.trim())).toEqual(expectedIf === null ? [] : [`if: ${expectedIf}`]);
}

/** The whole `go skip check` step, exactly: any edit that could stop it gating changes this text. */
function goSkipCheckStep(key: string, stepIf: string | null): string {
  return [
    '      - name: go skip check',
    ...(stepIf === null ? [] : [`        if: ${stepIf}`]),
    '        shell: bash',
    '        working-directory: go-core',
    '        run: |',
    '          go test -count=1 -json ./... > ../go-test-report.json',
    `          node ../scripts/check-skips.mjs ../go-test-report.json ${key} --go`,
    '',
  ].join('\n');
}

/** The step in `text`, up to the next step or job, without the comments and blank lines that close it. */
function goStepIn(text: string): string {
  const at = text.indexOf('      - name: go skip check\n');
  expect(at, 'a go skip check step').toBeGreaterThan(-1);
  const rest = text.slice(at);
  const end = rest.slice(1).search(/\n(?: {6}- | {2}[a-z])/);
  const step = end === -1 ? rest : rest.slice(0, end + 2);
  return step.replace(/(?:[ \t]*(?:#.*)?\n)+$/, '\n').replace(/\n+$/, '\n');
}

const CI_IF = "${{ !cancelled() && env.DOCS_ONLY != 'true' && steps.test.outcome != 'skipped' }}";
// The Apple Silicon workflow never runs on a pull request, so it has no docs-only path.
const CI_IF_NO_DOCS_PATH = "${{ !cancelled() && steps.test.outcome != 'skipped' }}";

const REPORT_FLAG = '--outputFile.json=vitest-report.json';

describe('every test job runs the skip check', () => {
  for (const [name, key, expectedIf, file] of [
    ['test (windows)', 'windows', CI_IF, 'ci.yml'],
    ['test (macos)', 'macos', CI_IF, 'ci.yml'],
    ['test (macos-arm64)', 'macos', CI_IF_NO_DOCS_PATH, 'apple-silicon.yml'],
  ] as const) {
    const ci = read(`.github/workflows/${file}`);

    it(`${name} writes the report and checks it against the ${key} baseline`, () => {
      const job = jobByName(ci, name);
      expect(job).toContain(`run: npm test -- --reporter=default --reporter=json ${REPORT_FLAG}`);
      expect(job).toMatch(/- name: skip check\n/);
      expect(job).toContain(`run: node scripts/check-skips.mjs vitest-report.json ${key}\n`);
      expect(job.indexOf('- name: skip check')).toBeGreaterThan(job.indexOf(REPORT_FLAG));
      expectGatingStep(skipCheckStep(job), key, expectedIf);
    });

    it(`${name} checks the Go skips against the ${key} baseline`, () => {
      const docsPath = expectedIf === CI_IF ? "env.DOCS_ONLY != 'true'" : null;
      expect(goStepIn(jobByName(ci, name))).toBe(goSkipCheckStep(key, docsPath));
    });
  }
});

describe('release.yml runs the skip check before anything publishes', () => {
  const release = read('.github/workflows/release.yml');
  const gate = jobByName(release, 'gate');

  it('publishes in a job that needs the gate', () => {
    expect(gate).not.toContain('npm publish');
    const publishing = release.slice(release.indexOf('\n  release:\n'));
    expect(publishing).toMatch(/^\n {2}release:\n {4}needs: \[ref, render-helper, gate\]\n/);
    expect(publishing).toContain('npm publish --provenance');
  });

  it('writes the report, then checks it against the windows baseline', () => {
    const report = gate.indexOf(REPORT_FLAG);
    const check = gate.indexOf('run: node scripts/check-skips.mjs vitest-report.json windows\n');
    expect(report).toBeGreaterThan(-1);
    expect(check).toBeGreaterThan(report);
    expectGatingStep(skipCheckStep(gate), 'windows', null);
  });

  it('checks the Go skips', () => {
    expect(goStepIn(gate)).toBe(goSkipCheckStep('windows', null));
  });
});
