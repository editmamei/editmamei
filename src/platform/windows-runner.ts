import { execFile, spawn } from 'child_process';
import { promisify } from 'util';
import { escapeFormatCharacters } from '../utils/jsx.js';
import { Logger } from '../utils/logger.js';
import { TempDir } from '../utils/temp.js';
import { DEFAULT_SCRIPT_TIMEOUT_MS } from '../utils/operation-timeouts.js';
import { ScriptQueue } from './script-queue.js';
import type { PhotoshopInfo, PlatformAdapter } from './ports.js';
import { runChildWithTimeout, type RunChildResult } from './run-child.js';
import { decodeScriptResult } from './script-result.js';
import { waitForLaunchReady } from './launch-readiness.js';
import { windowsSystemTool } from './windows-system-tool.js';
import { coreBlockedReason, coreMissingReason, resolveCoreBinaryPath } from './core-binary.js';

const execFileAsync = promisify(execFile);

/**
 * Per-attempt cap for the launch readiness probe — a real script round trip
 * (see `launch()`), short enough that a few failed attempts still fit inside
 * `LAUNCH_READY_MAX_WAIT_MS`.
 */
const LAUNCH_PROBE_TIMEOUT_MS = 2_000;

/** Hard cap on the tasklist check itself, so a wedged process table can't hang isRunning(). */
const IS_RUNNING_EXEC_TIMEOUT_MS = 3_000;

/** The ProgID used until an install supplies a versioned one. */
const UNVERSIONED_PROG_ID = 'Photoshop.Application';

/** `Photoshop.Application` or `Photoshop.Application.<digits>`, nothing else. */
const PROG_ID_PATTERN = /^Photoshop\.Application(\.\d+)?$/;

const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);

/**
 * The bytes of a script file for `$.evalFile`: UTF-8 with a byte-order mark,
 * and invisible format characters escaped.
 *
 * Without the mark, ExtendScript recognizes UTF-8 only from a file's opening
 * bytes and otherwise decodes it in the system code page. Wrapped scripts carry
 * non-ASCII text past that window, which a code page such as 949 rejects with
 * "Cannot convert" and 1252 decodes garbled.
 */
export function encodeScriptFile(script: string): Buffer {
  return Buffer.concat([UTF8_BOM, Buffer.from(escapeFormatCharacters(script), 'utf8')]);
}

/** The ids in tasklist's CSV. With no such process it prints a sentence in the system's language instead. */
export const processIdsIn = (csv: string): number[] =>
  [...csv.matchAll(/^"photoshop\.exe","(\d+)"/gim)].map((m) => Number(m[1]));

/** The ids `editmamei-core processes` printed, or undefined for anything that is not such a list. */
export function processIdsFromCore(json: string): number[] | undefined {
  try {
    const { ids } = JSON.parse(json) as { ids?: unknown };
    return Array.isArray(ids) && ids.every((id) => Number.isInteger(id) && id > 0)
      ? (ids as number[])
      : undefined;
  } catch {
    return undefined;
  }
}

/** How full Photoshop is as `editmamei-core processes` printed it, or undefined when it says nothing usable. */
export function howFullFromCore(json: string): number | undefined {
  try {
    const { full } = JSON.parse(json) as { full?: unknown };
    return typeof full === 'number' && full >= 0 && full <= 1 ? full : undefined;
  } catch {
    return undefined;
  }
}

/** Whether `editmamei-core processes` says that the session has no screen, or undefined when it answers nothing usable. */
export function noScreenFromCore(json: string): boolean | undefined {
  try {
    return (JSON.parse(json) as { no_screen?: unknown }).no_screen === true;
  } catch {
    return undefined;
  }
}

/**
 * Why the core binary could not be started, as an error worth reading: Windows
 * refusing it (an application-control or antivirus block), or the file missing
 * from the install. Anything else passes through unchanged.
 */
function spawnFailure(err: unknown, binaryPath: string): unknown {
  const blocked = coreBlockedReason(err, binaryPath);
  if (blocked) return new Error(blocked, { cause: err });
  if ((err as { code?: unknown } | null)?.code === 'ENOENT') {
    return new Error(coreMissingReason(binaryPath), { cause: err });
  }
  return err;
}

/**
 * Drives Photoshop on Windows through COM.
 *
 * There is no COM binding in this process. Each call writes the script to a
 * private temp directory and runs `editmamei-core com`, which attaches to
 * Photoshop, calls `DoJavaScript` to evaluate the file and prints the result
 * (or an `ERROR:` line the decoder turns back into a thrown error). Going
 * through a child process is what makes a wedged Photoshop survivable: a hung
 * COM call is a child we can kill, rather than a blocked call inside our own
 * event loop.
 */
export class WindowsScriptRunner implements PlatformAdapter {
  private readonly logger = new Logger('WindowsScriptRunner');
  private readonly queue = new ScriptQueue(this.logger);
  private readonly coreBinaryPath: () => string;

  /** `coreBinaryPath` is a test seam; production resolves the shipped binary. */
  constructor(coreBinaryPath: () => string = resolveCoreBinaryPath) {
    this.coreBinaryPath = coreBinaryPath;
  }

  /**
   * The COM ProgID the core binary attaches through.
   *
   * Starts as the unversioned ProgID, which works on a machine with one
   * release. `useInstall` swaps in the versioned one the detector matched to
   * the chosen install, so that with several releases side by side scripts
   * reach that install rather than whichever release registered last.
   */
  private progId = UNVERSIONED_PROG_ID;

  useInstall(install: PhotoshopInfo): void {
    // Reset first, so a refused ProgID never leaves the previous install's in place.
    this.progId = UNVERSIONED_PROG_ID;
    const progId = install.comProgId;
    if (!progId) return;
    // Accept only the exact shape the detector produces (the core binary
    // refuses any other too).
    if (!PROG_ID_PATTERN.test(progId)) {
      throw new Error(`COM ProgID "${progId}" is not a Photoshop.Application ProgID`);
    }
    this.progId = progId;
  }

  async run(script: string, timeoutMs: number = DEFAULT_SCRIPT_TIMEOUT_MS): Promise<unknown> {
    // Serialized through the shared queue so Photoshop never receives two
    // interleaved DoJavaScript calls. Load-bearing: concurrent scripts corrupt
    // each other's document state.
    return this.queue.enqueue(() => this.runOnce(script, timeoutMs), timeoutMs);
  }

  /**
   * Write the script into a private directory, run it, then remove the
   * directory.
   *
   * The temp directory carries an unguessable suffix, so another process cannot
   * substitute a file underneath us between write and execute.
   */
  private async runOnce(script: string, timeoutMs: number): Promise<unknown> {
    const dir = await TempDir.create('editmamei-win-');
    try {
      const scriptPath = await dir.write('script.jsx', encodeScriptFile(script));
      const binaryPath = this.coreBinaryPath();

      // Deliberately not execFileAsync: a Photoshop modal dialog blocks the COM
      // call indefinitely, and only a killable child gets us out of it. The
      // helper also lifts the output cap that truncated large script results.
      let result: RunChildResult;
      try {
        result = await runChildWithTimeout(
          binaryPath,
          ['com', '-prog-id', this.progId, '-script', scriptPath],
          { timeout: timeoutMs, diagLabel: 'editmamei-core com' }
        );
      } catch (err) {
        throw spawnFailure(err, binaryPath);
      }
      if (result.stderr) {
        this.logger.warn('Script execution reported a warning', result.stderr);
      }
      // The binary exits 0 with the result, or 1 with an ERROR: line on stdout.
      // Any other failed exit (bad arguments, a crash, a result it could not
      // finish writing) must not decode as a value.
      if (result.exitCode !== 0 && !result.stdout.trimStart().startsWith('ERROR:')) {
        throw new Error(
          `editmamei-core com failed (exit ${result.exitCode}): ` +
            `${result.stderr.trim() || '(no output)'}`
        );
      }
      return decodeScriptResult(result.stdout);
    } finally {
      // The helper waits for the child to exit before resolving, so the
      // script's file handle is released and removal cannot fail with EBUSY.
      await dir.cleanup();
    }
  }

  async isRunning(): Promise<boolean> {
    try {
      const { stdout } = await execFileAsync(
        windowsSystemTool('tasklist.exe'),
        ['/FI', 'IMAGENAME eq Photoshop.exe'],
        { timeout: IS_RUNNING_EXEC_TIMEOUT_MS, windowsHide: true }
      );
      return stdout.toLowerCase().includes('photoshop.exe');
    } catch {
      // tasklist is missing, refused to run, or exceeded its own timeout;
      // treat as "cannot confirm".
      return false;
    }
  }

  /** The core binary answers in a tenth of the time tasklist takes, and this is asked around every remote step. */
  async processIds(): Promise<number[] | undefined> {
    try {
      const ids = processIdsFromCore(await this.askCoreForProcesses());
      if (ids) return ids;
    } catch {
      // tasklist is asked instead.
    }
    try {
      const { stdout } = await execFileAsync(
        windowsSystemTool('tasklist.exe'),
        ['/FI', 'IMAGENAME eq Photoshop.exe', '/FO', 'CSV', '/NH'],
        { timeout: IS_RUNNING_EXEC_TIMEOUT_MS, windowsHide: true }
      );
      return processIdsIn(stdout);
    } catch {
      return undefined;
    }
  }

  async howFull(): Promise<number | undefined> {
    try {
      return howFullFromCore(await this.askCoreForProcesses());
    } catch {
      return undefined;
    }
  }

  async noScreen(): Promise<boolean | undefined> {
    try {
      return noScreenFromCore(await this.askCoreForProcesses());
    } catch {
      return undefined;
    }
  }

  private async askCoreForProcesses(): Promise<string> {
    const { stdout } = await execFileAsync(this.coreBinaryPath(), ['processes'], {
      timeout: IS_RUNNING_EXEC_TIMEOUT_MS,
      windowsHide: true,
    });
    return stdout;
  }

  async launch(executablePath: string): Promise<void> {
    return new Promise((resolve, reject) => {
      this.logger.info('Launching Photoshop', executablePath);
      const child = spawn(executablePath, [], { detached: true, stdio: 'ignore' });
      child.unref();

      // Guards against the readiness poll resolving after a spawn error
      // already rejected this promise.
      let aborted = false;
      child.on('error', (error) => {
        aborted = true;
        reject(new Error(`Could not launch Photoshop at ${executablePath}: ${error.message}`));
      });

      // The probe is a real script round trip, not a process-existence
      // check: Photoshop's process exists within milliseconds of spawning,
      // long before COM is ready to accept a DoJavaScript call, so
      // isRunning() would report "up" while every real script still fails
      // to attach. A rejecting attempt means "not ready yet", not failure.
      const probe = (): Promise<boolean> =>
        this.run("'pong';", LAUNCH_PROBE_TIMEOUT_MS)
          .then(() => true)
          .catch(() => false);

      waitForLaunchReady(probe, { isAborted: () => aborted })
        .catch(() => false) // a probe chain that somehow rejects must not leave this promise unsettled
        .then(() => {
          if (!aborted) resolve();
        });
    });
  }
}
