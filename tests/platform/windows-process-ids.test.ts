import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Which Photoshop runs, asked of the core binary first and of tasklist when that cannot say. No program is started here. */
const asked = vi.hoisted(() => ({
  programs: [] as string[],
  core: null as string | Error | null,
  tasklist: null as string | Error | null,
}));

vi.mock('node:child_process', async (original) => {
  const real = await original<typeof import('node:child_process')>();
  const { promisify } = await import('node:util');
  const execFile = Object.assign(vi.fn(), {
    [promisify.custom]: async (program: string, args: string[]) => {
      const which = args[0] === 'processes' ? 'core' : 'tasklist';
      asked.programs.push(which);
      const answer = asked[which];
      if (typeof answer !== 'string') throw answer ?? new Error(`${program} is not there`);
      return { stdout: answer, stderr: '' };
    },
  });
  return { ...real, execFile };
});

const { WindowsScriptRunner } = await import('@editmamei/platform/windows-runner.ts');
const ids = () => new WindowsScriptRunner(() => 'C:\\core.exe').processIds();
const full = () => new WindowsScriptRunner(() => 'C:\\core.exe').howFull();
const TASKLIST = '"Photoshop.exe","77","Console","1","9 K"\r\n';

beforeEach(() => {
  Object.assign(asked, { programs: [], core: null, tasklist: null });
});

describe('the process ids of Photoshop', () => {
  it.each([
    ['one', '{"ids":[31]}', [31]],
    ['that none runs', '{"ids":[]}', []],
  ])('come from the core binary alone when it says %s', async (_name, core, expected) => {
    Object.assign(asked, { core, tasklist: TASKLIST });
    expect(await ids()).toEqual(expected);
    expect(asked.programs).toEqual(['core']);
  });

  it.each([
    ['fails', new Error('exit 1')],
    ['prints no list', 'usage: editmamei-core'],
    ['prints ids that are none', '{"ids":["31"]}'],
  ])('come from tasklist when it %s', async (_name, core) => {
    Object.assign(asked, { core, tasklist: TASKLIST });
    expect(await ids()).toEqual([77]);
    expect(asked.programs).toEqual(['core', 'tasklist']);
  });

  it('are not known when neither answers, which is not the same as none', async () => {
    Object.assign(asked, { core: new Error('no'), tasklist: new Error('no') });
    expect(await ids()).toBeUndefined();
  });
});

describe('whether the session has no screen', () => {
  it.each([
    ['none', '{"ids":[31],"no_screen":true}', true],
    ['nothing about it', '{"ids":[31]}', false],
    ['no JSON', 'usage: editmamei-core', undefined],
    ['that it failed', new Error('exit 1'), undefined],
  ])('is what the core binary says: %s', async (_name, core, expected) => {
    Object.assign(asked, { core, tasklist: TASKLIST });
    expect(await new WindowsScriptRunner(() => 'C:\\core.exe').noScreen()).toBe(expected);
    expect(asked.programs).toEqual(['core']);
  });
});

describe('how full Photoshop is', () => {
  it.each([
    ['a share', '{"full":0.998,"ids":[31]}', 0.998],
    ['none of it', '{"full":0,"ids":[31]}', 0],
    ['nothing about it', '{"ids":[31]}', undefined],
    ['a share that is none', '{"full":"0.9","ids":[31]}', undefined],
    ['more than all', '{"full":9984,"ids":[31]}', undefined],
    ['no JSON', 'usage: editmamei-core', undefined],
  ])('is what the core binary says: %s', async (_name, core, expected) => {
    Object.assign(asked, { core, tasklist: TASKLIST });
    expect(await full()).toBe(expected);
    expect(asked.programs).toEqual(['core']);
  });

  it('is not known when the core binary fails', async () => {
    asked.core = new Error('exit 1');
    expect(await full()).toBeUndefined();
  });
});
