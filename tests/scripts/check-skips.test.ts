import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { baselineFor, compareSkips, countSkips, escapeData } from '../../scripts/check-skips.mjs';

const ROOT = join('/', 'repo');

function report(files: Record<string, string[]>) {
  return {
    testResults: Object.entries(files).map(([name, statuses]) => ({
      name: join(ROOT, name),
      assertionResults: statuses.map((status) => ({ status })),
    })),
  };
}

describe('countSkips', () => {
  it('counts every status that is not a run, per repo-relative file', () => {
    const counts = countSkips(
      report({
        'tests/a.test.ts': ['passed', 'skipped', 'todo', 'pending'],
        'tests/b.test.ts': ['passed', 'failed'],
      }),
      ROOT
    );
    expect(counts).toEqual({ 'tests/a.test.ts': 3 });
  });

  it('keys files with forward slashes whatever the platform', () => {
    const counts = countSkips(report({ 'tests/sub/c.test.ts': ['skipped'] }), ROOT);
    expect(Object.keys(counts)).toEqual(['tests/sub/c.test.ts']);
  });

  it('keys a Windows report, whose names use forward slashes, against a backslash root', () => {
    const counts = countSkips(
      {
        testResults: [
          {
            name: 'D:/a/repo/tests/w.test.ts',
            assertionResults: [{ status: 'skipped' }],
          },
        ],
      },
      'D:\\a\\repo'
    );
    // path.relative only treats these as the same drive on Windows; elsewhere the key keeps the
    // root, which still fails closed because no baseline key looks like that.
    if (process.platform === 'win32') expect(counts).toEqual({ 'tests/w.test.ts': 1 });
    else expect(Object.keys(counts)).toHaveLength(1);
  });

  it('keeps a relative name as given', () => {
    const counts = countSkips(
      { testResults: [{ name: 'tests/r.test.ts', assertionResults: [{ status: 'skipped' }] }] },
      ROOT
    );
    expect(counts).toEqual({ 'tests/r.test.ts': 1 });
  });

  it('rejects something that is not a Vitest report', () => {
    expect(() => countSkips({}, ROOT)).toThrow(/testResults/);
  });

  it('rejects a report with no tests, which would otherwise read as nothing skipped', () => {
    expect(() => countSkips({ testResults: [] }, ROOT)).toThrow(/no tests/);
  });
});

describe('compareSkips', () => {
  const baseline = { 'tests/a.test.ts': 2 };

  it('passes on an exact match', () => {
    expect(compareSkips({ 'tests/a.test.ts': 2 }, baseline)).toEqual([]);
  });

  it('fails on a rise', () => {
    expect(compareSkips({ 'tests/a.test.ts': 3 }, baseline)).toEqual([
      { file: 'tests/a.test.ts', expected: 2, actual: 3 },
    ]);
  });

  it('fails on a drop, so a stale allowance cannot hide a later skip', () => {
    expect(compareSkips({ 'tests/a.test.ts': 1 }, baseline)).toEqual([
      { file: 'tests/a.test.ts', expected: 2, actual: 1 },
    ]);
  });

  it('fails on a skip in a file the baseline does not list', () => {
    expect(compareSkips({ ...baseline, 'tests/new.test.ts': 1 }, baseline)).toEqual([
      { file: 'tests/new.test.ts', expected: 0, actual: 1 },
    ]);
  });

  it('fails when a listed file no longer skips at all', () => {
    expect(compareSkips({}, baseline)).toEqual([
      { file: 'tests/a.test.ts', expected: 2, actual: 0 },
    ]);
  });
});

describe('escapeData', () => {
  it('keeps a test path from ending or adding a workflow command', () => {
    expect(escapeData('a%b\r\n::error::x')).toBe('a%25b%0D%0A::error::x');
  });
});

describe('baselineFor', () => {
  it('returns the entry for a known job', () => {
    expect(baselineFor({ jobs: { windows: { 'x.test.ts': 1 } } }, 'windows')).toEqual({
      'x.test.ts': 1,
    });
  });

  it('throws for a job the baseline does not name, rather than treating it as empty', () => {
    expect(() => baselineFor({ jobs: {} }, 'linux')).toThrow(/linux/);
  });
});

describe('tests/skip-baseline.json', () => {
  const baseline = JSON.parse(
    readFileSync(join(__dirname, '..', 'skip-baseline.json'), 'utf8')
  ) as { jobs: Record<string, Record<string, unknown>> };

  it('has an entry for each CI test job', () => {
    expect(Object.keys(baseline.jobs).sort()).toEqual(['macos', 'windows']);
  });

  it('holds only positive whole counts keyed by test file', () => {
    for (const counts of Object.values(baseline.jobs)) {
      for (const [file, n] of Object.entries(counts)) {
        expect(file).toMatch(/^tests\/.+\.test\.ts$/);
        expect(Number.isInteger(n) && (n as number) > 0).toBe(true);
      }
    }
  });
});
