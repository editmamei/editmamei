import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  baselineFor,
  compareSkips,
  countGoSkips,
  countSkips,
  escapeData,
} from '../../scripts/check-skips.mjs';

const ROOT = join('/', 'repo');
const REPO_ROOT = resolve(__dirname, '..', '..');

// A file that is still held for a moment on Windows must not fail the clean-up.
const remove = (dir: string) =>
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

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
    // A drive path is absolute only on Windows; elsewhere it is kept whole, which still fails
    // closed because no baseline key looks like that.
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

describe('countGoSkips', () => {
  const lines = (...events: object[]) => events.map((e) => JSON.stringify(e)).join('\n') + '\n';

  it('counts skipped tests per package, subtests included', () => {
    const counts = countGoSkips(
      lines(
        { Action: 'run', Package: 'core', Test: 'TestA' },
        { Action: 'output', Package: 'core', Test: 'TestA', Output: '--- SKIP: TestA' },
        { Action: 'skip', Package: 'core', Test: 'TestA' },
        { Action: 'skip', Package: 'core', Test: 'TestB/sub' },
        { Action: 'pass', Package: 'core', Test: 'TestB' },
        { Action: 'pass', Package: 'core' },
        { Action: 'pass', Package: 'core/raw', Test: 'TestC' }
      )
    );
    expect(counts).toEqual({ core: 2 });
  });

  it('leaves out a package with no test files, which also reports a skip', () => {
    const counts = countGoSkips(
      lines(
        { Action: 'skip', Package: 'core/internal/empty' },
        { Action: 'pass', Package: 'core', Test: 'TestA' }
      )
    );
    expect(counts).toEqual({});
  });

  it('reads a report with Windows line endings', () => {
    const report = lines({ Action: 'skip', Package: 'core', Test: 'TestA' });
    expect(countGoSkips(report.replace(/\n/g, '\r\n'))).toEqual({ core: 1 });
  });

  it('rejects output that is not go test -json', () => {
    expect(() => countGoSkips('ok  \tcore\t0.4s\n')).toThrow(/not JSON/);
  });

  it('rejects a report in which no test ran', () => {
    expect(() => countGoSkips('')).toThrow(/no tests/);
    expect(() => countGoSkips(lines({ Action: 'skip', Package: 'core' }))).toThrow(/no tests/);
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
    expect(() => baselineFor({ jobs: {} }, 'linux')).toThrow(/no "jobs" entry for job "linux"/);
  });

  it('reads the Go counts from their own section, never from the Vitest ones', () => {
    expect(baselineFor({ jobs: {}, go: { windows: { core: 1 } } }, 'windows', 'go')).toEqual({
      core: 1,
    });
    expect(() => baselineFor({ jobs: { windows: {} } }, 'windows', 'go')).toThrow(
      /no "go" entry for job "windows"/
    );
  });
});

// CI reads only the exit code, so these run the script the way the workflow does, against the
// checked-in baseline.
describe('the script with --go', () => {
  function run(report: string | null, ...args: string[]) {
    const dir = mkdtempSync(join(tmpdir(), 'check-skips-'));
    try {
      const file = join(dir, 'report.json');
      if (report !== null) writeFileSync(file, report);
      const script = join(REPO_ROOT, 'scripts', 'check-skips.mjs');
      const res = spawnSync(process.execPath, [script, file, ...args], { encoding: 'utf8' });
      return { code: res.status, out: res.stdout };
    } finally {
      remove(dir);
    }
  }
  const pass = '{"Action":"pass","Package":"editmamei-core","Test":"TestA"}\n';
  const skip = '{"Action":"skip","Package":"editmamei-core/not-listed","Test":"TestB"}\n';

  it('exits 1 and names the package when a Go test skips outside the baseline', () => {
    const { code, out } = run(pass + skip, 'windows', '--go');
    expect(out).toContain('editmamei-core/not-listed: 1 skipped, baseline 0');
    expect(out).toContain('set go.windows in');
    expect(code).toBe(1);
  });

  it('exits 1 on a report with no tests and on a missing report', () => {
    // The line as well as the code: a crash exits 1 too.
    const empty = run('', 'windows', '--go');
    expect(empty.out).toContain('::error title=Skip check::the report lists no tests');
    expect(empty.code).toBe(1);
    const missing = run(null, 'windows', '--go');
    expect(missing.out).toMatch(/^::error title=Skip check::ENOENT/);
    expect(missing.code).toBe(1);
  });

  it('exits 2 on an unknown flag rather than checking the wrong counts', () => {
    expect(run(pass, 'windows', '--golang').code).toBe(2);
  });

  it('exits 0 when the skips are the ones the baseline records', () => {
    const { go } = JSON.parse(
      readFileSync(join(__dirname, '..', 'skip-baseline.json'), 'utf8')
    ) as { go: Record<string, Record<string, number>> };
    const recorded = Object.entries(go.windows).flatMap(([Package, n]) =>
      Array.from({ length: n }, (_, i) =>
        JSON.stringify({ Action: 'skip', Package, Test: `Test${i}` })
      )
    );
    const { code, out } = run(pass + recorded.map((l) => l + '\n').join(''), 'windows', '--go');
    expect(out).toContain('Skipped Go tests match the baseline for "windows"');
    expect(code).toBe(0);
  });
});

// A script that does not see that it was started directly does nothing and exits 0, which a job reads
// as a pass. Each of these fails on the input given, so silence shows.
describe('a CI check started through a linked folder', () => {
  it.each([
    ['check-skips.mjs', ['no-report.json', 'windows'], {}, '::error title=Skip check::'],
    [
      'check-release-ref.mjs',
      [],
      { REF: 'refs/heads/other', DRY_RUN: 'true' },
      '::error title=Release ref::',
    ],
    [
      'check-pr-hygiene.mjs',
      [],
      { PR_TITLE: 'fix: x', PR_BODY: 'Claude-Session: 1' },
      '::error title=PR hygiene::',
    ],
  ])('%s still checks', (script, args, env, line) => {
    const dir = mkdtempSync(join(tmpdir(), 'check-linked-'));
    try {
      symlinkSync(join(REPO_ROOT, 'scripts'), join(dir, 'scripts'), 'junction');
      const res = spawnSync(process.execPath, [join(dir, 'scripts', script), ...args], {
        encoding: 'utf8',
        env: { ...process.env, ...env },
      });
      expect(res.stdout).toContain(line);
      expect(res.status).toBe(1);
    } finally {
      remove(dir);
    }
  });
});

describe('tests/skip-baseline.json', () => {
  const baseline = JSON.parse(
    readFileSync(join(__dirname, '..', 'skip-baseline.json'), 'utf8')
  ) as {
    jobs: Record<string, Record<string, unknown>>;
    go: Record<string, Record<string, unknown>>;
  };

  it('has an entry for each CI test job', () => {
    expect(Object.keys(baseline.jobs).sort()).toEqual(['macos', 'windows']);
    expect(Object.keys(baseline.go).sort()).toEqual(['macos', 'windows']);
  });

  it('holds only positive whole counts keyed by test file', () => {
    for (const counts of Object.values(baseline.jobs)) {
      for (const [file, n] of Object.entries(counts)) {
        expect(file).toMatch(/^tests\/.+\.test\.ts$/);
        expect(Number.isInteger(n) && (n as number) > 0).toBe(true);
      }
    }
  });

  it('holds only positive whole Go counts keyed by package', () => {
    for (const counts of Object.values(baseline.go)) {
      for (const [pkg, n] of Object.entries(counts)) {
        expect(pkg).toMatch(/^editmamei-core(\/|$)/);
        expect(Number.isInteger(n) && (n as number) > 0).toBe(true);
      }
    }
  });
});
