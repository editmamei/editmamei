/*
 * Runs every check that needs an Apple Silicon runner, and waits for the results.
 *
 * GitHub often has no Apple Silicon runner free. It cancels such a job after about 15 minutes
 * and marks its run as failed, the same as a run with a failing test. This script starts the
 * runs, reads their jobs, and tells the two apart: a job that never got a runner is asked for
 * again until LAST_START_MIN, and a job that failed is reported at once.
 *
 * It exits 1 when a check failed, or when a run got no runner all night: untested must not look
 * like passed.
 *
 * Usage: GITHUB_TOKEN=... GITHUB_REPOSITORY=owner/repo REF=dev node scripts/apple-silicon-nightly.mjs
 *
 * Plain Node, no dependencies. The functions are exported for
 * tests/scripts/apple-silicon-nightly.test.ts.
 */

import { appendFileSync } from 'node:fs';
import { runDirectly } from './lib/run-directly.mjs';

/**
 * The runs of one night. `startMin` staggers them, because an account can hold only a few macOS
 * runners at once and the Desktop run alone wants three.
 */
export const RUNS = [
  { workflow: 'apple-silicon.yml', inputs: {}, startMin: 0 },
  { workflow: 'gimp.yml', inputs: { only: 'apple-silicon', perf: 'true' }, startMin: 0 },
  { workflow: 'photocraft.yml', inputs: { only: 'apple-silicon' }, startMin: 0 },
  { workflow: 'desktop.yml', inputs: { only: 'apple-silicon' }, startMin: 30 },
];

export const POLL_MIN = 1;
/** How long to wait before asking for a runner, or for the start of a run, again. */
export const RETRY_MIN = 20;
/** No attempt starts later than this after the night began. */
export const LAST_START_MIN = 270;
/**
 * When the script stops waiting and reports what it has. It leaves the last attempt time to wait
 * for a runner and run to its limit, and comes before the job's own limit, which would end the
 * script without a report.
 */
export const END_MIN = 340;

const MINUTE = 60_000;

/**
 * What a finished run means: 'passed', 'no-runner', or 'failed' with the jobs to name.
 * A job that never got a runner is cancelled and has no runner name. One that was cancelled while
 * it ran (by hand, or past its time limit) is a failure. A green run passed only when a job other
 * than `changes` ran: skipped jobs leave a run green with nothing tested.
 */
export function judge(run, jobs) {
  if (run.conclusion === 'success') {
    return jobs.some((j) => j.conclusion === 'success' && j.name !== 'changes')
      ? { state: 'passed', jobs: [] }
      : { state: 'failed', jobs: ['the run is green, but no check ran'] };
  }
  const bad = jobs.filter((j) => j.conclusion !== 'success' && j.conclusion !== 'skipped');
  const waiting = bad.filter((j) => j.conclusion === 'cancelled' && !j.runner_name);
  if (bad.length > 0 && waiting.length === bad.length) {
    return { state: 'no-runner', jobs: waiting.map((j) => j.name) };
  }
  if (bad.length === 0) return { state: 'failed', jobs: [`the run ended ${run.conclusion}`] };
  return {
    state: 'failed',
    jobs: bad.map((j) => (waiting.includes(j) ? `${j.name}: not tested, no runner came` : j.name)),
  };
}

/**
 * Starts one workflow and follows it until it passes, fails, or the night is over. A GitHub that
 * does not answer says nothing about the checks: it is asked for the start until LAST_START_MIN,
 * unless it refuses it, and for the result until END_MIN.
 */
export async function follow({ workflow, inputs, startMin }, { github, ref, clock, log }) {
  const began = clock.now();
  const minutes = () => (clock.now() - began) / MINUTE;
  await clock.sleep(startMin * MINUTE);

  const canWait = () => minutes() + RETRY_MIN <= LAST_START_MIN;
  const start = async () => {
    for (;;) {
      try {
        return await github.start(workflow, ref, inputs);
      } catch (err) {
        log(`${workflow}: ${err.message}`);
        if (err.refused || !canWait()) throw err;
      }
      await clock.sleep(RETRY_MIN * MINUTE);
    }
  };
  const id = await start();
  log(`${workflow}: started run ${id}`);
  let url = '';
  let attempt = 1;
  /** Why GitHub's last answer about the run was none; empty once it answers. */
  let problem = '';
  /** The run and its jobs once attempt `attempt` or a later one is over; null when the night is. */
  const finished = async () => {
    while (minutes() < END_MIN) {
      await clock.sleep(POLL_MIN * MINUTE);
      try {
        const run = await github.run(id);
        url = run.html_url;
        // A run keeps its earlier result for a moment after its jobs are started again.
        if (run.status === 'completed' && run.run_attempt >= attempt) {
          return { run, jobs: await github.jobs(id) };
        }
        problem = '';
      } catch (err) {
        problem = err.message;
        log(`${workflow}: ${err.message}; asking again`);
      }
    }
    return null;
  };
  /** Whether the run is going again, or went, since the attempt that was read last. */
  const wentOn = async () => {
    const run = await github.run(id);
    return run.status !== 'completed' || run.run_attempt > attempt;
  };

  for (;;) {
    const over = await finished();
    if (!over) {
      const jobs = ['no result when the night ended'];
      if (problem) jobs.push(`the last GitHub error: ${problem}`);
      return { workflow, url, attempts: attempt, state: 'failed', jobs };
    }
    attempt = over.run.run_attempt;
    const result = judge(over.run, over.jobs);
    log(`${workflow}: attempt ${attempt}: ${[result.state, ...result.jobs].join(', ')}`);
    if (result.state !== 'no-runner' || !canWait()) {
      return { workflow, url, attempts: attempt, ...result };
    }
    // A request may have arrived though its answer did not. So after one that seemed to fail, the run
    // is read before the next: asking twice could run a job again that has really failed by then.
    let asked = false;
    for (;;) {
      await clock.sleep(RETRY_MIN * MINUTE);
      try {
        if (asked && (await wentOn())) break;
        asked = true;
        await github.again(id);
        break;
      } catch (err) {
        log(`${workflow}: ${err.message}`);
        if (await wentOn().catch(() => false)) break;
        if (!canWait()) {
          const jobs = [...result.jobs, `no new attempt, the last GitHub error: ${err.message}`];
          return { workflow, url, attempts: attempt, state: result.state, jobs };
        }
      }
    }
    attempt += 1;
  }
}

/** Every run of the night. One that breaks is a failure of its own and never hides the others. */
export async function night(runs, deps) {
  return Promise.all(
    runs.map((r) =>
      follow(r, deps).catch((err) => ({
        workflow: r.workflow,
        url: '',
        attempts: 0,
        state: 'failed',
        jobs: [`could not follow it: ${err.message}`],
      }))
    )
  );
}

const SAYS = { passed: 'passed', failed: 'FAILED', 'no-runner': 'NOT TESTED, no runner came' };

export function summary(results) {
  return results
    .map((r) => {
      const jobs = r.jobs.length > 0 ? ` (${r.jobs.join(', ')})` : '';
      return `- ${r.workflow}: ${SAYS[r.state]}${jobs}, attempts: ${r.attempts} ${r.url}`.trimEnd();
    })
    .join('\n');
}

/** The longest wait between two tries of one call. */
const MAX_WAIT_MS = 60_000;

/** GitHub answers a spent rate limit with 429, or with a 403 that says so in its headers. */
const isRateLimit = (res) =>
  res.status === 429 ||
  (res.status === 403 &&
    (res.headers.has('retry-after') || res.headers.get('x-ratelimit-remaining') === '0'));

/**
 * The few GitHub calls the night needs. A network fault, a 5xx or a rate limit is tried again. An
 * error with `refused` is GitHub's answer, which asking again does not change.
 */
export function githubApi({ repo, token, fetch, sleep }) {
  async function call(method, path, body) {
    for (let tries = 1; ; tries++) {
      let problem;
      let wait = tries * 10_000;
      try {
        const res = await fetch(`https://api.github.com/repos/${repo}/actions/${path}`, {
          method,
          // A connection that never answers counts as a fault too.
          signal: AbortSignal.timeout(30_000),
          headers: {
            accept: 'application/vnd.github+json',
            authorization: `Bearer ${token}`,
            'x-github-api-version': '2022-11-28',
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        const text = await res.text();
        if (res.ok) return text ? JSON.parse(text) : {};
        problem = new Error(`${method} ${path} answered ${res.status}`);
        if (isRateLimit(res)) {
          wait = Number(res.headers.get('retry-after')) * 1000 || wait;
        } else if (res.status < 500) {
          problem.refused = true;
        }
      } catch (err) {
        problem = err;
      }
      if (problem.refused || tries >= 5) throw problem;
      await sleep(Math.min(wait, MAX_WAIT_MS));
    }
  }
  return {
    async start(workflow, ref, inputs) {
      const body = { ref, inputs, return_run_details: true };
      const { workflow_run_id: id } = await call('POST', `workflows/${workflow}/dispatches`, body);
      if (id) return id;
      // It did start: asking again would only start another.
      throw Object.assign(new Error(`GitHub started ${workflow} without naming the run`), {
        refused: true,
      });
    },
    run: (id) => call('GET', `runs/${id}`),
    /** The jobs of the newest attempt; a job that was not started again keeps its result. */
    jobs: async (id) => (await call('GET', `runs/${id}/jobs?per_page=100`)).jobs,
    again: (id) => call('POST', `runs/${id}/rerun-failed-jobs`),
  };
}

async function main() {
  const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repo, REF: ref } = process.env;
  if (!token || !repo || !ref)
    throw new Error('GITHUB_TOKEN, GITHUB_REPOSITORY and REF are needed');
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const results = await night(RUNS, {
    github: githubApi({ repo, token, fetch: globalThis.fetch, sleep }),
    ref,
    clock: { now: () => Date.now(), sleep },
    log: (line) => console.log(line),
  });
  const text = summary(results);
  console.log(`\n${text}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  if (results.some((r) => r.state !== 'passed')) process.exitCode = 1;
}

if (runDirectly(import.meta.url)) await main();
