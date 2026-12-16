import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

// A pull request waits on `test (macos)`, a required check, so that job must run on every pull
// request on a runner that gets assigned. The Apple Silicon run of the same suite must never be
// one a pull request waits on.

const REPO_ROOT = resolve(__dirname, '..', '..');
const ci = readFileSync(join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8').replace(
  /\r\n/g,
  '\n'
);

/** One job's text, from its key line to the next job's key. */
function job(key: string): string {
  const header = `\n  ${key}:\n`;
  const start = ci.indexOf(header);
  expect(start, `a job "${key}"`).toBeGreaterThan(-1);
  return '\n' + ci.slice(start + header.length).split(/\n {2}[a-z][a-z0-9-]*:\n/)[0];
}

describe('ci.yml: the macOS test jobs', () => {
  it('test (macos), the required one, runs on every pull request on an Intel runner', () => {
    const j = job('macos');
    expect(j).toMatch(/\n {4}name: test \(macos\)\n/);
    expect(j).toMatch(/\n {4}runs-on: macos-15-intel\n/);
    expect(j).toMatch(/\n {4}if: \$\{\{ !cancelled\(\) \}\}\n/);
    expect(j).not.toMatch(/\n\s+continue-on-error:/);
  });

  it('test (macos-arm64) runs on Apple Silicon, never on a pull request', () => {
    const j = job('macos-arm64');
    expect(j).toMatch(/\n {4}name: test \(macos-arm64\)\n/);
    expect(j).toMatch(/\n {4}runs-on: macos-15\n/);
    expect(j).toMatch(/\n {4}if: github\.event_name != 'pull_request'\n/);
    expect(j).not.toMatch(/\n\s+continue-on-error:/);
  });

  it('pushes to dev and main run the workflow', () => {
    expect(ci).toMatch(/\n {2}push:\n {4}branches: \[dev, main\]\n/);
  });
});
