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

  it('makes the publish job wait for the helper builds', () => {
    expect(workflow).toMatch(/^ {2}release:\n {4}needs: render-helper$/m);
  });
});
