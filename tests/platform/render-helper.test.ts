import { describe, it, expect } from 'vitest';
import { join, resolve } from 'node:path';
import {
  renderHelperName,
  resolveRenderHelper,
  type RenderHelperFs,
} from '@editmamei/platform/render-helper.ts';

const BIN_DIR = resolve('/engine/dist/bin');

/** An fs double: `files` exist; every path given to ensureExecutable is recorded. */
function fakeFs(files: string[]): RenderHelperFs & { made: string[] } {
  const made: string[] = [];
  return {
    made,
    isFile: (p) => files.includes(p),
    ensureExecutable: (p) => {
      made.push(p);
    },
  };
}

describe('renderHelperName', () => {
  it('names the helper like the core binary, with the render prefix', () => {
    expect(renderHelperName('win32', 'x64')).toBe('editmamei-render-win-x64.exe');
    expect(renderHelperName('darwin', 'arm64')).toBe('editmamei-render-darwin-arm64');
    expect(renderHelperName('darwin', 'x64')).toBe('editmamei-render-darwin-x64');
    expect(renderHelperName('linux', 'x64')).toBe('editmamei-render-linux-x64');
    expect(renderHelperName('linux', 'arm64')).toBe('editmamei-render-linux-arm64');
  });

  it('maps Windows on ARM to the x64 build, as the core does', () => {
    expect(renderHelperName('win32', 'arm64')).toBe('editmamei-render-win-x64.exe');
  });
});

describe('resolveRenderHelper', () => {
  const bundled = join(BIN_DIR, renderHelperName());
  const envPath = resolve('/app/editmamei-render');

  it('prefers EDITMAMEI_RENDER_HELPER when it is an absolute path to a file', () => {
    const fs = fakeFs([envPath, bundled]);
    expect(resolveRenderHelper({ EDITMAMEI_RENDER_HELPER: envPath }, fs, BIN_DIR)).toBe(envPath);
    expect(fs.made).toEqual([envPath]);
  });

  it('refuses a relative EDITMAMEI_RENDER_HELPER and falls back to the bundled copy', () => {
    const fs = fakeFs(['editmamei-render', bundled]);
    expect(resolveRenderHelper({ EDITMAMEI_RENDER_HELPER: 'editmamei-render' }, fs, BIN_DIR)).toBe(
      bundled
    );
  });

  it('refuses an EDITMAMEI_RENDER_HELPER that is not an existing file', () => {
    expect(
      resolveRenderHelper({ EDITMAMEI_RENDER_HELPER: envPath }, fakeFs([bundled]), BIN_DIR)
    ).toBe(bundled);
    expect(
      resolveRenderHelper({ EDITMAMEI_RENDER_HELPER: envPath }, fakeFs([]), BIN_DIR)
    ).toBeUndefined();
  });

  it('uses the bundled helper when the variable is unset, and makes it executable', () => {
    const fs = fakeFs([bundled]);
    expect(resolveRenderHelper({}, fs, BIN_DIR)).toBe(bundled);
    expect(fs.made).toEqual([bundled]);
  });

  it('is undefined when there is no bundled file', () => {
    expect(resolveRenderHelper({}, fakeFs([]), BIN_DIR)).toBeUndefined();
  });
});
