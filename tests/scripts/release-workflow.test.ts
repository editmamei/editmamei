import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderHelperName } from '@editmamei/platform/render-helper.ts';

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
  const matrixFiles = [...workflow.matchAll(/^\s+file: (\S+)$/gm)].map((m) => m[1]);
  const names = PLATFORMS.map(([os, cpu]) => renderHelperName(os, cpu));

  it('builds exactly the five names renderHelperName() gives', () => {
    expect([...matrixFiles].sort()).toEqual([...names].sort());
  });

  it('runs on the same five runners as the Desktop render helper job', () => {
    const runners = [...workflow.matchAll(/^\s+os: (\S+)$/gm)].map((m) => m[1]);
    expect(runners).toEqual([
      'windows-latest',
      'macos-15',
      'macos-15-intel',
      'ubuntu-22.04',
      'ubuntu-22.04-arm',
    ]);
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

  it('makes the publish job wait for the helper builds', () => {
    expect(workflow).toMatch(/^ {2}release:\n {4}needs: render-helper$/m);
  });
});
