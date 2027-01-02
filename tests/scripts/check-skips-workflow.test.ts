import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

// The skip check gates nothing if its step is dropped, disabled in place (an `if:` or
// `continue-on-error`), loses its report, or compares a job with another job's baseline, and
// every one of those edits leaves CI green. These pin the wiring.

const REPO_ROOT = resolve(__dirname, '..', '..');
const read = (rel: string) => readFileSync(join(REPO_ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

/** The workflow's jobs, each with its whole text from its key line on. */
function jobs(workflow: string): { key: string; text: string }[] {
  const all = workflow.slice(workflow.indexOf('\njobs:\n'));
  return all
    .split(/\n(?= {2}[a-z][a-z0-9-]*:\n)/)
    .slice(1)
    .map((text) => ({ key: text.trim().split(':')[0], text: text + '\n' }));
}

/** The job with this rendered `name:`, which is what a merge rule matches. */
function jobByName(workflow: string, name: string): string {
  const job = jobs(workflow).find((j) => j.text.includes(`\n    name: ${name}\n`));
  expect(job, `a job named "${name}"`).toBeDefined();
  return job!.text;
}

function jobByKey(workflow: string, key: string): string {
  const job = jobs(workflow).find((j) => j.key === key);
  expect(job, `a job "${key}"`).toBeDefined();
  return job!.text;
}

/** A failed job or step that is told to go on reports a green check. */
function expectNothingIgnoresFailure(job: string) {
  expect(job).not.toMatch(/^\s+(?:- )?continue-on-error:/m);
}

/** The named step, up to the next step or job, without the comments and blank lines that close it. */
function stepIn(text: string, name: string): string {
  const at = text.indexOf(`      - name: ${name}\n`);
  expect(at, `a ${name} step`).toBeGreaterThan(-1);
  const rest = text.slice(at);
  const end = rest.slice(1).search(/\n(?: {6}- | {2}[a-z])/);
  const step = end === -1 ? rest : rest.slice(0, end + 2);
  return step.replace(/(?:[ \t]*(?:#.*)?\n)+$/, '\n').replace(/\n+$/, '\n');
}

/** A step that runs and can fail: no `continue-on-error`, and any `if:` is exactly `expectedIf`. */
function expectGatingStep(step: string, key: string, expectedIf: string | null) {
  expect(step).not.toMatch(/continue-on-error/);
  expect(step).toMatch(
    new RegExp(`\\n {6,8}run: node scripts/check-skips\\.mjs vitest-report\\.json ${key}\\n$`)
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
      expectGatingStep(stepIn(job, 'skip check'), key, expectedIf);
      expectNothingIgnoresFailure(job);
    });

    it(`${name} checks the Go skips against the ${key} baseline`, () => {
      const docsPath = expectedIf === CI_IF ? "env.DOCS_ONLY != 'true'" : null;
      expect(stepIn(jobByName(ci, name), 'go skip check')).toBe(goSkipCheckStep(key, docsPath));
    });
  }
});

describe('release.yml runs the skip check before anything publishes', () => {
  const release = read('.github/workflows/release.yml');
  // Its own job only: a step that moved to another one would no longer stop the publish.
  const gate = jobByKey(release, 'gate');

  it('publishes in a job that needs the gate', () => {
    expect(gate).not.toContain('npm publish');
    const publishing = jobByKey(release, 'release');
    expect(publishing).toMatch(/^ {2}release:\n {4}needs: \[ref, render-helper, gate\]\n/);
    expect(publishing).toContain('npm publish --provenance');
  });

  it('writes the report, then checks it against the windows baseline', () => {
    const report = gate.indexOf(REPORT_FLAG);
    const check = gate.indexOf('run: node scripts/check-skips.mjs vitest-report.json windows\n');
    expect(report).toBeGreaterThan(-1);
    expect(check).toBeGreaterThan(report);
    expectGatingStep(stepIn(gate, 'skip check'), 'windows', null);
    expectNothingIgnoresFailure(gate);
  });

  it('checks the Go skips', () => {
    expect(stepIn(gate, 'go skip check')).toBe(goSkipCheckStep('windows', null));
  });
});

describe('these checks catch an edit that stops a step from gating', () => {
  const ci = read('.github/workflows/ci.yml');
  const edited = (text: string, from: string, to: string) => {
    expect(text).toContain(from);
    return text.replace(from, to);
  };
  const RUN = 'run: node scripts/check-skips.mjs vitest-report.json windows\n';

  it('a continue-on-error after a blank line in the step', () => {
    const job = jobByName(
      edited(ci, RUN, `${RUN}\n        continue-on-error: true\n`),
      'test (windows)'
    );
    expect(() => expectGatingStep(stepIn(job, 'skip check'), 'windows', CI_IF)).toThrow();
  });

  it.each([
    ['before its name', '  test:\n', '  test:\n    continue-on-error: true\n'],
    ['after its name', 'windows-latest\n', 'windows-latest\n    continue-on-error: true\n'],
  ])('a continue-on-error on the Windows job, %s', (_, from, to) => {
    const job = jobByName(edited(ci, from, to), 'test (windows)');
    expect(() => expectNothingIgnoresFailure(job)).toThrow();
  });

  it('a skip check that moved to another job of the release', () => {
    const release = read('.github/workflows/release.yml');
    const step = `      - name: skip check\n        ${RUN}`;
    const moved = edited(edited(release, step, ''), '\n  registry:\n', `\n${step}\n  registry:\n`);
    expect(moved).toContain(step);
    expect(() => stepIn(jobByKey(moved, 'gate'), 'skip check')).toThrow();
  });
});
