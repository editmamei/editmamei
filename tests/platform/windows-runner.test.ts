import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * The Windows runner writes the script to a private temp directory and runs
 * `editmamei-core com` on it. The child process is stubbed here, so what is
 * pinned is the call the runner makes, the bytes it writes, and how it reads
 * every outcome back. The binary's COM half is tested in go-core (com_test.go,
 * com_windows_test.go) and against a real Photoshop by the live tests.
 */

const child = vi.hoisted(() => ({
  calls: [] as Array<{ cmd: string; args: string[]; files: string[]; script: Buffer }>,
  reply: { stdout: 'pong\r\n', stderr: '', exitCode: 0 as number | null, signal: null },
  error: null as unknown,
}));

vi.mock('@editmamei/platform/run-child.ts', () => ({
  runChildWithTimeout: vi.fn(async (cmd: string, args: string[]) => {
    // Read the directory while it exists: the runner removes it afterwards.
    const scriptPath = args[args.indexOf('-script') + 1]!;
    child.calls.push({
      cmd,
      args,
      files: await readdir(dirname(scriptPath)),
      script: await readFile(scriptPath),
    });
    if (child.error) throw child.error;
    return child.reply;
  }),
}));

const { WindowsScriptRunner, encodeScriptFile } =
  await import('@editmamei/platform/windows-runner.ts');
const { PhotoshopScriptError } = await import('@editmamei/platform/script-result.ts');

const CORE = 'C:\\Program Files\\Editmamei\\dist\\bin\\editmamei-core-win-x64.exe';
const NON_ASCII = "// Plain object \u2014 enumerate. var s = '\uD55C\uAE00 \u00FC \uD83D\uDE00';";

function runner(): InstanceType<typeof WindowsScriptRunner> {
  return new WindowsScriptRunner(() => CORE);
}

beforeEach(() => {
  child.calls = [];
  child.reply = { stdout: 'pong\r\n', stderr: '', exitCode: 0, signal: null };
  child.error = null;
});

describe('encodeScriptFile', () => {
  it('writes ASCII behind a byte-order mark', () => {
    const bytes = encodeScriptFile(NON_ASCII);
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(bytes.subarray(3).every((b) => b < 0x80)).toBe(true);
  });

  // ExtendScript drops these from a script's source without an error.
  it.each([
    ['a joined family emoji', '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}'],
    ['a Persian word with a non-joiner', '\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645'],
    ['direction marks', 'a\u200E\u200F\u202B\u202Cb'],
    ['a word joiner, a zero-width no-break space and a soft hyphen', 'a\u2060\uFEFF\u00ADb'],
    ['accents, Hangul and an astral character', '\u00FC \uD55C\uAE00 \u{1F600}'],
  ])('keeps the value of %s, as an escape', (_name, value) => {
    const source = encodeScriptFile(`(${JSON.stringify(value)})`)
      .subarray(3)
      .toString('latin1');
    // eslint-disable-next-line no-control-regex
    expect(source).toMatch(/^[\x00-\x7f]*$/);
    expect(runInNewContext(source)).toBe(value);
  });
});

describe('WindowsScriptRunner — the call', () => {
  it('runs the script file through editmamei-core com, and writes no VBScript', async () => {
    await expect(runner().run(NON_ASCII)).resolves.toBe('pong');

    expect(child.calls).toHaveLength(1);
    const { cmd, args, files, script } = child.calls[0]!;
    expect(cmd).toBe(CORE);
    expect(args.slice(0, 4)).toEqual(['com', '-prog-id', 'Photoshop.Application', '-script']);
    expect(args).toHaveLength(5);
    expect(basename(args[4]!)).toBe('script.jsx');
    expect(basename(dirname(args[4]!))).toMatch(/^editmamei-win-/);
    // The script file is the only thing written, in the encoding $.evalFile reads.
    expect(files).toEqual(['script.jsx']);
    expect(script.equals(encodeScriptFile(NON_ASCII))).toBe(true);
  });

  it('removes the temp directory after the call', async () => {
    await runner().run("'pong';");
    const scriptPath = child.calls[0]!.args[4]!;
    expect(existsSync(dirname(scriptPath))).toBe(false);
  });

  it('removes the temp directory when the call fails', async () => {
    child.error = new Error('Script execution timeout after 10ms (editmamei-core com).');
    await expect(runner().run("'pong';", 10)).rejects.toThrow(/timeout/);
    expect(existsSync(dirname(child.calls[0]!.args[4]!))).toBe(false);
  });

  it('decodes a result envelope', async () => {
    child.reply.stdout = '{"__em":1,"ok":true,"value":{"layers":3}}\n';
    await expect(runner().run('x')).resolves.toEqual({ layers: 3 });
  });
});

describe('WindowsScriptRunner — failures', () => {
  it('turns an ERROR: line into a script error', async () => {
    // The binary prints this when it cannot attach or Photoshop raises an error.
    child.reply = {
      stdout: 'ERROR: could not attach to Photoshop over COM - Class not registered (0x80040154)\n',
      stderr: '',
      exitCode: 1,
      signal: null,
    };
    const err = await runner()
      .run('x')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PhotoshopScriptError);
    expect((err as Error).message).toBe(
      'could not attach to Photoshop over COM - Class not registered (0x80040154)'
    );
  });

  it('keeps a multi-line Photoshop error whole', async () => {
    child.reply = {
      stdout: 'ERROR: General Photoshop error occurred.\n- The command is not available.\n',
      stderr: '',
      exitCode: 1,
      signal: null,
    };
    await expect(runner().run('x')).rejects.toThrow(
      'General Photoshop error occurred.\n- The command is not available.'
    );
  });

  it('refuses to read an exit with nothing on stdout as an empty result', async () => {
    // A usage error or a crash: the binary never reached Photoshop.
    child.reply = {
      stdout: '',
      stderr: 'editmamei-core com: the script path is empty\n',
      exitCode: 2,
      signal: null,
    };
    await expect(runner().run('x')).rejects.toThrow(
      'editmamei-core com failed (exit 2): editmamei-core com: the script path is empty'
    );
  });

  it('refuses to read partial output from a failed exit as a result', async () => {
    // The binary could not finish writing the result: exit 1, no ERROR: marker.
    child.reply = {
      stdout: '{"__em":1,"ok":true,"val',
      stderr: 'editmamei-core com: write stdout: broken pipe\n',
      exitCode: 1,
      signal: null,
    };
    await expect(runner().run('x')).rejects.toThrow(/editmamei-core com failed \(exit 1\)/);
  });

  it('says the helper program is missing when it is', async () => {
    child.error = Object.assign(new Error(`spawn ${CORE} ENOENT`), {
      code: 'ENOENT',
      syscall: `spawn ${CORE}`,
    });
    await expect(runner().run('x')).rejects.toThrow(/helper program is missing .*Reinstall/);
  });

  it.runIf(process.platform === 'win32')('says when Windows refused to start it', async () => {
    child.error = Object.assign(new Error('spawn UNKNOWN'), {
      code: 'UNKNOWN',
      syscall: `spawn ${CORE}`,
    });
    await expect(runner().run('x')).rejects.toThrow(/Windows would not start/);
  });
});

describe('WindowsScriptRunner — which Photoshop it addresses', () => {
  const install = (comProgId?: string) => ({
    version: '2027',
    path: 'C:\\Program Files\\Adobe\\Adobe Photoshop 2027\\Photoshop.exe',
    comProgId,
  });
  const progIdOfLastCall = () => child.calls.at(-1)!.args[2];

  it('attaches through the versioned ProgID the install carries', async () => {
    // The unversioned ProgID follows whichever release registered last, so it
    // must not be used when the install names a versioned one.
    const r = runner();
    r.useInstall(install('Photoshop.Application.210'));
    await r.run('x');
    expect(progIdOfLastCall()).toBe('Photoshop.Application.210');
  });

  it('falls back to the unversioned ProgID when the install has none', async () => {
    const r = runner();
    r.useInstall(install('Photoshop.Application.210'));
    r.useInstall(install(undefined));
    await r.run('x');
    expect(progIdOfLastCall()).toBe('Photoshop.Application');
  });

  it('drops an earlier versioned ProgID when a later one is refused', async () => {
    const r = runner();
    r.useInstall(install('Photoshop.Application.210'));
    expect(() => r.useInstall(install('Excel.Application'))).toThrow();
    await r.run('x');
    expect(progIdOfLastCall()).toBe('Photoshop.Application');
  });

  it.each([
    'Excel.Application',
    'Photoshop.Application.210.1',
    'Photoshop.Application.210 -script C:\\other.jsx',
    'Photoshop.Application.',
  ])('refuses %j', async (progId) => {
    const r = runner();
    expect(() => r.useInstall(install(progId))).toThrow(/not a Photoshop\.Application ProgID/);
    await r.run('x');
    expect(progIdOfLastCall()).toBe('Photoshop.Application');
  });
});

describe('WindowsScriptRunner — launch', () => {
  it('guards the readiness poll against resolving after the spawn errors', () => {
    // Source-string assertion: spawning Photoshop in a unit test is not
    // practical. Without the guard, a spawn error that rejects the promise
    // could still be followed by the readiness poll resolving it a second
    // time. The poll itself is exercised in launch-readiness.test.ts. Pins
    // intent, not bytes — quote style is left unpinned since transformers vary.
    const launchSrc = (
      new WindowsScriptRunner() as unknown as {
        launch: (...args: unknown[]) => unknown;
      }
    ).launch.toString();
    expect(launchSrc).toMatch(/['"]error['"]/);
    expect(launchSrc).toContain('aborted');
  });
});
