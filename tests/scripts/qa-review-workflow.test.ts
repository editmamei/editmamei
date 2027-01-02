import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Runs the script in qa-review.yml as the workflow does, against a stand-in for GitHub. The status
// it leaves decides whether a pull request can merge: only "success" lets it.

const workflow = readFileSync(
  resolve(__dirname, '..', '..', '.github', 'workflows', 'qa-review.yml'),
  'utf8'
).replace(/\r\n/g, '\n');

const HEAD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);

/** When the head was committed, and a minute to either side of it. */
const NOON = '2026-05-04T12:00:00Z';
const BEFORE = '2026-05-04T11:59:00Z';
const AFTER = '2026-05-04T12:01:00Z';

const script = workflow
  .slice(workflow.indexOf('          script: |\n') + '          script: |\n'.length)
  .split('\n')
  .map((l) => l.slice(12))
  .join('\n');

const review = (sha: string, verdict = 'pass', exercised = 'npm test; read the diff') =>
  `### QA review\n\nQA-Reviewed: ${sha}\nVerdict: ${verdict}\nExercised: ${exercised}\n\nFindings:\n- none`;

interface Case {
  /** `at`: when it was last written. Without one, after the head commit. */
  comments?: Array<{ body: string; by?: string; association?: string; at?: string }>;
  /** When the head was committed; an error when GitHub does not say. */
  committed?: string | Error;
  files?: string[];
  author?: string;
  permission?: string;
}

/** The statuses the script sets, in order. */
async function statuses(c: Case): Promise<Array<{ state: string; description: string }>> {
  const set: Array<{ state: string; description: string; sha: string; context: string }> = [];
  const listFiles = () => {};
  const listComments = () => {};
  const files = c.files ?? ['src/a.ts'];
  const github = {
    rest: {
      pulls: {
        get: async () => ({
          data: {
            head: { sha: HEAD },
            user: { login: c.author ?? 'dev' },
            changed_files: files.length,
          },
        }),
        listFiles,
      },
      issues: { listComments },
      repos: {
        getCommit: async ({ ref }: { ref: string }) => {
          expect(ref).toBe(HEAD);
          if (c.committed instanceof Error) throw c.committed;
          return { data: { commit: { committer: { date: c.committed ?? NOON } } } };
        },
        createCommitStatus: async (s: (typeof set)[number]) => void set.push(s),
        getCollaboratorPermissionLevel: async () => ({
          data: { permission: c.permission ?? 'write' },
        }),
      },
    },
    paginate: async (what: unknown) =>
      what === listFiles
        ? files.map((filename) => ({ filename }))
        : (c.comments ?? []).map((x) => ({
            body: x.body,
            user: { login: x.by ?? 'dev' },
            author_association: x.association ?? 'MEMBER',
            updated_at: x.at ?? AFTER,
          })),
  };
  const context = {
    repo: { owner: 'o', repo: 'r' },
    eventName: 'pull_request_target',
    payload: { pull_request: { number: 1 } },
    serverUrl: 'https://example.invalid',
    runId: 1,
  };
  const summary = { addHeading: () => summary, addRaw: () => summary, write: async () => {} };
  const core = { summary, notice: () => {} };
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  await new AsyncFunction('github', 'context', 'core', script)(github, context, core);
  for (const s of set) expect(s).toMatchObject({ sha: HEAD, context: 'qa-review' });
  return set.map(({ state, description }) => ({ state, description }));
}

const last = async (c: Case) => (await statuses(c)).at(-1)!;

describe('the qa-review status', () => {
  it('waits when there is no review yet', async () => {
    const s = await last({});
    expect(s.state).toBe('pending');
    expect(s.description).toContain('Waiting for a QA review of aaaaaaa');
  });

  it('waits again when the review is for an older head', async () => {
    const s = await last({ comments: [{ body: review(OLD) }] });
    expect(s.state).toBe('pending');
    expect(s.description).toBe('Waiting for a QA review of aaaaaaa; the last one is for bbbbbbb.');
  });

  it('passes with a review of the current head by someone with write access', async () => {
    for (const verdict of ['pass', 'findings-addressed']) {
      const s = await last({ comments: [{ body: review(OLD) }, { body: review(HEAD, verdict) }] });
      expect(s, verdict).toEqual({
        state: 'success',
        description: `QA ${verdict} for aaaaaaa by dev`,
      });
    }
  });

  it('fails on a review comment that has to be corrected', async () => {
    const wrong = [
      review(HEAD.slice(0, 7)),
      review(HEAD, 'looks good'),
      review(HEAD).replace(/^Exercised:.*$/m, 'Exercised:'),
    ];
    for (const body of wrong) {
      expect((await last({ comments: [{ body }] })).state, body).toBe('failure');
    }
  });

  it('waits after a push, though an older review comment named no full SHA', async () => {
    const old = { body: review(OLD.slice(0, 7)), at: BEFORE };
    const s = await last({ comments: [old] });
    expect(s).toEqual({
      state: 'pending',
      description: 'Waiting for a QA review of aaaaaaa. See .github/qa-review.md.',
    });
    // It hides neither a good review of this head nor one that has to be corrected.
    expect((await last({ comments: [old, { body: review(HEAD) }] })).state).toBe('success');
    const wrong = { body: review(HEAD, 'looks good'), at: BEFORE };
    expect((await last({ comments: [old, wrong] })).state).toBe('failure');
  });

  it('fails on a comment without a full SHA that was written or edited since the push', async () => {
    const body = review(HEAD.slice(0, 7));
    for (const at of [NOON, AFTER]) {
      expect((await last({ comments: [{ body, at }] })).state, at).toBe('failure');
    }
    // When GitHub does not say how old the head is, someone has to look.
    const unknown = { comments: [{ body, at: BEFORE }], committed: new Error('answered 502') };
    expect((await last(unknown)).state).toBe('failure');
  });

  it('reads a comment typed on the web, with CRLF line ends, the same way', async () => {
    const crlf = (body: string) => body.replace(/\n/g, '\r\n');
    const good = await last({ comments: [{ body: crlf(review(HEAD)) }] });
    expect(good.state).toBe('success');
    const empty = review(HEAD).replace(/^Exercised:.*$/m, 'Exercised:');
    expect((await last({ comments: [{ body: crlf(empty) }] })).state).toBe('failure');
  });

  it('fails on a review by someone without write access', async () => {
    const s = await last({ comments: [{ body: review(HEAD) }], permission: 'read' });
    expect(s.state).toBe('failure');
    expect(s.description).toContain('not posted by a write-access user');
  });

  it('only waits when a stranger posts a review: it is ignored', async () => {
    const s = await last({ comments: [{ body: review(HEAD), by: 'x', association: 'NONE' }] });
    expect(s.state).toBe('pending');
  });

  it('exempts a docs-only change and a Dependabot pull request, and nothing near them', async () => {
    expect((await last({ files: ['README.md', 'docs/a.md'] })).state).toBe('success');
    expect((await last({ author: 'dependabot[bot]' })).state).toBe('success');
    expect((await last({ files: ['docs/a.md', 'src/a.ts'] })).state).toBe('pending');
  });

  it('blocks before it has looked, so a run that dies never leaves an earlier green', async () => {
    const all = await statuses({ comments: [{ body: review(HEAD) }] });
    expect(all.map((s) => s.state)).toEqual(['pending', 'success']);
  });
});

describe('the QA review workflow', () => {
  const header = workflow.slice(0, workflow.indexOf('    steps:\n'));

  it('queues its runs on the job and never cancels the one that runs', () => {
    expect(header).toMatch(
      /\n {4}concurrency:\n {6}group: qa-review-\$\{\{ .* \}\}\n {6}cancel-in-progress: false\n/
    );
    expect(header).not.toMatch(/\nconcurrency:/);
    expect(header).not.toMatch(/cancel-in-progress: true/);
  });

  it('names its job evaluate: a check run named qa-review would shadow the status', () => {
    expect(header).toContain('\n    name: evaluate\n');
  });
});
