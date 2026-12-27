import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Which Photoshop runs on a Mac, as `ps` lists it. Only the last test starts a program, and only on a Mac. */
const asked = vi.hoisted(() => ({
  ps: null as string | Error | null,
  calls: [] as unknown[][],
}));

vi.mock('child_process', async (original) => {
  const real = await original<typeof import('child_process')>();
  const { promisify } = await import('node:util');
  const execFile = Object.assign(vi.fn(), {
    [promisify.custom]: async (...call: unknown[]) => {
      asked.calls.push(call);
      if (typeof asked.ps !== 'string') throw asked.ps ?? new Error('no ps');
      return { stdout: asked.ps, stderr: '' };
    },
  });
  return { ...real, execFile };
});

const { MacOSScriptRunner, processIdsInPs } = await import('@editmamei/platform/macos-runner.ts');
const ids = () => new MacOSScriptRunner().processIds();

const APP = '/Applications/Adobe Photoshop 2026/Adobe Photoshop 2026.app/Contents';
const SHOP = `${APP}/MacOS/Adobe Photoshop 2026`;
const OTHERS = [
  '    1 /sbin/launchd',
  `  612 ${APP}/Required/CEP/CEPHtmlEngine.app/Contents/MacOS/CEPHtmlEngine`,
  '  613 /Applications/Adobe Photoshop Elements Organizer.app/Contents/Helpers/dynamiclinkmanager',
  '  700 /usr/bin/grep',
  '  701 /Applications/Adobe Photoshop Elements 2026 Editor.app/Contents/MacOS/Adobe Photoshop Elements 2026 Editor',
  '  702 /Applications/Adobe Photoshop Lightroom 5.app/Contents/MacOS/Adobe Photoshop Lightroom 5',
];
const list = (...more: string[]) => [...OTHERS, ...more].join('\n') + '\n';

beforeEach(() => {
  Object.assign(asked, { ps: null, calls: [] });
});

describe('the process ids of Photoshop on a Mac', () => {
  it('are those of the program itself, never of its helpers', async () => {
    asked.ps = list(` 4021 ${SHOP}`);
    expect(await ids()).toEqual([4021]);
  });

  it('name each one that runs, wherever it is installed', () => {
    const beta = '/Volumes/Work/Adobe Photoshop (Beta).app/Contents/MacOS/Adobe Photoshop (Beta)';
    expect(processIdsInPs(list(`99123 ${SHOP}`, `  88 ${beta}`))).toEqual([99123, 88]);
  });

  it('are known beside an earlier Photoshop that has not quite ended', () => {
    expect(processIdsInPs(list('  77 (Adobe Photoshop 2026)', `  88 ${SHOP}`))).toEqual([88]);
  });

  it('are read line by line, also after a program without a name', () => {
    expect(processIdsInPs(`  77 \n  88 ${SHOP}\n`)).toEqual([88]);
    expect(processIdsInPs(`  77 \n  78 ${APP}/Helpers/helper\n`)).toEqual([]);
  });

  it('are read whatever the width of the columns', () => {
    expect(processIdsInPs(list(`  88    ${SHOP}  `))).toEqual([88]);
  });

  it('are none when it is closed', async () => {
    asked.ps = list();
    expect(await ids()).toEqual([]);
  });

  it.each([
    ['fails', new Error('timed out')],
    ['prints nothing', ''],
  ])('are not known when ps %s, which is not the same as none', async (_name, ps) => {
    asked.ps = ps;
    expect(await ids()).toBeUndefined();
  });

  it.each(['(Adobe Photoshop 2026)', 'Adobe Photoshop 2026', './MacOS/Adobe Photoshop 2026'])(
    'are not known when ps names it only as %s',
    async (name) => {
      asked.ps = list(`  77 ${name}`);
      expect(await ids()).toBeUndefined();
      expect(processIdsInPs(list('  77 (Adobe Photoshop Elements 2026 Editor)'))).toEqual([]);
    }
  );

  it.each([
    ['runs', list(` 4021 ${SHOP}`), true],
    ['has only helpers and namesakes left', list(), false],
    ['cannot be told', list('  77 (Adobe Photoshop 2026)'), false],
    ['is not listed because ps failed', new Error('timed out'), false],
  ])('say whether it is running when it %s', async (_name, ps, running) => {
    asked.ps = ps;
    expect(await new MacOSScriptRunner().isRunning()).toBe(running);
  });

  it("are asked of this person's programs only", async () => {
    asked.ps = list();
    await ids();
    expect(asked.calls[0]!.slice(0, 2)).toEqual(['/bin/ps', ['-ww', '-xo', 'pid=,comm=']]);
  });

  // A program under Photoshop's name and at a path as long as its own, listed by the real ps. If ps named it another way
  // or cut the path short, a Photoshop that runs would count as closed.
  it.runIf(process.platform === 'darwin')('are found by the real ps of a Mac', async () => {
    const real = await vi.importActual<typeof import('child_process')>('child_process');
    const root = mkdtempSync(join(tmpdir(), 'editmamei-ps-'));
    const folder = join(root, 'Adobe Photoshop 2026/Adobe Photoshop 2026.app/Contents/MacOS');
    const program = join(folder, 'Adobe Photoshop 2026');
    mkdirSync(folder, { recursive: true });
    cpSync(process.execPath, program);
    expect(program.length).toBeGreaterThan(100);
    const child = real.spawn(program, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
    try {
      await new Promise((resolve, reject) => child.once('spawn', resolve).once('error', reject));
      const ps = (...args: string[]) => real.execFileSync('/bin/ps', args, { encoding: 'utf8' });
      await vi.waitFor(() =>
        expect(processIdsInPs(ps('-ww', '-xo', 'pid=,comm='))).toContain(child.pid)
      );
    } finally {
      child.kill('SIGKILL');
      rmSync(root, { recursive: true, force: true });
    }
  });
});
