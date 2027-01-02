/**
 * LibRaw as WebAssembly (desktop/libraw): it develops a raw file, reaches nothing but the file it
 * is given, and is the only developer that calls from another device get.
 */
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import {
  installedDevelopers,
  realMachine,
  remoteMachine,
  sidecarsBeside,
} from '@editmamei/raw/developers.ts';
import { withDevelopedRaw, type Runner } from '@editmamei/raw/libraw.ts';
import { sandboxRunner, sandboxedLibRaw } from '@editmamei/raw/sandbox.ts';
import { tinyDng } from '../fixtures/tiny-dng.ts';

const DIR = join(import.meta.dirname, '..', '..', 'desktop', 'libraw');
const BUILT = ['dcraw_emu.mjs', 'dcraw_emu.wasm', 'raw-identify.mjs', 'raw-identify.wasm'];
const dirs: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'em-sandbox-'));
  dirs.push(d);
  return d;
};
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true, maxRetries: 3 })));
afterEach(() => vi.unstubAllEnvs());

const machine = () => remoteMachine(sandboxedLibRaw(DIR));
async function develop(name: string, bytes: Buffer) {
  const file = join(tmp(), name);
  writeFileSync(file, bytes);
  const m = machine();
  return withDevelopedRaw(
    { tools: m.libraw, run: m.run, discover: m.discover },
    file,
    { developer: 'libraw', whiteBalance: 'camera', exposure: 0, highlights: 'blend' },
    true,
    async (tiff, camera) => ({ camera, head: readFileSync(tiff).subarray(0, 4), tiff })
  );
}

/** A stand-in for a LibRaw program, run by the same worker. */
function program(body: string): { run: (timeoutMs?: number) => ReturnType<Runner>; cwd: string } {
  const dir = tmp();
  const cwd = tmp();
  copyFileSync(join(DIR, 'run.mjs'), join(dir, 'run.mjs'));
  writeFileSync(join(dir, 'fake.mjs'), body);
  writeFileSync(join(cwd, 'in.dng'), 'raw');
  return {
    cwd,
    run: (timeoutMs = 20_000) =>
      sandboxRunner(join(dir, 'fake.mjs'), ['-Z', 'out.tiff', 'in.dng'], { timeoutMs, cwd }),
  };
}
const FS = `const files = new Map();
const FS = { mkdir() {}, chdir() {}, writeFile: (n, b) => files.set(n, b), readFile: (n) => {
  if (!files.has(n)) throw new Error('none'); return files.get(n); } };`;

describe('LibRaw as WebAssembly', () => {
  it('develops a raw file into a 16-bit picture', async () => {
    const r = await develop('photo.dng', tinyDng());
    expect(r.head.toString('latin1')).toBe('II*\0');
    expect(r.camera).toMatchObject({ make: 'Test', width: 64, height: 48 });
    expect(existsSync(r.tiff)).toBe(false);
  });

  it('refuses a file that is cut off or is no raw file', async () => {
    const whole = tinyDng();
    await expect(develop('cut.dng', whole.subarray(0, whole.length - 3000))).rejects.toMatchObject({
      kind: 'unreadable',
    });
    await expect(develop('no.dng', Buffer.from('this is no raw file'))).rejects.toMatchObject({
      kind: 'unreadable',
    });
  });

  it('is what SOURCE.md says it is', () => {
    const source = readFileSync(join(DIR, 'SOURCE.md'), 'utf8');
    for (const f of BUILT) {
      const sum = createHash('sha256')
        .update(readFileSync(join(DIR, f)))
        .digest('hex');
      expect(source, f).toContain(`${sum}  ${f}`);
    }
  });

  it('has none of the ways to the real files that Emscripten can add', () => {
    for (const f of BUILT.filter((n) => n.endsWith('.mjs')))
      expect(readFileSync(join(DIR, f), 'utf8'), f).not.toMatch(
        /NODEFS|NODERAWFS|child_process|node:net|node:http|WebSocket/
      );
  });
});

describe('a run', () => {
  it('is stopped when its time is up, whatever it is doing', async () => {
    const { run } = program(`${FS} export default async () => ({ FS, callMain() { for (;;); } });`);
    expect(await run(300)).toMatchObject({ code: null, timedOut: true });
  });

  it('writes the one file that was asked for, and no other', async () => {
    const { run, cwd } = program(
      `${FS} export default async () => ({ FS, callMain() {
        for (const n of ['out.tiff', 'more.exe', '..\\\\up.exe', '../up.exe']) FS.writeFile(n, 'x');
        return 0; } });`
    );
    expect(await run()).toMatchObject({ code: 0, timedOut: false });
    expect(readdirSync(cwd).sort()).toEqual(['in.dng', 'out.tiff']);
  });

  it('is given nothing of this process: not its environment, not its arguments', async () => {
    vi.stubEnv('EDITMAMEI_TEST_SECRET', 'x');
    const { run } = program(
      `${FS} export default async ({ print }) => ({ FS, callMain() {
        print(JSON.stringify(Object.keys(process.env))); return 0; } });`
    );
    expect((await run()).stdout.trim()).toBe('[]');
  });

  it('fails when the program did, and passes on what it said of the data', async () => {
    const ends = (body: string) =>
      program(
        `${FS} export default async ({ printErr }) => ({ FS, callMain() { ${body} } });`
      ).run();
    expect((await ends('return 2;')).code).toBe(2);
    expect((await ends("throw new Error('unreachable');")).code).toBeNull();
    // decodeRaw reads this, and refuses the picture of a Nikon.
    const ran = await ends("printErr('in.nef: data corrupted at 2021892'); return 0;");
    expect(ran).toMatchObject({ code: 0, timedOut: false });
    expect(ran.stderr).toContain('in.nef: data corrupted at 2021892');
  });

  it('keeps only so much of what the program says', async () => {
    const { run } = program(
      `${FS} export default async ({ print }) => ({ FS, callMain() {
        for (let i = 0; i < 1000; i++) print('x'.repeat(1e6)); return 0; } });`
    );
    expect((await run()).stdout.length).toBeLessThan(200_000);
  });
});

describe('the developers for calls from another device', () => {
  it('are the sandboxed LibRaw and nothing that is installed', () => {
    vi.stubEnv('EDITMAMEI_DARKTABLE_CLI', process.execPath);
    vi.stubEnv('EDITMAMEI_REMOTE_CONTROL', 'edit');
    const file = join(tmp(), 'a.nef');
    writeFileSync(`${file}.xmp`, 'x');
    writeFileSync(`${file}.pp3`, 'x');
    const m = realMachine();
    expect(m.run).toBe(sandboxRunner);
    expect(m.libraw?.decode ?? 'dcraw_emu.mjs').toMatch(/dcraw_emu\.mjs$/);
    expect(sidecarsBeside(file, m.discover.isFile)).toEqual({});
    expect(installedDevelopers(machine())).toEqual([{ id: 'libraw' }]);
    expect(installedDevelopers(remoteMachine(undefined))).toEqual([]);
  });

  it('are the usual ones for everyone else', () => {
    vi.stubEnv('EDITMAMEI_REMOTE_CONTROL', undefined);
    expect(realMachine().run).toBeUndefined();
  });

  it('are none when a part of the decoder is missing', () => {
    const dir = tmp();
    for (const f of BUILT) copyFileSync(join(DIR, f), join(dir, f));
    expect(sandboxedLibRaw(dir)).toBeUndefined();
    copyFileSync(join(DIR, 'run.mjs'), join(dir, 'run.mjs'));
    expect(sandboxedLibRaw(dir)).toBeDefined();
  });
});
