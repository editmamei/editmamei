import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  LAST_START_MIN,
  RETRY_MIN,
  RUNS,
  follow,
  githubApi,
  judge,
  night,
  summary,
} from '../../scripts/apple-silicon-nightly.mjs';

const MINUTE = 60_000;

type Job = { name: string; conclusion: string | null; runner_name: string | null };
const ran = (name: string, conclusion: string): Job => ({ name, conclusion, runner_name: 'r1' });
const neverRan = (name: string): Job => ({ name, conclusion: 'cancelled', runner_name: '' });

describe('judge', () => {
  const red = { conclusion: 'failure' };

  it('a green run passed, whatever its jobs say', () => {
    expect(judge({ conclusion: 'success' }, [ran('a', 'success')]).state).toBe('passed');
  });

  it('a job that never got a runner is not a failure', () => {
    expect(judge(red, [ran('changes', 'success'), neverRan('mac'), ran('b', 'skipped')])).toEqual({
      state: 'no-runner',
      jobs: ['mac'],
    });
  });

  it('a failed job wins over one that never got a runner', () => {
    expect(judge(red, [neverRan('mac'), ran('tests', 'failure')])).toEqual({
      state: 'failed',
      jobs: ['tests'],
    });
  });

  it('a job cancelled while it ran is a failure', () => {
    expect(judge(red, [ran('tests', 'cancelled')])).toEqual({ state: 'failed', jobs: ['tests'] });
  });

  it('a red run whose jobs explain nothing is a failure', () => {
    expect(judge({ conclusion: 'startup_failure' }, [])).toEqual({
      state: 'failed',
      jobs: ['the run ended startup_failure'],
    });
  });
});

/** A clock whose sleeps pass at once, and a GitHub that ends attempt N with `attempts[N - 1]`. */
function world(attempts: Job[][]) {
  let now = 0;
  let attempt = 1;
  const calls: string[] = [];
  const startedAt: number[] = [];
  const jobsNow = () => attempts[Math.min(attempt, attempts.length) - 1];
  const deps = {
    ref: 'dev',
    log: () => {},
    clock: {
      now: () => now,
      sleep: async (ms: number) => {
        now += ms;
      },
    },
    github: {
      start: async (workflow: string, ref: string, inputs: object) => {
        calls.push(`start ${workflow} ${ref} ${JSON.stringify(inputs)}`);
        startedAt.push(now / MINUTE);
        return 7;
      },
      run: async () => ({
        status: 'completed',
        conclusion: jobsNow().every((j) => j.conclusion === 'success') ? 'success' : 'failure',
        run_attempt: attempt,
        html_url: 'https://example.invalid/7',
      }),
      jobs: async () => jobsNow(),
      again: async (id: number) => {
        calls.push(`again ${id}`);
        startedAt.push(now / MINUTE);
        attempt++;
      },
    },
  };
  return { deps, calls, startedAt };
}

const RUN = { workflow: 'w.yml', inputs: { only: 'apple-silicon' }, startMin: 0 };

describe('follow', () => {
  it('asks again while no runner comes, and passes when one does', async () => {
    const w = world([[neverRan('mac')], [neverRan('mac')], [ran('mac', 'success')]]);
    expect(await follow(RUN, w.deps)).toMatchObject({ state: 'passed', attempts: 3 });
    expect(w.calls).toEqual(['start w.yml dev {"only":"apple-silicon"}', 'again 7', 'again 7']);
    expect(w.startedAt[1] - w.startedAt[0]).toBeGreaterThanOrEqual(RETRY_MIN);
  });

  it('reports a failed job at once and never runs it again', async () => {
    const w = world([[ran('mac', 'failure')], [ran('mac', 'success')]]);
    expect(await follow(RUN, w.deps)).toMatchObject({
      state: 'failed',
      jobs: ['mac'],
      attempts: 1,
    });
    expect(w.calls).toHaveLength(1);
  });

  it('gives up when the night is over, and says it was not tested', async () => {
    const w = world([[neverRan('mac')]]);
    const result = await follow(RUN, w.deps);
    expect(result).toMatchObject({ state: 'no-runner', jobs: ['mac'] });
    expect(result.attempts).toBeGreaterThan(5);
    expect(Math.max(...w.startedAt)).toBeLessThanOrEqual(LAST_START_MIN);
  });

  it('does not read the earlier result as the new attempt', async () => {
    const w = world([[neverRan('mac')], [ran('mac', 'success')]]);
    const real = w.deps.github.run;
    let stale = 0;
    w.deps.github.run = async () => {
      const run = await real();
      // Right after `again`, GitHub still answers with attempt 1, completed.
      return run.run_attempt === 2 && stale++ < 2
        ? { ...run, run_attempt: 1, conclusion: 'failure' }
        : run;
    };
    expect(await follow(RUN, w.deps)).toMatchObject({ state: 'passed', attempts: 2 });
    expect(w.calls.filter((c) => c === 'again 7')).toHaveLength(1);
  });

  it('starts a staggered run later', async () => {
    const w = world([[ran('mac', 'success')]]);
    await follow({ ...RUN, startMin: 30 }, w.deps);
    expect(w.startedAt).toEqual([30]);
  });
});

describe('night', () => {
  it('one run that breaks is a failure of its own and hides no other', async () => {
    const w = world([[ran('mac', 'success')]]);
    const start = w.deps.github.start;
    w.deps.github.start = async (workflow, ref, inputs) => {
      if (workflow === 'bad.yml') throw new Error('answered 404');
      return start(workflow, ref, inputs);
    };
    const results = await night([{ ...RUN, workflow: 'bad.yml' }, RUN], w.deps);
    expect(results.map((r) => r.state)).toEqual(['failed', 'passed']);
    const text = summary(results);
    expect(text).toContain('bad.yml: FAILED (could not follow it: answered 404)');
    expect(text).toContain('w.yml: passed');
  });

  it('says plainly that a run without a runner was not tested', () => {
    expect(
      summary([{ workflow: 'w.yml', state: 'no-runner', jobs: ['mac'], attempts: 7, url: 'u' }])
    ).toBe('- w.yml: NOT TESTED, no runner came (mac), attempts: 7 u');
  });
});

describe('githubApi', () => {
  function api(answers: Array<{ status: number; body?: unknown } | Error>) {
    const seen: Array<{ url: string; init: RequestInit }> = [];
    const client = githubApi({
      repo: 'o/r',
      token: 't',
      sleep: async () => {},
      fetch: async (url: string, init: RequestInit) => {
        seen.push({ url, init });
        const a = answers[Math.min(seen.length, answers.length) - 1];
        if (a instanceof Error) throw a;
        return new Response(a.body === undefined ? null : JSON.stringify(a.body), {
          status: a.status,
        });
      },
    });
    return { client, seen };
  }

  it('starts a workflow and returns the run GitHub names', async () => {
    const { client, seen } = api([{ status: 200, body: { workflow_run_id: 42 } }]);
    expect(await client.start('w.yml', 'dev', { only: 'x' })).toBe(42);
    expect(seen[0].url).toBe('https://api.github.com/repos/o/r/actions/workflows/w.yml/dispatches');
    expect(JSON.parse(String(seen[0].init.body))).toEqual({
      ref: 'dev',
      inputs: { only: 'x' },
      return_run_details: true,
    });
  });

  it('fails when GitHub names no run: there would be nothing to follow', async () => {
    const { client } = api([{ status: 204 }]);
    await expect(client.start('w.yml', 'dev', {})).rejects.toThrow('without naming the run');
  });

  it('tries a network fault and a 5xx again, then gives up', async () => {
    const good = api([new Error('reset'), { status: 502 }, { status: 200, body: { id: 1 } }]);
    expect(await good.client.run(1)).toEqual({ id: 1 });
    const bad = api([{ status: 503 }]);
    await expect(bad.client.run(1)).rejects.toThrow('answered 503');
    expect(bad.seen).toHaveLength(5);
  });

  it('never repeats a refused call', async () => {
    const { client, seen } = api([{ status: 403 }]);
    await expect(client.again(1)).rejects.toThrow('answered 403');
    expect(seen).toHaveLength(1);
  });
});

const read = (name: string) =>
  readFileSync(resolve(__dirname, '..', '..', '.github', 'workflows', name), 'utf8').replace(
    /\r\n/g,
    '\n'
  );

describe('the workflows around the script', () => {
  it('each run names a workflow a hand can start, with inputs it takes', () => {
    for (const { workflow, inputs } of RUNS) {
      const text = read(workflow);
      const dispatch = text.slice(text.indexOf('\n  workflow_dispatch:'), text.indexOf('\njobs:'));
      expect(dispatch, workflow).toContain('\n  workflow_dispatch:');
      for (const [key, value] of Object.entries(inputs)) {
        expect(dispatch, `${workflow} takes ${key}`).toContain(`\n      ${key}:\n`);
        if (key === 'only')
          expect(dispatch).toMatch(new RegExp(`options: \\[.*\\b${value}\\b.*\\]`));
      }
    }
  });

  it('a part run has a concurrency group of its own, so it and a push never cancel each other', () => {
    for (const { workflow, inputs } of RUNS) {
      if (!('only' in inputs)) continue;
      expect(read(workflow), workflow).toMatch(
        /\n {2}group: .*\$\{\{ inputs\.only \|\| 'all' \}\}/
      );
    }
  });

  it('only a run by hand asks for the Apple Silicon jobs of the engine, GIMP and PhotoCraft', () => {
    expect(read('apple-silicon.yml')).toMatch(/\non:\n {2}workflow_dispatch:\n\n/);
    for (const name of ['gimp.yml', 'photocraft.yml']) {
      expect(read(name), name).toMatch(
        /\n {4}if: github\.event_name == 'workflow_dispatch'\n {4}runs-on: macos-latest\n/
      );
      expect(read(name).match(/runs-on: macos/g), name).toHaveLength(1);
    }
  });

  it('runs every night, may start runs, and outlasts the last attempt', () => {
    const nightly = read('apple-silicon-nightly.yml');
    expect(nightly).toMatch(/\n {2}schedule:\n {4}- cron: '\d+ \d+ \* \* \*'\n/);
    expect(nightly).toContain('\n  actions: write');
    expect(nightly).not.toMatch(/continue-on-error/);
    const limit = Number(nightly.match(/timeout-minutes: (\d+)/)![1]);
    // The slowest run may wait 15 minutes for a runner and then take its whole time limit.
    expect(limit).toBeGreaterThanOrEqual(LAST_START_MIN + 15 + 45);
    expect(limit).toBeLessThanOrEqual(360);
  });
});
