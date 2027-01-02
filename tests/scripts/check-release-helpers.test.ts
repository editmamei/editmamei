import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import { renderHelperName } from '@editmamei/platform/render-helper.ts';
import {
  HELPERS,
  bundleFiles,
  missingHelpers,
  problems,
  publishFiles,
  tarballFiles,
} from '../../scripts/check-release-helpers.mjs';

const VERSION = '9.8.7';
const LACKED = 'editmamei-render-darwin-arm64';

/** Small stand-ins for the helpers, in `<dir>/dist/bin`, without the one named. */
function writeHelpers(dir: string, without?: string) {
  const bin = join(dir, 'dist', 'bin');
  rmSync(bin, { recursive: true, force: true });
  mkdirSync(bin, { recursive: true });
  for (const name of HELPERS) if (name !== without) writeFileSync(join(bin, name), `for ${name}`);
}

function npmPack(dir: string) {
  const res = spawnSync('npm pack --pack-destination .', {
    cwd: dir,
    shell: true,
    encoding: 'utf8',
  });
  expect(res.status, res.stderr).toBe(0);
}

function zip(dir: string, dest: string) {
  const bundle = new AdmZip();
  bundle.addLocalFolder(join(dir, 'dist'), 'dist');
  bundle.writeZip(dest);
}

// Each npm call takes seconds.
describe('the render helpers in a release', { timeout: 60_000 }, () => {
  let complete: string;
  let root: string;
  let ce: string;
  let tgz: string;
  let mcpb: string;
  const temps: string[] = [];
  const temp = () => {
    const dir = mkdtempSync(join(tmpdir(), 'editmamei-release-helpers-'));
    temps.push(dir);
    return dir;
  };

  beforeAll(() => {
    complete = temp();
    const dir = join(complete, 'packages', 'ce');
    writeHelpers(dir);
    // Longer than a tar header's name field, so the tarball holds an extended header too.
    writeFileSync(join(dir, 'dist', `${'long-'.repeat(25)}name.js`), '');
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name: 'editmamei', version: VERSION, files: ['dist'] })
    );
    npmPack(dir);
    zip(dir, join(complete, 'packages', `editmamei-${VERSION}.mcpb`));
  }, 60_000);

  beforeEach(() => {
    root = temp();
    cpSync(complete, root, { recursive: true });
    ce = join(root, 'packages', 'ce');
    tgz = join(ce, `editmamei-${VERSION}.tgz`);
    mcpb = join(root, 'packages', `editmamei-${VERSION}.mcpb`);
  });

  afterAll(() => {
    for (const dir of temps) rmSync(dir, { recursive: true, force: true });
  });

  it('are the names renderHelperName() gives', () => {
    const platforms = ['win32 x64', 'darwin arm64', 'darwin x64', 'linux x64', 'linux arm64'];
    expect(HELPERS).toEqual(
      platforms.map((p) => renderHelperName(...(p.split(' ') as [string, string])))
    );
  });

  it('count as missing when they are absent or empty', () => {
    const files = new Map(HELPERS.map((name) => [`dist/bin/${name}`, 1]));
    expect(missingHelpers(files)).toEqual([]);
    files.set(`dist/bin/${LACKED}`, 0);
    expect(missingHelpers(files)).toEqual([LACKED]);
    files.delete(`dist/bin/${LACKED}`);
    files.set(LACKED, 1);
    expect(missingHelpers(files)).toEqual([LACKED]);
    expect(missingHelpers(new Map())).toEqual(HELPERS);
  });

  it('are found with their sizes in the .tgz, the .mcpb and the npm list', () => {
    const size = readFileSync(join(ce, 'dist', 'bin', LACKED)).length;
    for (const files of [tarballFiles(tgz), bundleFiles(mcpb), publishFiles(ce)]) {
      expect(files.get(`dist/bin/${LACKED}`)).toBe(size);
    }
    expect(problems(root, VERSION)).toEqual([]);
  });

  it('fail the release when only the .tgz lacks one', () => {
    writeHelpers(ce, LACKED);
    npmPack(ce);
    writeHelpers(ce);
    expect(problems(root, VERSION)).toEqual([`editmamei-${VERSION}.tgz has no ${LACKED}`]);
  });

  it('fail the release when only the .mcpb lacks one', () => {
    writeHelpers(ce, LACKED);
    zip(ce, mcpb);
    writeHelpers(ce);
    expect(problems(root, VERSION)).toEqual([`editmamei-${VERSION}.mcpb has no ${LACKED}`]);
  });

  it('fail the release when only the folder npm publishes lacks one', () => {
    writeHelpers(ce, LACKED);
    expect(problems(root, VERSION)).toEqual([`the package npm publish sends has no ${LACKED}`]);
  });

  it('fail the release when a package is not there', () => {
    rmSync(tgz);
    rmSync(mcpb);
    expect(problems(root, VERSION)).toEqual([
      `editmamei-${VERSION}.tgz is not there`,
      `editmamei-${VERSION}.mcpb is not there`,
    ]);
  });
});
