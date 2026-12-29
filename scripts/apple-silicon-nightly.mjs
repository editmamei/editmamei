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
import { pathToFileURL } from 'node:url';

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
/** How long to wait before asking for a runner again. */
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
 * Starts one workflow and follows it until it passes, fails, or the night is over. Once the run is
 * going, a GitHub that does not answer says nothing about the checks, so it is asked again until
 * END_MIN.
 */
export async function follow({ workflow, inputs, startMin }, { github, ref, clock, log }) {
  const began = clock.now();
  const minutes = () => (clock.now() - began) / MINUTE;
  await clock.sleep(startMin * MINUTE);

  const id = await github.start(workflow, ref, inputs);
  log(`${workflow}: started run ${id}`);
  let url = '';
  let attempt = 1;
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
      } catch (err) {
        log(`${workflow}: ${err.message}; asking again`);
      }
    }
    return null;
  };

  for (;;) {
    const over = await finished();
    if (!over) {
      const jobs = ['no result when the night ended'];
      return { workflow, url, attempts: attempt, state: 'failed', jobs };
    }
    attempt = over.run.run_attempt;
    const result = judge(over.run, over.jobs);
    log(`${workflow}: attempt ${attempt}: ${[result.state, ...result.jobs].join(', ')}`);
    if (result.state !== 'no-runner' || minutes() + RETRY_MIN > LAST_START_MIN) {
      return { workflow, url, attempts: attempt, ...result };
    }
    for (;;) {
      await clock.sleep(RETRY_MIN * MINUTE);
      try {
        await github.again(id);
        break;
      } catch (err) {
        log(`${workflow}: ${err.message}`);
        // The request may have arrived though its answer did not: then the run is going again.
        const run = await github.run(id).catch(() => null);
        if (run && (run.status !== 'completed' || run.run_attempt > attempt)) break;
        if (minutes() + RETRY_MIN > LAST_START_MIN) throw err;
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

/** The few GitHub calls the night needs. A network fault or a 5xx is tried again. */
export function githubApi({ repo, token, fetch, sleep }) {
  async function call(method, path, body) {
    for (let tries = 1; ; tries++) {
      let problem;
      try {
        const res = await fetch(`https://api.github.com/repos/${repo}/actions/${path}`, {
          method,
          // A connection that never answers counts as a fault too.
          signal: AbortSignal.timeout(30_000),
          headers: {
            accept: 'application/vnd.github+json',
            authorization: `Bearer ${token}`,
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        const text = await res.text();
        if (res.ok) return text ? JSON.parse(text) : {};
        problem = new Error(`${method} ${path} answered ${res.status}`);
        if (res.status < 500 && res.status !== 429) tries = Infinity;
      } catch (err) {
        problem = err;
      }
      if (tries >= 5) throw problem;
      await sleep(tries * 10_000);
    }
  }
  return {
    async start(workflow, ref, inputs) {
      const body = { ref, inputs, return_run_details: true };
      const { workflow_run_id: id } = await call('POST', `workflows/${workflow}/dispatches`, body);
      if (!id) throw new Error(`GitHub started ${workflow} without naming the run`);
      return id;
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
