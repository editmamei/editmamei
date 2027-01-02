import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  END_MIN,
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

  it('a green run passed only when a check ran', () => {
    const green = { conclusion: 'success' };
    expect(judge(green, [ran('changes', 'success'), ran('mac', 'success')]).state).toBe('passed');
    expect(judge(green, [ran('changes', 'success'), ran('mac', 'skipped')])).toEqual({
      state: 'failed',
      jobs: ['the run is green, but no check ran'],
    });
  });

  it('a job that never got a runner is not a failure', () => {
    expect(judge(red, [ran('changes', 'success'), neverRan('mac'), ran('b', 'skipped')])).toEqual({
      state: 'no-runner',
      jobs: ['mac'],
    });
  });

  it('a failed job wins over one that never got a runner, and both are named', () => {
    expect(judge(red, [neverRan('mac'), ran('tests', 'failure')])).toEqual({
      state: 'failed',
      jobs: ['mac: not tested, no runner came', 'tests'],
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
        // A lost end time then fails the test, and does not hang it.
        if (now > 2 * END_MIN * MINUTE) throw new Error('the clock ran far past the night');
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

  it('starts no attempt after the last start, and one exactly on it', async () => {
    // The first attempt ends after `took` minutes; the second would start RETRY_MIN later.
    const starts = async (took: number) => {
      const w = world([[neverRan('mac')], [ran('mac', 'success')]]);
      const real = w.deps.github.run;
      w.deps.github.run = async () =>
        w.deps.clock.now() < took * MINUTE ? { ...(await real()), status: 'queued' } : real();
      await follow(RUN, w.deps);
      return w.startedAt.length;
    };
    const lastEnd = LAST_START_MIN - RETRY_MIN;
    expect(await starts(lastEnd - 1)).toBe(2);
    expect(await starts(lastEnd)).toBe(2);
    expect(await starts(lastEnd + 1)).toBe(1);
  });

  it('reports a run that never ends before the job itself runs out of time', async () => {
    const w = world([[ran('mac', 'success')]]);
    const real = w.deps.github.run;
    w.deps.github.run = async () => ({ ...(await real()), status: 'in_progress' });
    expect(await follow(RUN, w.deps)).toMatchObject({
      state: 'failed',
      jobs: ['no result when the night ended'],
      url: 'https://example.invalid/7',
    });
    expect(w.deps.clock.now() / MINUTE).toBeLessThanOrEqual(END_MIN + 1);
  });

  it('reports a run whose new attempt never shows up', async () => {
    const w = world([[neverRan('mac')]]);
    w.deps.github.again = async () => {};
    expect(await follow(RUN, w.deps)).toMatchObject({
      state: 'failed',
      jobs: ['no result when the night ended'],
    });
  });

  it('a GitHub that does not answer for a while is not a failed check', async () => {
    const w = world([[ran('mac', 'success')]]);
    const { run, jobs } = w.deps.github;
    let faults = 0;
    w.deps.github.run = async () => {
      if (faults++ < 10) throw new Error('answered 503');
      return run();
    };
    w.deps.github.jobs = async () => {
      if (faults++ < 13) throw new Error('answered 502');
      return jobs();
    };
    expect(await follow(RUN, w.deps)).toMatchObject({ state: 'passed', attempts: 1 });
  });

  it('goes on when a new attempt started though the request for it seemed to fail', async () => {
    const w = world([[neverRan('mac')], [ran('mac', 'success')]]);
    const { again } = w.deps.github;
    w.deps.github.again = async (id) => {
      await again(id);
      throw new Error('answered 403');
    };
    expect(await follow(RUN, w.deps)).toMatchObject({ state: 'passed', attempts: 2 });
  });

  it('asks for a new attempt again when GitHub was down for the first request', async () => {
    const w = world([[neverRan('mac')], [ran('mac', 'success')]]);
    const { again, run } = w.deps.github;
    let down = 2;
    w.deps.github.again = async (id) => {
      if (down > 0) throw new Error('answered 503');
      return again(id);
    };
    w.deps.github.run = async () => {
      if (down < 2 && down-- > 0) throw new Error('answered 503');
      return run();
    };
    const sleep = w.deps.clock.sleep;
    w.deps.clock.sleep = async (ms) => {
      if (ms === RETRY_MIN * MINUTE && down === 2) down = 1;
      await sleep(ms);
    };
    expect(await follow(RUN, w.deps)).toMatchObject({ state: 'passed', attempts: 2 });
  });

  it('goes on when the run is going again though the request for it seemed to fail', async () => {
    const w = world([[neverRan('mac')], [ran('mac', 'success')]]);
    const { again, run } = w.deps.github;
    let going = 0;
    w.deps.github.again = async (id) => {
      w.calls.push('asked');
      await again(id);
      going = 2;
      throw new Error('answered 502');
    };
    // For a moment GitHub gives the run as queued, still under its earlier attempt.
    w.deps.github.run = async () =>
      going-- > 0 ? { ...(await run()), run_attempt: 1, status: 'queued' } : run();
    expect(await follow(RUN, w.deps)).toMatchObject({ state: 'passed', attempts: 2 });
    expect(w.calls.filter((c) => c === 'asked')).toHaveLength(1);
  });

  it('never runs a failed job again after two faults in a row', async () => {
    // The request arrives, its answer does not, and the run can't be read right after either.
    const w = world([[neverRan('mac')], [ran('mac', 'failure')], [ran('mac', 'success')]]);
    const { again, run } = w.deps.github;
    let down = false;
    w.deps.github.again = async (id) => {
      await again(id);
      down = true;
      throw new Error('answered 502');
    };
    w.deps.github.run = async () => {
      if (!down) return run();
      down = false;
      throw new Error('answered 503');
    };
    expect(await follow(RUN, w.deps)).toMatchObject({
      state: 'failed',
      jobs: ['mac'],
      attempts: 2,
    });
    expect(w.calls.filter((c) => c === 'again 7')).toHaveLength(1);
  });

  it('keeps the link, and that no runner came, when every new attempt is refused', async () => {
    const w = world([[neverRan('mac')]]);
    w.deps.github.again = async () => {
      throw new Error('answered 403');
    };
    const result = await follow(RUN, w.deps);
    expect(result).toEqual({
      workflow: 'w.yml',
      url: 'https://example.invalid/7',
      attempts: 1,
      state: 'no-runner',
      jobs: ['mac', 'no new attempt, the last GitHub error: answered 403'],
    });
    expect(w.deps.clock.now() / MINUTE).toBeLessThanOrEqual(LAST_START_MIN);
  });

  it('names the last GitHub error when the night ends without an answer', async () => {
    const w = world([[ran('mac', 'success')]]);
    w.deps.github.run = async () => {
      throw new Error('answered 503');
    };
    expect(await follow(RUN, w.deps)).toMatchObject({
      state: 'failed',
      jobs: ['no result when the night ended', 'the last GitHub error: answered 503'],
    });
  });

  it('keeps asking GitHub to start the run while it does not answer', async () => {
    const w = world([[ran('mac', 'success')]]);
    const { start } = w.deps.github;
    let faults = 0;
    w.deps.github.start = async (...args) => {
      if (faults++ < 3) throw new Error('answered 503');
      return start(...args);
    };
    expect(await follow(RUN, w.deps)).toMatchObject({ state: 'passed' });
    expect(w.startedAt).toEqual([3 * RETRY_MIN]);
  });

  it('stops asking for the start when GitHub refuses it, or after the last start', async () => {
    const asks = async (error: Error) => {
      const w = world([]);
      let asked = 0;
      w.deps.github.start = async () => {
        asked++;
        throw error;
      };
      await expect(follow(RUN, w.deps)).rejects.toThrow('answered');
      expect(w.deps.clock.now() / MINUTE).toBeLessThanOrEqual(LAST_START_MIN);
      return asked;
    };
    expect(await asks(Object.assign(new Error('answered 404'), { refused: true }))).toBe(1);
    expect(await asks(new Error('answered 503'))).toBeGreaterThan(5);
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
      if (workflow === 'bad.yml') throw Object.assign(new Error('answered 404'), { refused: true });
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
  type Answer = { status: number; body?: unknown; headers?: Record<string, string> };
  function api(answers: Array<Answer | Error>) {
    const waits: number[] = [];
    const seen: Array<{ url: string; init: RequestInit }> = [];
    const client = githubApi({
      repo: 'o/r',
      token: 't',
      sleep: async (ms: number) => void waits.push(ms),
      fetch: async (url: string, init: RequestInit) => {
        seen.push({ url, init });
        const a = answers[Math.min(seen.length, answers.length) - 1];
        if (a instanceof Error) throw a;
        return new Response(a.body === undefined ? null : JSON.stringify(a.body), {
          status: a.status,
          headers: a.headers,
        });
      },
    });
    return { client, seen, waits };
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
    await expect(client.again(1)).rejects.toMatchObject({
      message: expect.stringContaining('answered 403'),
      refused: true,
    });
    expect(seen).toHaveLength(1);
  });

  it('waits out a rate limit, which GitHub also answers with 403', async () => {
    const good = { status: 200, body: { id: 1 } };
    const soon = api([{ status: 403, headers: { 'retry-after': '45' } }, good]);
    expect(await soon.client.run(1)).toEqual({ id: 1 });
    expect(soon.waits).toEqual([45_000]);
    const spent = api([{ status: 403, headers: { 'x-ratelimit-remaining': '0' } }, good]);
    expect(await spent.client.run(1)).toEqual({ id: 1 });
    const other = api([{ status: 403, headers: { 'x-ratelimit-remaining': '12' } }, good]);
    await expect(other.client.run(1)).rejects.toThrow('answered 403');
  });

  it('never waits longer than a minute, and gives a limit that stays back as no refusal', async () => {
    const long = api([{ status: 429, headers: { 'retry-after': '3600' } }]);
    const error = await long.client.run(1).catch((e: unknown) => e);
    expect(error).toMatchObject({ message: expect.stringContaining('answered 429') });
    expect(error).not.toHaveProperty('refused');
    expect(long.waits).toEqual([60_000, 60_000, 60_000, 60_000]);
  });

  it('names the version of the API it was written for', async () => {
    const { client, seen } = api([{ status: 200, body: {} }]);
    await client.run(1);
    expect(new Headers(seen[0].init.headers).get('x-github-api-version')).toBe('2022-11-28');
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

  it('every Apple Silicon job has a time limit of 45 minutes at most', () => {
    for (const { workflow } of RUNS) {
      const text = read(workflow);
      const jobs = text.slice(text.indexOf('\njobs:\n')).split(/\n {2}(?=[a-z][a-z0-9-]*:\n)/);
      const macs = jobs.filter((j) => /macos-15"|macos-15\n|macos-15'|macos-latest\n/.test(j));
      const run = macs.filter((j) => !j.startsWith('build:') && !j.startsWith('changes:'));
      expect(run.length, workflow).toBeGreaterThan(0);
      for (const j of run) {
        const limit = Number(j.match(/\n {4}timeout-minutes: (\d+)\n/)?.[1] ?? 360);
        expect(limit, `${workflow} ${j.slice(0, 30)}`).toBeLessThanOrEqual(45);
      }
    }
  });

  it('runs every night, may start runs, and outlasts the last attempt', () => {
    const nightly = read('apple-silicon-nightly.yml');
    expect(nightly).toMatch(/\n {2}schedule:\n {4}- cron: '\d+ \d+ \* \* \*'\n/);
    expect(nightly).toContain('\n  actions: write');
    expect(nightly).not.toMatch(/continue-on-error/);
    const limit = Number(nightly.match(/timeout-minutes: (\d+)/)![1]);
    // The slowest run may wait 15 minutes for a runner and then take its whole time limit.
    expect(END_MIN).toBeGreaterThanOrEqual(LAST_START_MIN + 15 + 45);
    // Past END_MIN come one more minute and the retries of the last calls.
    expect(limit).toBeGreaterThanOrEqual(END_MIN + 10);
    expect(limit).toBeLessThanOrEqual(360);
  });
});
