import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderHelperName } from '@editmamei/platform/render-helper.ts';
import { refusal } from '../../scripts/check-release-ref.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const workflow = readFileSync(join(REPO_ROOT, '.github', 'workflows', 'release.yml'), 'utf8');

// The five platforms the package ships a helper for: [os, cpu] as Node reports them.
const PLATFORMS: Array<[string, string]> = [
  ['win32', 'x64'],
  ['darwin', 'arm64'],
  ['darwin', 'x64'],
  ['linux', 'x64'],
  ['linux', 'arm64'],
];

describe('release workflow render helpers', () => {
  const matrixFiles = [...workflow.matchAll(/^\s+(?:arm64_)?file: (\S+)$/gm)].map((m) => m[1]);
  const names = PLATFORMS.map(([os, cpu]) => renderHelperName(os, cpu));

  it('builds exactly the five names renderHelperName() gives', () => {
    expect([...matrixFiles].sort()).toEqual([...names].sort());
  });

  it('builds on four runners, both macOS binaries on one Mac', () => {
    const runners = [...workflow.matchAll(/^\s+os: (\S+)$/gm)].map((m) => m[1]);
    expect(runners).toEqual([
      'windows-latest',
      'macos-15-intel',
      'ubuntu-22.04',
      'ubuntu-22.04-arm',
    ]);
    expect(workflow).toMatch(
      /os: macos-15-intel\n\s+built: editmamei-render\n\s+file: editmamei-render-darwin-x64\n\s+arm64_file: editmamei-render-darwin-arm64\n/
    );
  });

  it('builds the Apple Silicon binary for its own target and checks it before upload', () => {
    expect(workflow).toContain('rustup target add aarch64-apple-darwin --toolchain 1.100.1');
    expect(workflow).toContain(
      '--target aarch64-apple-darwin --manifest-path desktop/render-helper/Cargo.toml'
    );
    expect(workflow).toContain(
      'target/aarch64-apple-darwin/release/$BUILT" "render-helper-out/$ARM64_FILE"'
    );
    const check = workflow.indexOf('name: Check the macOS architectures');
    expect(check).toBeGreaterThan(workflow.indexOf('name: Build for Apple Silicon'));
    expect(check).toBeLessThan(workflow.indexOf('actions/upload-artifact'));
    expect(workflow.slice(check)).toMatch(/lipo -archs "render-helper-out\/\$FILE"\)" = x86_64/);
    expect(workflow.slice(check)).toMatch(
      /lipo -archs "render-helper-out\/\$ARM64_FILE"\)" = arm64/
    );
    // Apple Silicon refuses to run an unsigned binary, and no release step runs this one.
    const steps = workflow.slice(check, workflow.indexOf('actions/upload-artifact'));
    expect(steps).toContain('codesign --verify --strict "render-helper-out/$ARM64_FILE"');
  });

  it('checks every name before publishing, after the bundle is built', () => {
    const check = workflow.indexOf('Check all five render helpers are present');
    expect(check).toBeGreaterThan(workflow.indexOf('npm run build:ce'));
    for (const name of names) expect(workflow.slice(check)).toContain(name);
  });

  it('puts the helpers in the bundle before the .mcpb, the pack and the publish', () => {
    const check = workflow.indexOf('Check all five render helpers are present');
    for (const later of ['npm run build:mcpb', 'npm pack --dry-run', 'npm publish --provenance']) {
      expect(workflow.indexOf(later), later).toBeGreaterThan(check);
    }
  });

  // Building packages/ce again empties its dist/, and the helpers with it.
  it('builds nothing over the helpers once they are in', () => {
    const after = workflow.slice(workflow.indexOf('Check all five render helpers are present'));
    const runs = [...after.matchAll(/npm run (build\S*)([^\n]*)/g)].map((m) => m[1] + m[2]);
    expect(runs).toEqual(['build:mcpb -- --skip-build', 'build:wrappers']);
  });

  it('looks inside the finished packages last, in dry runs too', () => {
    const steps = workflow.slice(workflow.indexOf('\n  release:\n')).split(/\n(?= {6}- )/);
    const at = steps.findIndex((s) => s.includes('run: node scripts/check-release-helpers.mjs'));
    expect(steps[at]).not.toMatch(/\bif:/);
    const names = steps.map((s) => s.match(/- name: ([^\n]+)/)?.[1] ?? '');
    expect(names.slice(at + 1, at + 4)).toEqual([
      'Pack (dry-run)',
      'Pack wrapper packages (dry-run)',
      'Publish to npm (OIDC trusted publishing, with provenance)',
    ]);
    expect(names.indexOf('Build .mcpb bundle (one-click)')).toBeLessThan(at);
  });

  it('makes the publish job wait for the helper builds', () => {
    expect(workflow).toMatch(/^ {2}release:\n {4}needs: \[ref, render-helper, gate\]$/m);
  });
});

describe('which ref a release may run from', () => {
  const version = '2.3.0';
  const main = 'refs/heads/main';
  const tag = 'refs/tags/v2.3.0';

  it.each([
    [main, 'false'],
    [main, 'true'],
    [tag, 'true'],
  ])('%s with dry_run=%s may run', (ref, dryRun) => {
    expect(refusal({ ref, dryRun, version })).toBeNull();
  });

  it.each([
    ['the tag', tag],
    ['dev', 'refs/heads/dev'],
    ['a branch named like the tag', 'refs/heads/v2.3.0'],
    ['a tag named main', 'refs/tags/main'],
    ['no ref', undefined],
  ])('publishing from %s is refused', (_, ref) => {
    expect(refusal({ ref, dryRun: 'false', version })).toMatch(/run from main only/);
  });

  it.each([
    ['another version', 'refs/tags/v2.2.2'],
    ['a longer version', 'refs/tags/v2.3.0-rc.1'],
    ['a Desktop tag', 'refs/tags/desktop-v2.3.0'],
    ['dev', 'refs/heads/dev'],
    ['a branch named like the tag', 'refs/heads/v2.3.0'],
    ['no ref', undefined],
  ])('a dry run from %s is refused', (_, ref) => {
    expect(refusal({ ref, dryRun: 'true', version })).toMatch(/from main or from the tag v2\.3\.0/);
  });

  it.each([undefined, '', 'TRUE', 'no'])('dry_run=%s is refused, from main too', (dryRun) => {
    expect(refusal({ ref: main, dryRun, version })).toMatch(/dry_run has to be/);
    expect(refusal({ ref: tag, dryRun, version })).toMatch(/dry_run has to be/);
  });

  it('a package without a version matches no tag', () => {
    const ref = 'refs/tags/vundefined';
    expect(refusal({ ref, dryRun: 'true', version: undefined })).not.toBeNull();
  });

  it('the script exits 1 on a refusal and 0 otherwise', () => {
    const script = join(REPO_ROOT, 'scripts', 'check-release-ref.mjs');
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
    const run = (REF: string, DRY_RUN: string) =>
      spawnSync(process.execPath, [script], {
        env: { ...process.env, REF, DRY_RUN },
        encoding: 'utf8',
      });
    const own = `refs/tags/v${pkg.version}`;
    expect(run(own, 'true')).toMatchObject({ status: 0 });
    const refused = run(own, 'false');
    expect(refused.status).toBe(1);
    expect(refused.stdout).toContain('::error title=Release ref::releases run from main only');
  });
});

describe('release workflow guard and publishing steps', () => {
  /** One top-level job's text, from its key to the next job's. */
  const job = (key: string) => {
    const rest = workflow.slice(workflow.indexOf(`\n  ${key}:\n`) + 1);
    const next = rest.search(/\n {2}[\w-]+:\n/);
    return next === -1 ? rest : rest.slice(0, next + 1);
  };

  it('checks the ref in a job of its own that every other job waits for', () => {
    expect(job('ref')).toMatch(
      /\n {8}env:\n {10}REF: \$\{\{ github\.ref \}\}\n {10}DRY_RUN: \$\{\{ inputs\.dry_run \}\}\n {8}run: node scripts\/check-release-ref\.mjs\n/
    );
    expect(job('ref')).not.toMatch(/\bif:|permissions:/);
    const keys = [...workflow.slice(workflow.indexOf('\njobs:')).matchAll(/^ {2}([\w-]+):$/gm)];
    expect(keys.map((m) => m[1])).toEqual(['ref', 'render-helper', 'gate', 'release', 'registry']);
    expect(job('render-helper')).toMatch(/^ {4}needs: ref$/m);
    expect(job('gate')).toMatch(/^ {4}needs: ref$/m);
    expect(job('release')).toMatch(/^ {4}needs: \[ref, render-helper, gate\]$/m);
    expect(job('registry')).toMatch(/^ {4}needs: release$/m);
    expect(workflow).not.toContain('continue-on-error');
    // A job with a status function in its `if` would run although the ref was refused.
    expect(workflow).not.toMatch(/always\(\)|cancelled\(\)|failure\(\)/);
  });

  it('runs every check in the gate, beside the helper builds and with no right to publish', () => {
    const gate = job('gate');
    const runs = [...gate.matchAll(/^ {6}(?:- | {2})run: (?!\|)(.+)$/gm)].map((m) => m[1]);
    expect(runs).toEqual([
      'npm install -g npm@11.21.0',
      'npm ci --ignore-scripts',
      'npm run build',
      'npm run format:check',
      'npm run lint',
      'npm run typecheck',
      'npm test -- --reporter=default --reporter=json --outputFile.json=vitest-report.json',
      'node scripts/check-skips.mjs vitest-report.json windows',
      'npm run audit:ci',
    ]);
    expect(gate).toMatch(/\n {10}go build \.\/\.\.\.\n {10}go test \.\/\.\.\.\n/);
    expect(gate).toMatch(/^ {4}runs-on: windows-latest$/m);
    expect(gate).toMatch(/\n {4}permissions:\n {6}contents: read\n {4}steps:\n/);
    // A check that is skipped passes, and a token here would be in reach of every test.
    expect(gate).not.toMatch(/\bif:|: write|secrets\.|github\.token/);
  });

  it('checks the signatures of the packages it installed before it packs them', () => {
    const release = job('release');
    const signatures = release.indexOf('\n        run: npm audit signatures\n');
    expect(signatures).toBeGreaterThan(release.indexOf('- run: npm ci --ignore-scripts'));
    expect(signatures).toBeLessThan(release.indexOf('npm run build:ce'));
  });

  it('publishes only from main with dry_run false', () => {
    const live = `if: inputs.dry_run == 'false' && github.ref == 'refs/heads/main'\n`;
    const steps = job('release')
      .split(/\n(?= {6}- )/)
      .filter((s) => /npm publish|gh release (?!view)|gh api|git push|git tag/.test(s));
    expect(steps.map((s) => s.match(/- name: ([^\n(]+?)(?: \(|\n)/)?.[1])).toEqual([
      'Publish to npm',
      "Publish distribution to this repository's Release",
      'Publish wrapper packages',
    ]);
    for (const step of steps) expect(step).toContain(`\n        ${live}`);
    expect(job('registry')).toContain(`\n    ${live}`);
  });
});
