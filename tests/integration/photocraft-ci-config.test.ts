/**
 * The wiring that decides whether PhotoCraft is tested live at all. The live suite is excluded
 * from `npm test`, so it runs only where photocraft.yml runs it: a path filter that misses a
 * PhotoCraft file, or a job that stops calling the script, would let a change merge with no live
 * coverage and no failing check. Read as text, as gimp-ci-config.test.ts reads gimp.yml.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import config from '../../vitest.config.ts';

const REPO_ROOT = resolve(import.meta.dirname, '..', '..');
const read = (rel: string) => readFileSync(join(REPO_ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

describe('the live PhotoCraft suite is opt-in', () => {
  it('npm test excludes tests/photocraft-live (this run did not name it)', () => {
    expect(config.test?.exclude).toContain('tests/photocraft-live/**');
  });

  it('npm run test:photocraft runs it', () => {
    const pkg = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
    expect(pkg.scripts['test:photocraft']).toBe('vitest run tests/photocraft-live');
  });
});

describe('photocraft.yml runs the live suite on every pull request that touches PhotoCraft', () => {
  const workflow = read('.github/workflows/photocraft.yml');
  const pathsBlock = workflow.match(/pull_request:\n\s+paths:\n((?:\s+- '[^']+'\n)+)/);
  const job = (name: string) => {
    const header = `\n  ${name}:\n`;
    const start = workflow.indexOf(header);
    expect(start, `${name} is defined`).toBeGreaterThan(-1);
    return '\n' + workflow.slice(start + header.length).split(/\n {2}[a-z][a-z0-9-]*:\n/)[0];
  };

  it.each([
    'src/backends/photocraft/**',
    'src/editors/photocraft/**',
    'src/modules/photocraft/**',
    'src/verbs/**',
    'src/core/server.ts',
    'src/core/op-tiers.ts',
    'src/core/tool-tiers.ts',
    'src/core/settings.ts',
    'src/cli/config.ts',
    'src/index.ts',
    'src/kernel/**',
    'src/utils/**',
    'src/detection/**',
    'src/perception/**',
    'scripts/lib/build-common.ts',
    'tsconfig.json',
    'package.json',
    'package-lock.json',
    'vitest.config.ts',
    'tests/photocraft-live/**',
    '.github/workflows/photocraft.yml',
  ])('the path filter includes %s', (path) => {
    expect(pathsBlock, 'pull_request.paths block').not.toBeNull();
    expect(pathsBlock![1]).toContain(`- '${path}'`);
  });

  it('every job runs the full suite through npm run test:photocraft', () => {
    for (const name of ['photocraft-windows', 'photocraft-macos', 'photocraft-linux']) {
      expect(job(name)).toMatch(/\n {8}run: npm run test:photocraft\n/);
    }
    expect(workflow.match(/run: npm run test:photocraft\n/g)).toHaveLength(3);
  });

  it('every job names how PhotoCraft must be found, and the release it installed', () => {
    expect(job('photocraft-windows')).toMatch(/EDITMAMEI_PC_LIVE_EXPECT_SOURCE: install\n/);
    expect(job('photocraft-macos')).toMatch(/EDITMAMEI_PC_LIVE_EXPECT_SOURCE: install\n/);
    expect(job('photocraft-linux')).toMatch(
      /EDITMAMEI_PC_LIVE_EXPECT_SOURCE: \$\{\{ matrix\.source \}\}\n/
    );
    const pinned = workflow.match(/\n {2}PHOTOCRAFT_VERSION: (\S+)\n/)?.[1];
    expect(pinned).toBeDefined();
    expect(workflow).toContain(`\n  EDITMAMEI_PC_LIVE_EXPECT_VERSION: ${pinned}\n`);
    const urls = [...workflow.matchAll(/\n {2}PHOTOCRAFT_[A-Z_]+_URL: (\S+)\n/g)].map((m) => m[1]);
    expect(urls).toHaveLength(4);
    for (const url of urls) expect(url).toContain(`/v${pinned}/photocraft-${pinned}-`);
  });

  it('starts the advisory macOS job only by hand, as the Apple Silicon nightly does, and the rest on the schedule too', () => {
    expect(job('photocraft-macos')).toMatch(
      /\n {4}if: github\.event_name == 'workflow_dispatch'\n/
    );
    expect(job('photocraft-windows')).toMatch(/\n {4}if: inputs\.only != 'apple-silicon'\n/);
    expect(job('photocraft-linux')).toMatch(/\n {4}if: inputs\.only != 'apple-silicon'\n/);
    expect(workflow).toMatch(/\n {2}schedule:\n {4}- cron: /);
  });

  it('never reports a failed job as green', () => {
    expect(workflow).not.toMatch(/\n\s+continue-on-error:/);
  });
});
