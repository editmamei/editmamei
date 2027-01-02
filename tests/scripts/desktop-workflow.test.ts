import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const workflow = readFileSync(join(REPO_ROOT, '.github', 'workflows', 'desktop.yml'), 'utf8');

const ALL_THREE =
  '[{"name":"windows","os":"windows-latest"},{"name":"macos-arm64","os":"macos-15"},{"name":"linux-x64","os":"ubuntu-22.04"}]';
const APPLE_SILICON = '[{"name":"macos-arm64","os":"macos-15"}]';
const NO_MAC =
  '[{"name":"windows","os":"windows-latest"},{"name":"linux-x64","os":"ubuntu-22.04"}]';

/** The `changes` job's shell step, exactly as the workflow runs it. */
function changesScript(): string {
  const job = workflow.slice(workflow.indexOf('\n  changes:\n'), workflow.indexOf('\n  checks:\n'));
  const lines = job.slice(job.indexOf('        run: |\n') + '        run: |\n'.length).split('\n');
  return lines
    .filter((l) => l.startsWith('          ') || l.trim() === '')
    .map((l) => l.slice(10))
    .join('\n');
}

interface Case {
  event: 'pull_request' | 'push' | 'workflow_dispatch' | 'schedule';
  /** Changed files: [filename, previous filename?]. */
  files?: Array<[string, string?]>;
  /** What the API reports as the file count (defaults to the list's length). */
  count?: number;
  /** The PR head the API reports (defaults to the event's head). */
  apiHead?: string;
  before?: string;
  /** Defaults to a `feat/desktop-*` branch, or `dev` for the weekly run. */
  ref?: string;
  /** The `only` input of a run by hand. */
  only?: string;
  /** Every gh call fails, as when the API is down. */
  ghFails?: boolean;
}

/** Runs the step as GitHub does (bash -eo pipefail) and returns its exit status and outputs. */
function runStep(c: Case): {
  status: number | null;
  outputs: Record<string, string>;
  summary: string;
  stderr: string;
} {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-changes-'));
  try {
    const files = c.files ?? [];
    const lines = (l: string[]) => (l.length ? l.join('\n') + '\n' : '');
    writeFileSync(
      join(dir, 'with-previous.txt'),
      lines(files.flatMap(([f, p]) => (p ? [f, p] : [f])))
    );
    writeFileSync(join(dir, 'names.txt'), lines(files.map(([f]) => f)));
    const count = c.count ?? files.length;
    // A stand-in for the gh CLI, answering only the calls the step makes: `gh api <endpoint> [--paginate] -q <query>`.
    const gh = c.ghFails
      ? 'gh() { return 1; }\n'
      : `gh() {
  local ep="$2" q="\${@: -1}"
  case "$ep" in
    */pulls/*/files) if [[ $q == *previous_filename* ]]; then cat with-previous.txt; else cat names.txt; fi ;;
    */pulls/*) if [ "$q" = .changed_files ]; then echo ${count}; else echo ${c.apiHead ?? 'head'}; fi ;;
    */compare/*) if [[ $q == *previous_filename* ]]; then cat with-previous.txt; else echo ${count}; fi ;;
  esac
}
`;
    writeFileSync(join(dir, 'step.sh'), gh + changesScript());
    const out = join(dir, 'output.txt');
    writeFileSync(out, '');
    const summary = join(dir, 'summary.md');
    writeFileSync(summary, '');
    const r = spawnSync('bash', ['-eo', 'pipefail', 'step.sh'], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...process.env,
        GITHUB_OUTPUT: out,
        GITHUB_STEP_SUMMARY: summary,
        EVENT: c.event,
        REPO: 'o/r',
        PR: '1',
        HEAD_SHA: 'head',
        BEFORE: c.before ?? '1111111111111111111111111111111111111111',
        AFTER: '2222222222222222222222222222222222222222',
        REF: c.ref ?? (c.event === 'schedule' ? 'refs/heads/dev' : 'refs/heads/feat/desktop-x'),
        ONLY: c.only ?? '',
      },
    });
    const outputs = Object.fromEntries(
      readFileSync(out, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])
    );
    return {
      status: r.status,
      outputs,
      summary: readFileSync(summary, 'utf8'),
      stderr: r.stderr,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function run(c: Case): Record<string, string> {
  const { status, outputs, stderr } = runStep(c);
  expect(status, stderr).toBe(0);
  return outputs;
}

/** The jobs that a run by hand with this choice has, one for each leg of the matrices that can change. */
function jobsOf(only: string): string[] {
  const outputs = run({ event: 'workflow_dispatch', ref: 'refs/heads/feat/desktop-x', only });
  const build = { result: 'success' };
  const value = (expression: string): unknown =>
    new Function(
      'inputs',
      'github',
      'needs',
      'cancelled',
      'contains',
      'fromJSON',
      `return (${expression});`
    )(
      { only },
      { event_name: 'workflow_dispatch', ref: 'refs/heads/feat/desktop-x' },
      { changes: { outputs }, build },
      () => false,
      (list: string, one: string) => list.includes(one),
      JSON.parse
    );
  const jobs = workflow
    .slice(workflow.indexOf('\njobs:\n'))
    .split(/\n(?= {2}[a-z][\w-]*:\n)/)
    .slice(1);
  return jobs
    .flatMap((job) => {
      const id = /^ {2}([\w-]+):/.exec(job)![1]!;
      const when = /\n {4}if: (?:\$\{\{ (.*) \}\}|(.*))\n/.exec(job);
      const runs = !when || !!value(when[1] ?? when[2]!);
      if (id === 'build' && !runs) build.result = 'skipped';
      if (!runs) return [];
      const legs = /\n {8}include: \$\{\{ (.*) \}\}\n/.exec(job)?.[1];
      return legs ? (value(legs) as { name: string }[]).map((l) => `${id} ${l.name}`) : [id];
    })
    .filter((name) => name !== 'changes')
    .sort();
}

describe('desktop workflow: a build and its Apple Silicon checks as two runs', () => {
  it('have every job of the full run between them, and none twice', () => {
    const build = jobsOf('no-apple-silicon-checks');
    const checks = jobsOf('apple-silicon');
    expect(checks).toEqual([
      'panel-isolation macos-arm64',
      'remote-macos',
      'render-helper macos-arm64',
    ]);
    expect(build).toEqual(expect.arrayContaining(['build', 'nix', 'checks']));
    expect([...build, ...checks].sort()).toEqual(jobsOf('all'));
  });

  it('the build says which checks are owed, and no other run does', () => {
    const summary = (only: string) =>
      runStep({ event: 'workflow_dispatch', ref: 'refs/heads/feat/desktop-x', only }).summary;
    const said = summary('no-apple-silicon-checks');
    for (const name of [
      'remote control (macos)',
      'panel isolation (macos-arm64)',
      'render helper (macos-arm64)',
    ]) {
      expect(said).toContain(name);
    }
    expect(said).toContain('only: apple-silicon');
    expect(said).toContain('2222222222222222222222222222222222222222');
    expect(summary('all')).toBe('');
    expect(summary('apple-silicon')).toBe('');
  });

  it('can be chosen, and run at the same time', () => {
    expect(workflow).toMatch(
      /\n {8}options: \[all, no-apple-silicon-checks, render-helper, nix, apple-silicon\]\n/
    );
    expect(workflow).toContain("-${{ inputs.only || 'all' }}-");
  });
});

describe('desktop workflow: which platform-bound jobs a change runs', () => {
  it('an engine-only pull request runs neither the render helper nor a Mac', () => {
    const o = run({ event: 'pull_request', files: [['src/verbs/engine.ts'], ['go-core/main.go']] });
    expect(o).toEqual({ render_helper: 'false', panel: NO_MAC });
  });

  it('a pull request to the app asks for no Mac: the nightly run has them', () => {
    const o = run({ event: 'pull_request', files: [['desktop/src/lib/cli.ts']] });
    expect(o).toEqual({ render_helper: 'false', panel: NO_MAC });
  });

  it('a pull request to the render helper runs it', () => {
    const o = run({ event: 'pull_request', files: [['desktop/render-helper/src/main.rs']] });
    expect(o).toEqual({ render_helper: 'true', panel: NO_MAC });
  });

  it('a pull request to the workflow itself runs everything but the Mac', () => {
    const o = run({ event: 'pull_request', files: [['.github/workflows/desktop.yml']] });
    expect(o).toEqual({ render_helper: 'true', panel: NO_MAC });
  });

  it('a file moved out of the render helper counts by its old path', () => {
    const o = run({
      event: 'pull_request',
      files: [['src/moved.rs', 'desktop/render-helper/src/old.rs']],
    });
    expect(o).toEqual({ render_helper: 'true', panel: NO_MAC });
  });

  it('runs everything but the Mac when the file list is shorter than the count the API gives', () => {
    const o = run({ event: 'pull_request', files: [['src/a.ts']], count: 2 });
    expect(o).toEqual({ render_helper: 'true', panel: NO_MAC });
  });

  it('runs everything but the Mac when the pull request head moved on since the event', () => {
    const o = run({ event: 'pull_request', files: [['src/a.ts']], apiHead: 'newer' });
    expect(o).toEqual({ render_helper: 'true', panel: NO_MAC });
  });

  it('runs everything but the Mac when the file list is empty', () => {
    const o = run({ event: 'pull_request', files: [] });
    expect(o).toEqual({ render_helper: 'true', panel: NO_MAC });
  });

  it('a push to a desktop branch runs the macOS panel leg on Apple Silicon', () => {
    const o = run({ event: 'push', files: [['desktop/src/lib/cli.ts']] });
    expect(o).toEqual({ render_helper: 'false', panel: ALL_THREE });
  });

  it('a push to dev asks for no Mac, whatever it changes: the nightly run has them', () => {
    for (const f of ['desktop/src/lib/cli.ts', '.github/workflows/desktop.yml']) {
      const o = run({ event: 'push', ref: 'refs/heads/dev', files: [[f]] });
      expect(o.panel, f).toBe(NO_MAC);
    }
  });

  it('the nightly part runs the Apple Silicon jobs and nothing else', () => {
    const o = run({ event: 'workflow_dispatch', ref: 'refs/heads/dev', only: 'apple-silicon' });
    expect(o).toEqual({ render_helper: 'true', panel: APPLE_SILICON });
  });

  it('an engine-only push skips them too', () => {
    const o = run({ event: 'push', files: [['src/a.ts']] });
    expect(o).toEqual({ render_helper: 'false', panel: NO_MAC });
  });

  it('a push to a new branch (no earlier commit) runs everything', () => {
    const o = run({
      event: 'push',
      files: [['src/a.ts']],
      before: '0000000000000000000000000000000000000000',
    });
    expect(o).toEqual({ render_helper: 'true', panel: ALL_THREE });
  });

  it('a push the compare API may have cut short (300 files) runs everything', () => {
    const o = run({ event: 'push', files: [['src/a.ts']], count: 300 });
    expect(o).toEqual({ render_helper: 'true', panel: ALL_THREE });
  });

  it('a change to an engine file the app pages import runs the macOS panel leg', () => {
    for (const f of ['src/core/tool-groups.ts', 'src/verbs/verb-names.ts']) {
      expect(run({ event: 'push', files: [[f]] }), f).toEqual({
        render_helper: 'false',
        panel: ALL_THREE,
      });
    }
  });

  it('a push that moves a file out of the render helper counts by its old path', () => {
    const o = run({ event: 'push', files: [['src/moved.rs', 'desktop/render-helper/src/old.rs']] });
    expect(o).toEqual({ render_helper: 'true', panel: ALL_THREE });
  });

  it('a failing API call fails the step and writes no answer, so the jobs fall back to running everything', () => {
    for (const event of ['pull_request', 'push'] as const) {
      const { status, outputs } = runStep({ event, files: [['src/a.ts']], ghFails: true });
      expect(status, event).not.toBe(0);
      expect(outputs, event).toEqual({});
    }
  });

  it('only those exact engine files count: a test beside one does not', () => {
    const o = run({ event: 'push', files: [['src/core/tool-groups.test.ts']] });
    expect(o).toEqual({ render_helper: 'false', panel: NO_MAC });
  });

  it('the weekly run runs everything but Apple Silicon, which has a run of its own every night', () => {
    expect(run({ event: 'schedule' })).toEqual({ render_helper: 'true', panel: NO_MAC });
  });

  it('a run by hand runs everything, on dev too', () => {
    const o = run({ event: 'workflow_dispatch', ref: 'refs/heads/dev' });
    expect(o).toEqual({ render_helper: 'true', panel: ALL_THREE });
  });
});

describe('desktop workflow: the jobs follow the changes job, and run in full without its answer', () => {
  it('a weekly run checks everything in full, and an only-nix run starts no panel job', () => {
    expect(workflow).toMatch(/\n {2}schedule:\n {4}- cron: '23 5 \* \* 1'\n/);
    // Its own concurrency group, so a push to dev never cancels it.
    expect(workflow).toContain(
      "-${{ github.event_name == 'schedule' && 'weekly' || 'change' }}\n  cancel-in-progress: true"
    );
    expect(workflow).toContain(
      "if: ${{ !cancelled() && inputs.only != 'render-helper' && inputs.only != 'nix' }}"
    );
  });

  it('the changes job always runs', () => {
    const job = workflow.slice(
      workflow.indexOf('\n  changes:\n'),
      workflow.indexOf('\n  checks:\n')
    );
    expect(job).not.toMatch(/^ {4}if:/m);
  });

  it('the render helper skips only on an explicit "false"', () => {
    expect(workflow).toMatch(
      /render-helper:\n {4}name: render helper \(\$\{\{ matrix\.name \}\}\)\n {4}needs: changes\n {4}if: \$\{\{ !cancelled\(\) && inputs\.only != 'nix' && needs\.changes\.outputs\.render_helper != 'false' \}\}\n/
    );
  });

  it('the render helper leaves out only Apple Silicon on a pull request, on dev and weekly', () => {
    const m = workflow.match(
      /include: \$\{\{ fromJSON\(inputs\.only == 'apple-silicon' && '(\[.*?\])' \|\| \(inputs\.only == 'no-apple-silicon-checks' \|\| github\.event_name == 'pull_request' \|\| github\.event_name == 'schedule' \|\| \(github\.event_name == 'push' && github\.ref == 'refs\/heads\/dev'\)\) && '(\[.*?\])' \|\| '(\[.*?\])'\) \}\}\n/
    );
    expect(m, 'the render helper matrix picks its list by event').not.toBeNull();
    type Leg = { name: string; os: string; skip?: string };
    expect(m![1]).toBe(APPLE_SILICON);
    const pr = JSON.parse(m![2]) as Leg[];
    const other = JSON.parse(m![3]) as Leg[];
    expect(pr.map((l) => l.os)).not.toContain('macos-15');
    expect(pr.map((l) => l.name)).toContain('macos-x64');
    expect(other.filter((l) => l.name !== 'macos-arm64')).toEqual(pr);
    expect(other.find((l) => l.name === 'macos-arm64')).toEqual({
      name: 'macos-arm64',
      os: 'macos-15',
    });
  });

  it('a run of the Apple Silicon part starts no job for another platform', () => {
    for (const name of ['checks (windows)', 'clippy (linux)', 'build (${{ matrix.name }})']) {
      const job = workflow.slice(workflow.indexOf(`\n    name: ${name}\n`));
      expect(job.match(/\n {4}if: (.*)\n/)![1], name).toContain("inputs.only != 'apple-silicon'");
    }
  });

  it('remote control on a Mac runs exactly when the macOS panel leg does', () => {
    expect(workflow).toMatch(
      /\n {4}name: remote control \(macos\)\n {4}needs: changes\n {4}if: .*contains\(needs\.changes\.outputs\.panel \|\| 'macos', 'macos'\) \}\}\n/
    );
  });

  it('the panel matrix falls back to all three platforms', () => {
    expect(workflow).toContain(
      `include: \${{ fromJSON(needs.changes.outputs.panel || '${ALL_THREE}') }}`
    );
    expect(workflow).toContain(`panel: \${{ steps.diff.outputs.panel || '${ALL_THREE}' }}`);
    expect(workflow).toContain("render_helper: ${{ steps.diff.outputs.render_helper || 'true' }}");
  });
});
