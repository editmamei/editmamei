import { describe, it, expect } from 'vitest';
import {
  renderDepsStatus,
  renderDepsStep,
  type RenderDepsRunner,
} from '@editmamei/cli/render-deps-step.ts';

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, o: (s: string) => out.push(s), e: (s: string) => err.push(s) };
}

const PROBLEM = { what: 'The render helper needs X.', fix: 'sudo apt install x\nthen this' };

describe('renderDepsStep', () => {
  it('installs, says what it is installing, and prints what is left as warnings', async () => {
    const c = capture();
    const run: RenderDepsRunner = async (install, onInstalling) => {
      expect(install).toBe(true);
      onInstalling('the Microsoft Edge WebView2 Runtime');
      return [PROBLEM];
    };
    await renderDepsStep(c.o, c.e, run);
    expect(c.out.join('')).toContain('Installing the Microsoft Edge WebView2 Runtime');
    expect(c.err.join('')).toBe(
      '  Warning: The render helper needs X.\n  Fix:\n    sudo apt install x\n    then this\n'
    );
  });

  it('prints nothing when ready or when the build has no helper', async () => {
    for (const result of [[], undefined]) {
      const c = capture();
      await renderDepsStep(c.o, c.e, async () => result);
      expect(c.out.concat(c.err)).toEqual([]);
    }
  });

  it('never throws', async () => {
    const c = capture();
    await renderDepsStep(c.o, c.e, async () => {
      throw new Error('boom');
    });
    expect(c.err.join('')).toContain('could not check');
  });
});

describe('renderDepsStatus', () => {
  it.each([
    ['ready', [], 'Status: ready'],
    ['no helper', undefined, 'Status: not included in this build'],
  ])('reports %s', async (_label, result, line) => {
    const c = capture();
    await renderDepsStatus(c.o, async (install) => {
      expect(install).toBe(false);
      return result;
    });
    expect(c.out.join('')).toContain(line);
  });

  it('lists what is missing and points at repair', async () => {
    const c = capture();
    await renderDepsStatus(c.o, async () => [PROBLEM]);
    const text = c.out.join('');
    expect(text).toContain('`editmamei repair` installs what it can');
    expect(text).toContain('  The render helper needs X.\n  Fix:\n    sudo apt install x');
  });
});
