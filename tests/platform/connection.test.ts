import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import * as connectionModule from '@editmamei/platform/connection.ts';
import {
  HOW_FULL_TTL_MS,
  NOT_FOUND_TTL_MS,
  PhotoshopConnection,
  RUNNING_LATCH_TTL_MS,
} from '@editmamei/platform/connection.ts';
import { NO_SCREEN_NOTE } from '@editmamei/platform/no-screen.ts';
import { FULL_NOTE } from '@editmamei/platform/restart-notice.ts';
import {
  PHOTOSHOP_BUSY_POLL_MS,
  PHOTOSHOP_BUSY_RETRY_MS,
  PHOTOSHOP_SETTLE_TIMEOUT_MS,
} from '@editmamei/utils/operation-timeouts.ts';
import { classifyError } from '@editmamei/utils/session-log.ts';
import type { HostPlatform } from '@editmamei/platform/host-platform.ts';
import type { PhotoshopInfo, PlatformAdapter } from '@editmamei/platform/ports.ts';

/**
 * These exercise the connection's own behaviour — the running-check latch,
 * single-flight detection, and the debug guard — with the host injected rather
 * than resolved, so no real runner or detector is constructed and the suite
 * runs identically on any platform.
 */
const INFO: PhotoshopInfo = {
  version: '2024',
  path: 'C:/Program Files/Adobe/Adobe Photoshop 2024/Photoshop.exe',
};

/**
 * Result queues are indexed by call count and clamp to the last entry once
 * exhausted, so a single-element queue behaves like "always return this".
 */
class MockAdapter implements PlatformAdapter {
  isRunningCalls = 0;
  launchCalls = 0;
  runCalls = 0;
  installsReceived: PhotoshopInfo[] = [];

  constructor(
    private runningResults: boolean[] = [true],
    private runResults: Array<() => unknown> = [() => 'ok']
  ) {}

  private static next<T>(queue: T[], count: number): T {
    return queue[Math.min(count, queue.length - 1)];
  }

  useInstall(install: PhotoshopInfo): void {
    this.installsReceived.push(install);
  }

  async isRunning(): Promise<boolean> {
    const result = MockAdapter.next(this.runningResults, this.isRunningCalls);
    this.isRunningCalls++;
    return result;
  }

  async launch(): Promise<void> {
    this.launchCalls++;
  }

  async run(): Promise<unknown> {
    const fn = MockAdapter.next(this.runResults, this.runCalls);
    this.runCalls++;
    return fn();
  }
}

class MockDetector {
  calls = 0;

  constructor(private impl: () => Promise<PhotoshopInfo | null> = async () => INFO) {}

  use(impl: () => Promise<PhotoshopInfo | null>): void {
    this.impl = impl;
  }

  detect(): Promise<PhotoshopInfo> {
    this.calls++;
    // The port promises an install; a null is the "not found" case these tests
    // drive deliberately, so the cast is confined to this double.
    return this.impl() as Promise<PhotoshopInfo>;
  }
}

function makeConnection(
  adapter: MockAdapter,
  now: () => number,
  detector: MockDetector = new MockDetector(),
  sleep?: (ms: number) => Promise<void>
): PhotoshopConnection {
  const host: HostPlatform = { os: 'win32', adapter, detector };
  return new PhotoshopConnection({ now, host, sleep });
}

describe('PhotoshopConnection — running-check freshness latch', () => {
  it('two calls within the TTL probe exactly once', async () => {
    const adapter = new MockAdapter([true], [() => 'ok']);
    const conn = makeConnection(adapter, () => 1_000_000);

    await conn.executeScript('a');
    await conn.executeScript('b');

    expect(adapter.isRunningCalls).toBe(1);
    expect(adapter.runCalls).toBe(2);
  });

  it('probes again after a failed script', async () => {
    const adapter = new MockAdapter(
      [true],
      [
        () => {
          throw new Error('boom');
        },
        () => 'ok',
      ]
    );
    const conn = makeConnection(adapter, () => 1_000_000);

    await expect(conn.executeScript('a')).rejects.toThrow('boom');
    await conn.executeScript('b');

    expect(adapter.isRunningCalls).toBe(2);
  });

  it('probes again once the TTL has elapsed', async () => {
    let currentTime = 1_000_000;
    const adapter = new MockAdapter([true], [() => 'ok']);
    const conn = makeConnection(adapter, () => currentTime);

    await conn.executeScript('a');
    expect(adapter.isRunningCalls).toBe(1);

    currentTime += RUNNING_LATCH_TTL_MS; // exactly at the boundary
    await conn.executeScript('b');

    expect(adapter.isRunningCalls).toBe(2);
  });

  it('launches on a negative probe and does not latch it', async () => {
    // Photoshop reported not-running, so a launch fires; the script right after
    // a cold launch fails because Photoshop is still starting. That sequence
    // shows the negative probe was never latched, independently of the rule
    // that a successful script refreshes the latch.
    const adapter = new MockAdapter(
      [false, true],
      [
        () => {
          throw new Error('still starting up');
        },
        () => 'ok',
      ]
    );
    const conn = makeConnection(adapter, () => 1_000_000);

    await expect(conn.executeScript('a')).rejects.toThrow('still starting up');
    expect(adapter.launchCalls).toBe(1);
    expect(adapter.isRunningCalls).toBe(1);

    await conn.executeScript('b');
    expect(adapter.isRunningCalls).toBe(2);
  });
});

describe('PhotoshopConnection — handing the install to the adapter', () => {
  it('passes the detected install to the adapter before any script runs', async () => {
    // macOS cannot address Photoshop without the application name carried on
    // the install, so this wiring is what makes the platform work at all.
    const adapter = new MockAdapter([true], [() => 'ok']);
    const conn = makeConnection(adapter, () => 1_000_000);

    await conn.executeScript('a');

    expect(adapter.installsReceived).toEqual([INFO]);
  });

  it('hands it over once, not per call', async () => {
    const adapter = new MockAdapter([true], [() => 'ok']);
    const conn = makeConnection(adapter, () => 1_000_000);

    await conn.executeScript('a');
    await conn.executeScript('b');

    expect(adapter.installsReceived).toHaveLength(1);
  });
});

describe('PhotoshopConnection — a rejecting useInstall must not poison the connection', () => {
  it('does not cache the install when the adapter refuses it', async () => {
    // The adapter validates what it is handed and can reject — macOS refuses an
    // application name it cannot compose into AppleScript. Caching the install
    // before the hook ran would leave the connection permanently
    // half-configured: detection never repeats, so every later call fails with
    // the downstream symptom instead of this cause.
    class RefusingAdapter extends MockAdapter {
      override useInstall(): void {
        throw new Error('application name cannot be composed into AppleScript');
      }
    }

    const adapter = new RefusingAdapter([true], [() => 'ok']);
    const detector = new MockDetector();
    const conn = makeConnection(adapter, () => 1_000_000, detector);

    await expect(conn.executeScript('a')).rejects.toThrow(/cannot be composed/);
    expect(conn.getPhotoshopInfo()).toBeNull();

    // And the failure is retryable rather than latched.
    await expect(conn.executeScript('b')).rejects.toThrow(/cannot be composed/);
    expect(detector.calls).toBe(2);
  });
});

describe('PhotoshopConnection — isCurrentlyRunning (a check that must never launch)', () => {
  it('returns false without probing when photoshopInfo has never been resolved', async () => {
    const adapter = new MockAdapter([true], [() => 'ok']);
    const conn = makeConnection(adapter, () => 1_000_000);

    const running = await conn.isCurrentlyRunning();

    expect(running).toBe(false);
    expect(adapter.isRunningCalls).toBe(0);
  });

  it('never calls launch, even when Photoshop is reported not running', async () => {
    const adapter = new MockAdapter([false], [() => 'ok']);
    const conn = makeConnection(adapter, () => 1_000_000);
    await conn.getVersion(); // populate photoshopInfo without touching the running latch

    const running = await conn.isCurrentlyRunning();

    expect(running).toBe(false);
    expect(adapter.launchCalls).toBe(0);
  });

  it('resolves false, not a rejection, when the adapter check throws', async () => {
    class ThrowingAdapter extends MockAdapter {
      override async isRunning(): Promise<boolean> {
        throw new Error('tasklist failed');
      }
    }
    const adapter = new ThrowingAdapter([true], [() => 'ok']);
    const conn = makeConnection(adapter, () => 1_000_000);
    await conn.getVersion();

    await expect(conn.isCurrentlyRunning()).resolves.toBe(false);
  });

  it('does not refresh the running-check latch — a call right after still probes on its own', async () => {
    const adapter = new MockAdapter([true], [() => 'ok']);
    const conn = makeConnection(adapter, () => 1_000_000);
    await conn.getVersion();

    await conn.isCurrentlyRunning();
    expect(adapter.isRunningCalls).toBe(1);

    // If isCurrentlyRunning had latched this positive result the way ensureRunning
    // does, executeScript would trust it and skip its own probe here.
    await conn.executeScript('a');
    expect(adapter.isRunningCalls).toBe(2);
  });
});

describe('truncateForLog', () => {
  it('passes strings at or under the limit through unchanged', () => {
    expect(connectionModule.truncateForLog('short', 200)).toBe('short');
  });

  it('truncates and appends a remaining-chars marker past the limit', () => {
    const s = 'a'.repeat(500);
    const truncated = connectionModule.truncateForLog(s, 200);
    expect(truncated.startsWith('a'.repeat(200))).toBe(true);
    expect(truncated).toContain('+300 chars');
  });
});

/**
 * The debug line's argument is a template string built around
 * `truncateForLog(script, 200)`. Arguments are evaluated before the call, so
 * the logger's own level check cannot prevent that work — `executeScript`
 * guards the whole block with `isDebugEnabled()` instead.
 *
 * Spying on the exported `truncateForLog` does not intercept the same-module
 * call, since internal references compile to the local binding rather than
 * through the exports object. So this asserts through the observable seam:
 * whether the line reaches stderr at all.
 */
describe('PhotoshopConnection — debug guard on the eagerly built log line', () => {
  let stderrSpy: ReturnType<typeof vi.spyOn>;

  afterEach(() => {
    delete process.env.LOG_LEVEL;
    stderrSpy?.mockRestore();
  });

  it('does not emit the line at the default level', async () => {
    delete process.env.LOG_LEVEL;
    stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const conn = makeConnection(new MockAdapter([true], [() => 'ok']), () => 1_000_000);

    await conn.executeScript('a'.repeat(500));

    const emitted = stderrSpy.mock.calls.some((call: unknown[]) =>
      String(call[0]).includes('Executing script')
    );
    expect(emitted).toBe(false);
  });

  it('emits the truncated line when debug logging is enabled', async () => {
    process.env.LOG_LEVEL = 'DEBUG';
    stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const conn = makeConnection(new MockAdapter([true], [() => 'ok']), () => 1_000_000);

    await conn.executeScript('a'.repeat(500));

    const line = stderrSpy.mock.calls
      .map((call: unknown[]) => String(call[0]))
      .find((text: string) => text.includes('Executing script'));
    expect(line).toBeDefined();
    // Proof the eagerly built truncation actually ran.
    expect(line).toContain('+300 chars');
  });
});

describe('PhotoshopConnection — single-flight detection', () => {
  /**
   * Boot starts a Photoshop probe without awaiting it, so a tool call can
   * arrive while that probe is still detecting. Both callers used to see no
   * install, start competing detections, and the loser could resolve nothing —
   * leaving the connection convinced no Photoshop had been found when one had.
   */
  it('shares one detection across concurrent callers instead of racing', async () => {
    const detector = new MockDetector();
    let release: (v: PhotoshopInfo) => void = () => {};
    const pending = new Promise<PhotoshopInfo>((res) => {
      release = res;
    });
    detector.use(() => pending);

    const conn = makeConnection(new MockAdapter([true], [() => 'ok']), () => 1_000_000, detector);

    // Two callers arrive while detection is still in flight.
    const a = conn.getVersion();
    const b = conn.executeScript("'pong';");
    release(INFO);
    await Promise.all([a, b]);

    expect(detector.calls).toBe(1);
    expect(conn.getPhotoshopInfo()).toEqual(INFO);
  });

  it('does not cache a failed detection — the next call retries', async () => {
    const detector = new MockDetector();
    let attempt = 0;
    detector.use(() => {
      attempt++;
      return Promise.resolve(attempt === 1 ? null : INFO);
    });

    const conn = makeConnection(new MockAdapter([true], [() => 'ok']), () => 1_000_000, detector);

    // The first attempt finds nothing: surfaced as an actionable error rather
    // than a permanently poisoned connection.
    await expect(conn.executeScript("'pong';")).rejects.toThrow(/could not be detected/i);
    // The second succeeds, proving the miss was never latched.
    await conn.executeScript("'pong';");

    expect(detector.calls).toBe(2);
  });
});

describe('PhotoshopConnection: whether Photoshop is on this computer', () => {
  let now = 0;
  beforeEach(() => {
    now = 1_000_000;
  });
  const connect = (detector: MockDetector, adapter = new MockAdapter()) =>
    makeConnection(adapter, () => now, detector);
  const notFound = () => Promise.reject(new Error('No Photoshop install could be found'));

  it('is not known to be missing before a search has ended', async () => {
    let end: (v: PhotoshopInfo | null) => void = () => {};
    const conn = connect(new MockDetector(() => new Promise((res) => (end = res))));
    expect(conn.isKnownMissing()).toBe(false);
    const searched = conn.searched();
    expect(conn.isKnownMissing()).toBe(false);
    end(null);
    await searched;
    expect(conn.isKnownMissing()).toBe(true);
  });

  it('is missing after a search that found none, whether it says so or fails', async () => {
    for (const impl of [async () => null, notFound]) {
      const detector = new MockDetector(impl);
      const conn = connect(detector);
      await conn.searched();
      expect(conn.isKnownMissing()).toBe(true);
    }
  });

  it('is looked for again once the last search is old, and not before', async () => {
    const detector = new MockDetector(notFound);
    const conn = connect(detector);
    await conn.searched();
    detector.use(async () => INFO);
    now += NOT_FOUND_TTL_MS - 1;
    await conn.searched();
    expect(detector.calls).toBe(1);
    expect(conn.isKnownMissing()).toBe(true);
    now += 1;
    await conn.searched();
    expect(detector.calls).toBe(2);
    expect(conn.isKnownMissing()).toBe(false);
    // Found: no search after that, however old.
    now += 10 * NOT_FOUND_TTL_MS;
    await conn.searched();
    expect(detector.calls).toBe(2);
  });

  it('keeps the last answer while it is looked for again, and shares that search', async () => {
    const detector = new MockDetector(notFound);
    const conn = connect(detector);
    await conn.searched();
    now += NOT_FOUND_TTL_MS + 1;
    let end: (v: PhotoshopInfo) => void = () => {};
    detector.use(() => new Promise((res) => (end = res)));
    const both = Promise.all([conn.searched(), conn.searched()]);
    expect(conn.isKnownMissing()).toBe(true);
    end(INFO);
    await both;
    expect(detector.calls).toBe(2);
    expect(conn.isKnownMissing()).toBe(false);
  });

  it('is here again as soon as a script finds it', async () => {
    const detector = new MockDetector(notFound);
    const conn = connect(detector);
    await conn.searched();
    detector.use(async () => INFO);
    await conn.executeScript('a');
    expect(conn.isKnownMissing()).toBe(false);
  });

  it('is not missing when it was found but the adapter refuses it', async () => {
    class RefusingAdapter extends MockAdapter {
      override useInstall(): void {
        throw new Error('refused');
      }
    }
    const conn = connect(new MockDetector(), new RefusingAdapter());
    await conn.searched();
    expect(conn.isKnownMissing()).toBe(false);
  });
});

/**
 * A timeout stops the wait, not Photoshop. The next script waits for Photoshop
 * to answer first, and doesn't run if it never does.
 */
describe('PhotoshopConnection - after a script times out', () => {
  const WINDOWS_TIMEOUT =
    'Script execution timeout after 30000ms (editmamei-core com). Photoshop may have kept executing.';
  const MAC_TIMEOUT =
    'osascript exited with code 1: Photoshop got an error: AppleEvent timed out. (-1712)';
  const READY = "'ready';";

  /** Records what reaches the runner, and answers through `answer`. */
  function recording(answer: (script: string) => unknown = () => 'ok') {
    const ran: Array<{ script: string; timeout?: number }> = [];
    const adapter = new MockAdapter();
    adapter.run = (async (script: string, timeout?: number) => {
      ran.push({ script, timeout });
      return answer(script);
    }) as MockAdapter['run'];
    return { ran, conn: makeConnection(adapter, () => 1_000_000) };
  }

  const scripts = (ran: Array<{ script: string }>) => ran.map((r) => r.script);

  it('waits for Photoshop before the next script, then only once', async () => {
    const { ran, conn } = recording((script) => {
      if (script === 'first') throw new Error(WINDOWS_TIMEOUT);
      return 'ok';
    });
    await expect(conn.executeScript('first')).rejects.toThrow(/timeout/);

    await conn.executeScript('second', 777);
    await conn.executeScript('third');

    expect(scripts(ran)).toEqual(['first', READY, 'second', 'third']);
    expect(ran[1].timeout).toBe(PHOTOSHOP_SETTLE_TIMEOUT_MS);
    // The wait doesn't come out of the script's own time.
    expect(ran[2].timeout).toBe(777);
  });

  it('does not wait when nothing timed out', async () => {
    const { ran, conn } = recording();
    await conn.executeScript('first');
    await conn.executeScript('second');
    expect(scripts(ran)).toEqual(['first', 'second']);
  });

  it('does not wait after a failure that is not a timeout', async () => {
    const { ran, conn } = recording((script) => {
      if (script === 'first') throw new Error('some other Photoshop failure');
      return 'ok';
    });
    await expect(conn.executeScript('first')).rejects.toThrow(/other/);
    await conn.executeScript('second');
    expect(scripts(ran)).toEqual(['first', 'second']);
  });

  it('does not read a file name as a timeout', async () => {
    const { ran, conn } = recording((script) => {
      if (script === 'first') throw new Error('Could not open E:/photos/IMG-1712.dng');
      return 'ok';
    });
    await expect(conn.executeScript('first')).rejects.toThrow(/^Could not open/);
    await conn.executeScript('second');
    expect(scripts(ran)).toEqual(['first', 'second']);
  });

  it('fails without running the script while Photoshop still does not answer, then tries again', async () => {
    let busy = true;
    const { ran, conn } = recording((script) => {
      if (script === 'first' || busy) throw new Error(WINDOWS_TIMEOUT);
      return 'ok';
    });
    await expect(conn.executeScript('first')).rejects.toThrow(/timeout/);

    await expect(conn.executeScript('second')).rejects.toThrow(/This call did not run/);
    expect(scripts(ran)).toEqual(['first', READY]);

    busy = false;
    await conn.executeScript('third');
    expect(scripts(ran)).toEqual(['first', READY, READY, 'third']);
  });

  it('runs the script when the wait fails for any other reason', async () => {
    const { ran, conn } = recording((script) => {
      if (script === 'first') throw new Error(WINDOWS_TIMEOUT);
      if (script === READY) throw new Error('some other Photoshop failure');
      return 'ok';
    });
    await expect(conn.executeScript('first')).rejects.toThrow(/timeout/);
    await expect(conn.executeScript('second')).resolves.toBe('ok');
    expect(scripts(ran)).toEqual(['first', READY, 'second']);
  });

  it('waitForEnd waits for the answer itself, so the next script goes straight through', async () => {
    const { ran, conn } = recording((script) => {
      if (script === 'first') throw new Error(WINDOWS_TIMEOUT);
      return 'ok';
    });
    await expect(conn.executeScript('first')).rejects.toThrow(/timeout/);

    await expect(conn.waitForEnd(10_000)).resolves.toBe('ended');
    await conn.executeScript('probe');

    expect(scripts(ran)).toEqual(['first', READY, 'probe']);
    expect(ran[1].timeout).toBe(10_000);
  });

  it('waitForEnd says busy when Photoshop does not answer, and the next script still waits', async () => {
    let busy = true;
    const { ran, conn } = recording((script) => {
      if (script === 'first' || busy) throw new Error(WINDOWS_TIMEOUT);
      return 'ok';
    });
    await expect(conn.executeScript('first')).rejects.toThrow(/timeout/);

    await expect(conn.waitForEnd(10_000)).resolves.toBe('busy');
    busy = false;
    await conn.executeScript('second');

    expect(scripts(ran)).toEqual(['first', READY, READY, 'second']);
    // Ten seconds is not the full wait, so the next script still gets that.
    expect(ran[2].timeout).toBe(PHOTOSHOP_SETTLE_TIMEOUT_MS);
  });

  it('waitForEnd says failed when the check fails for another reason, such as a Photoshop that is gone', async () => {
    const { conn } = recording((script) => {
      if (script === 'first') throw new Error(WINDOWS_TIMEOUT);
      throw new Error('could not attach to Photoshop over COM');
    });
    await expect(conn.executeScript('first')).rejects.toThrow(/timeout/);
    await expect(conn.waitForEnd(10_000)).resolves.toBe('failed');
  });

  it.each([
    ['another Photoshop answers', [11], [12], 'restarted'],
    ['the same one answers', [11], [11, 12], 'ended'],
    ['the processes were not known then', undefined, [12], 'ended'],
    ['the processes are not known now', [11], undefined, 'ended'],
    ['no process is found now', [11], [], 'ended'],
  ] as const)('waitForEnd tells a restart when %s', async (_when, before, now, after) => {
    let ids: readonly number[] | undefined = before;
    let asked = 0;
    const adapter = new MockAdapter() as MockAdapter & {
      processIds(): Promise<number[] | undefined>;
    };
    adapter.processIds = async () => {
      asked++;
      return ids && [...ids];
    };
    adapter.run = (async (script: string) => {
      if (script === 'first') throw new Error(WINDOWS_TIMEOUT);
      return 'ok';
    }) as MockAdapter['run'];
    const conn = makeConnection(adapter, () => 1_000_000);
    await conn.executeScript('before');
    // Listing them starts a process, so only a timeout does it.
    expect(asked).toBe(0);
    await expect(conn.executeScript('first')).rejects.toThrow(/timeout/);
    ids = now;
    await expect(conn.waitForEnd(10_000)).resolves.toBe(after);
    await expect(conn.executeScript('next')).resolves.toBe('ok');
    // Whoever asks later gets the same answer.
    await expect(conn.waitForEnd(10_000)).resolves.toBe(after);
  });

  it('says Photoshop may still be working on macOS, where the runner message does not', async () => {
    const { conn } = recording(() => {
      throw new Error(MAC_TIMEOUT);
    });
    await expect(conn.executeScript('first')).rejects.toThrow(
      /AppleEvent timed out.*Photoshop may still be working on that script/
    );
  });

  it('keeps the sentences apart on the queue watchdog fallback, which has no full stop', async () => {
    const { conn } = recording(() => {
      throw new Error('Script execution timeout');
    });
    await expect(conn.executeScript('first')).rejects.toThrow(
      /^Script execution timeout\. Photoshop may still be working/
    );
  });

  it('does not say it twice when the runner message already does', async () => {
    const { conn } = recording(() => {
      throw new Error(WINDOWS_TIMEOUT);
    });
    const error = await conn.executeScript('first').catch((e: Error) => e);
    expect((error as Error).message).toBe(WINDOWS_TIMEOUT);
  });

  it('the timeout counts as a timeout, and the call refused after it as ps_busy_after_timeout', async () => {
    const { conn } = recording(() => {
      throw new Error(MAC_TIMEOUT);
    });
    const timedOut = (await conn.executeScript('first').catch((e: Error) => e)) as Error;
    expect(timedOut.message).toMatch(/may still be working/);
    expect(classifyError(timedOut.message)).toBe('timeout');

    // The refused call never ran, so one stuck script is one timeout in telemetry.
    const stillBusy = (await conn.executeScript('second').catch((e: Error) => e)) as Error;
    expect(stillBusy.message).toMatch(/This call did not run/);
    expect(classifyError(stillBusy.message)).toBe('ps_busy_after_timeout');
  });
});

/** Windows turns a script away at once while Photoshop has a dialog open or is working. */
describe('PhotoshopConnection - a Photoshop that turns scripts away', () => {
  const TIMEOUT = 'Script execution timeout after 30000ms. Photoshop may have kept executing.';
  const REFUSED =
    'Photoshop.Application.210 did not answer the lookup of DoJavaScript: ' +
    'The message filter indicated that the application is busy (0x8001010A)';
  const READY = "'ready';";
  const START = 1_000_000;

  /** Photoshop turns every script away until `freeAt` on the clock; `answer` decides after that. */
  function refusing(freeAt: number, answer: (script: string) => unknown = () => 'ok') {
    const ran: string[] = [];
    const limits: Array<number | undefined> = [];
    const at = { now: START, freeAt };
    const adapter = new MockAdapter();
    adapter.run = (async (script: string, timeout?: number) => {
      ran.push(script);
      limits.push(timeout);
      if (script !== 'slow' && at.now < at.freeAt) throw new Error(REFUSED);
      return answer(script);
    }) as MockAdapter['run'];
    const conn = makeConnection(
      adapter,
      () => at.now,
      new MockDetector(),
      async (ms) => {
        at.now += ms;
      }
    );
    return { ran, limits, at, conn };
  }

  /** The same, after a script that timed out. */
  async function afterTimeout(freeAt: number) {
    const r = refusing(freeAt, (script) => {
      if (script === 'slow') throw new Error(TIMEOUT);
      return 'ok';
    });
    await expect(r.conn.executeScript('slow')).rejects.toThrow(/timeout/);
    r.ran.length = 0;
    r.limits.length = 0;
    return r;
  }

  it('after a timeout, keeps waiting through the refusals and then runs the script', async () => {
    const { ran, conn } = await afterTimeout(START + 20_000);
    await expect(conn.executeScript('next')).resolves.toBe('ok');
    expect(ran.at(-1)).toBe('next');
    expect(ran.slice(0, -1).every((s) => s === READY)).toBe(true);
    // Answered once: the script after it doesn't ask again.
    ran.length = 0;
    await conn.executeScript('third');
    expect(ran).toEqual(['third']);
  });

  it('answers at the very end of the full wait, and gives up just after it', async () => {
    const inTime = await afterTimeout(START + PHOTOSHOP_SETTLE_TIMEOUT_MS);
    await expect(inTime.conn.executeScript('next')).resolves.toBe('ok');

    const late = await afterTimeout(START + PHOTOSHOP_SETTLE_TIMEOUT_MS + 1);
    const error = (await late.conn.executeScript('next').catch((e: Error) => e)) as Error;
    expect(error.message).toMatch(/did not answer within 30000ms.*This call did not run/);
    expect(classifyError(error.message)).toBe('ps_busy_after_timeout');
    expect(late.ran).not.toContain('next');
    expect(late.at.now - START).toBe(PHOTOSHOP_SETTLE_TIMEOUT_MS);
  });

  it('waits only shortly once a full wait has run out, until Photoshop answers or another script times out', async () => {
    const { ran, at, conn } = await afterTimeout(Infinity);
    await expect(conn.executeScript('next')).rejects.toThrow(/within 30000ms/);
    const before = at.now;
    await expect(conn.executeScript('next')).rejects.toThrow(/within 5000ms/);
    expect(at.now - before).toBe(PHOTOSHOP_BUSY_RETRY_MS);

    at.freeAt = at.now;
    await expect(conn.executeScript('slow')).rejects.toThrow(/timeout/);
    at.freeAt = Infinity;
    await expect(conn.executeScript('next')).rejects.toThrow(/within 30000ms/);
    expect(ran).not.toContain('next');
  });

  it('waitForEnd waits through refusals up to its own limit, and not past it', async () => {
    const inTime = await afterTimeout(START + 10_000);
    await expect(inTime.conn.waitForEnd(10_000)).resolves.toBe('ended');

    const late = await afterTimeout(START + 10_001);
    await expect(late.conn.waitForEnd(10_000)).resolves.toBe('busy');
    expect(late.at.now - START).toBe(10_000);
  });

  it('a full waitForEnd without an answer makes the next wait short', async () => {
    const { conn } = await afterTimeout(Infinity);
    await expect(conn.waitForEnd(PHOTOSHOP_SETTLE_TIMEOUT_MS)).resolves.toBe('busy');
    await expect(conn.executeScript('next')).rejects.toThrow(/within 5000ms/);
  });

  it('gives the last check time to start, however little of the wait is left', async () => {
    const { limits, conn } = await afterTimeout(Infinity);
    await expect(conn.executeScript('next')).rejects.toThrow(/did not answer/);
    expect(limits[0]).toBe(PHOTOSHOP_SETTLE_TIMEOUT_MS);
    expect(limits.at(-1)).toBe(2_000);
  });

  it('says in the cause how Photoshop stayed busy', async () => {
    const { conn } = await afterTimeout(Infinity);
    const error = (await conn.executeScript('next').catch((e: Error) => e)) as Error;
    expect((error.cause as Error).message).toBe(REFUSED);
  });

  it('tries again when Windows refuses already at the attach', async () => {
    const attach = 'could not attach to Photoshop over COM - The application is busy (0x8001010A)';
    let first = true;
    const { ran, conn } = refusing(0, () => {
      if (first) {
        first = false;
        throw new Error(attach);
      }
      return 'ok';
    });
    await expect(conn.executeScript('edit')).resolves.toBe('ok');
    expect(ran).toEqual(['edit', 'edit']);
  });

  it('without a timeout before it, tries a refused script again for a short while', async () => {
    const { ran, conn } = refusing(START + PHOTOSHOP_BUSY_RETRY_MS);
    await expect(conn.executeScript('edit')).resolves.toBe('ok');
    expect(new Set(ran)).toEqual(new Set(['edit']));
  });

  it('gives up on a refused script after that, with what Windows said', async () => {
    const { at, conn } = refusing(START + PHOTOSHOP_BUSY_RETRY_MS + 1);
    await expect(conn.executeScript('edit')).rejects.toThrow(REFUSED);
    expect(at.now - START).toBe(PHOTOSHOP_BUSY_RETRY_MS);
  });

  it("never tries longer than the script's own time", async () => {
    const { at, conn } = refusing(Infinity);
    await expect(conn.executeScript('edit', 1_200)).rejects.toThrow(REFUSED);
    expect(at.now - START).toBe(2 * PHOTOSHOP_BUSY_POLL_MS);
  });

  it('does not send a script again that failed on its own, even when its text holds the code', async () => {
    for (const message of ['some other failure', 'Layer "a (0x8001010A) b" not found', TIMEOUT]) {
      const { ran, conn } = refusing(0, () => {
        throw new Error(message);
      });
      await expect(conn.executeScript('edit')).rejects.toThrow();
      expect(ran).toEqual(['edit']);
    }
  });
});

describe('PhotoshopConnection - several calls and a busy Photoshop', () => {
  const TIMEOUT = 'Script execution timeout after 30000ms. Photoshop may have kept executing.';
  const REFUSED = 'The message filter indicated that the application is busy (0x8001010A)';
  const READY = "'ready';";

  /** `slow` times out; `answer` decides on everything else, with the time since the start. */
  function shared(answer: (script: string, elapsed: number) => unknown) {
    const ran: string[] = [];
    const at = { now: 1_000_000 };
    const start = at.now;
    const adapter = new MockAdapter();
    adapter.run = (async (script: string) => {
      ran.push(script);
      if (script === 'slow') throw new Error(TIMEOUT);
      return answer(script, at.now - start);
    }) as MockAdapter['run'];
    const conn = makeConnection(
      adapter,
      () => at.now,
      new MockDetector(),
      async (ms) => {
        at.now += ms;
      }
    );
    return {
      ran,
      conn,
      elapsed: () => at.now - start,
      pass: (ms: number) => {
        at.now += ms;
      },
    };
  }
  const refuse = () => {
    throw new Error(REFUSED);
  };

  it('waitForEnd says failed when another call found the check broken, not that Photoshop answered', async () => {
    const { ran, conn } = shared((script) => {
      if (script === READY) throw new Error('The remote procedure call failed (0x800706BE)');
      return 'ok';
    });
    await expect(conn.executeScript('slow')).rejects.toThrow(/timeout/);
    await conn.executeScript('other');
    await expect(conn.waitForEnd(30_000)).resolves.toBe('failed');
    expect(ran).toEqual(['slow', READY, 'other']);
  });

  it('one answer is enough for every call that waits', async () => {
    const { ran, conn } = shared((_script, elapsed) => (elapsed < 3_000 ? refuse() : 'ok'));
    await expect(conn.executeScript('slow')).rejects.toThrow(/timeout/);
    const ended = conn.waitForEnd(30_000);
    await Promise.all([conn.executeScript('a'), conn.executeScript('b')]);
    await expect(ended).resolves.toBe('ended');
    // Refused at 0 to 2.5 s and answered at 3 s: seven checks for the three of them.
    expect(ran).toEqual(['slow', ...Array(7).fill(READY), 'a', 'b']);
  });

  it('a call already in line when another times out gets the full wait', async () => {
    const { conn, elapsed } = shared((_script, t) => (t < 20_000 ? refuse() : 'ok'));
    const slow = conn.executeScript('slow');
    const next = conn.executeScript('next');
    await expect(slow).rejects.toThrow(/timeout/);
    await expect(next).resolves.toBe('ok');
    expect(elapsed()).toBeGreaterThanOrEqual(20_000);
  });

  it('a script that is tried again keeps its place before the ones sent after it', async () => {
    const done: string[] = [];
    let first = true;
    const { conn } = shared((script) => {
      if (!first) return done.push(script);
      first = false;
      return refuse();
    });
    await Promise.all([conn.executeScript('crop'), conn.executeScript('export')]);
    expect(done).toEqual(['crop', 'export']);
  });

  it('a call behind one that gives up sooner still gets the rest of its own time', async () => {
    const { conn } = shared((_script, elapsed) => (elapsed < 4_500 ? refuse() : 'ok'));
    const probe = conn.executeScript('probe', 3_000);
    const edit = conn.executeScript('edit');
    await expect(probe).rejects.toThrow(REFUSED);
    await expect(edit).resolves.toBe('ok');
  });

  it('a wait behind a shorter one goes on to its own limit', async () => {
    const { conn, elapsed } = shared((_script, t) => (t < 25_000 ? refuse() : 'ok'));
    await expect(conn.executeScript('slow')).rejects.toThrow(/timeout/);
    const open = conn.waitForEnd(10_000);
    const save = conn.waitForEnd(30_000);
    await expect(open).resolves.toBe('busy');
    await expect(save).resolves.toBe('ended');
    expect(elapsed()).toBe(25_000);
  });

  it('a new busy spell gets its full time, whatever another call gave up on before it', async () => {
    // Past 30 s, the full time of the spell that `a` gave up on at 5 s, and within that of the new one.
    const { conn, elapsed } = shared((_script, t) => (t < 34_000 ? refuse() : 'ok'));
    const a = conn.executeScript('a');
    const slow = conn.executeScript('slow');
    const c = conn.executeScript('c');
    await expect(a).rejects.toThrow(REFUSED);
    await expect(slow).rejects.toThrow(/timeout/);
    await expect(c).resolves.toBe('ok');
    expect(elapsed()).toBe(34_000);
  });

  it.each([
    ['ends well', undefined],
    ['fails', 'No such element'],
  ])('a busy spell is over once Photoshop takes a script, also when it %s', async (_how, error) => {
    // `a` is refused, taken half a second later, and runs for 10 s. Then Photoshop is busy again, for 3 s.
    const { conn, elapsed, pass } = shared((script, t): unknown => {
      if (script === 'a') {
        if (t === 0) return refuse();
        pass(10_000);
        if (error) throw new Error(error);
        return 'ok';
      }
      return t < 13_500 ? refuse() : 'ok';
    });
    const a = conn.executeScript('a');
    const c = conn.executeScript('c');
    await (error ? expect(a).rejects.toThrow(error) : expect(a).resolves.toBe('ok'));
    await expect(c).resolves.toBe('ok');
    expect(elapsed()).toBe(13_500);
  });

  it('calls that stood in line while another gave up ask once, so together they wait no longer', async () => {
    const { ran, conn, elapsed } = shared(refuse);
    const calls = ['a', 'b', 'c'].map((s) => conn.executeScript(s));
    for (const r of await Promise.allSettled(calls)) expect(r.status).toBe('rejected');
    expect(elapsed()).toBe(PHOTOSHOP_BUSY_RETRY_MS);
    expect(ran.filter((s) => s !== 'a')).toEqual(['b', 'c']);
    // The next call was not in that line: it tries for its own time.
    await expect(conn.executeScript('d')).rejects.toThrow(REFUSED);
    expect(elapsed()).toBe(2 * PHOTOSHOP_BUSY_RETRY_MS);
  });
});

describe('a Photoshop that is running out of window objects', () => {
  let clock = 0;
  const asked = { full: undefined as number | undefined | Error, times: 0 };
  class Filling extends MockAdapter {
    async howFull(): Promise<number | undefined> {
      asked.times++;
      if (asked.full instanceof Error) throw asked.full;
      return asked.full;
    }
  }
  const at = (full: number | undefined | Error, runs?: Array<() => unknown>) => {
    clock = 0;
    Object.assign(asked, { full, times: 0 });
    return makeConnection(new Filling([true], runs), () => clock);
  };
  const fails = (message: string) => () => {
    throw new Error(message);
  };
  /** A script, and the answer to the question it started. */
  const step = async (conn: PhotoshopConnection, full?: number) => {
    if (full !== undefined) asked.full = full;
    clock += HOW_FULL_TTL_MS;
    await conn.executeScript('1');
    await Promise.resolve();
    await Promise.resolve();
  };

  it('is asked about once in a while, not for every script', async () => {
    const conn = at(0.3);
    await conn.executeScript('1');
    clock = HOW_FULL_TTL_MS - 1;
    await conn.executeScript('1');
    expect(asked.times).toBe(1);
    clock = HOW_FULL_TTL_MS;
    await conn.executeScript('1');
    expect(asked.times).toBe(2);
    expect(conn.scriptsRun()).toBe(3);
  });

  it('says so once for each reminder, and again after it was started again', async () => {
    const conn = at(0.849);
    await step(conn);
    expect(conn.restartNotice()).toBeUndefined();
    await step(conn, 0.85);
    expect(conn.restartNotice()).toContain('85% used');
    expect(conn.restartNotice()).toBeUndefined();
    await step(conn, 0.899);
    expect(conn.restartNotice()).toBeUndefined();
    await step(conn, 0.9);
    expect(conn.restartNotice()).toContain('90% used');
    await step(conn, 0.95);
    expect(conn.restartNotice()).toContain('95% used');
    await step(conn, 0.969);
    expect(conn.restartNotice()).toBeUndefined();
    await step(conn, 0.97);
    expect(conn.restartNotice()).toBe(FULL_NOTE);
    await step(conn, 1);
    expect(conn.restartNotice()).toBeUndefined();
    await step(conn, 0.26);
    expect(conn.restartNotice()).toBeUndefined();
    await step(conn, 0.86);
    expect(conn.restartNotice()).toContain('86% used');
  });

  it('does not say it again when the share only wavers, or once was not known', async () => {
    const conn = at(0.86);
    await step(conn);
    expect(conn.restartNotice()).toContain('86% used');
    for (const full of [0.84, 0.86, new Error('no core'), 0.86, 0.8, 0.86]) {
      asked.full = full;
      await step(conn);
      expect(conn.restartNotice()).toBeUndefined();
    }
    await step(conn, 0.799);
    expect(conn.restartNotice()).toBeUndefined();
    await step(conn, 0.86);
    expect(conn.restartNotice()).toContain('86% used');
  });

  it('says so every time to someone who asks how it is', async () => {
    const conn = at(0.88);
    await conn.askHowFull();
    expect(conn.restartNotice(true)).toContain('88% used');
    expect(conn.restartNotice(true)).toContain('88% used');
    asked.full = 0.4;
    await conn.askHowFull();
    expect(conn.restartNotice(true)).toBeUndefined();
  });

  it.each([
    ['Could not complete the Duplicate command', 'Could not complete the Duplicate command. '],
    ['There is not enough memory (RAM).', 'There is not enough memory (RAM). '],
    ['', ''],
  ])('explains a failure once it is full: "%s"', async (message, start) => {
    const conn = at(0.97, [fails(message)]);
    const error = (await conn.executeScript('1').catch((e: Error) => e)) as Error;
    expect(error.message).toBe(start + FULL_NOTE);
    expect(classifyError(`Error rendering preview: ${error.message}`)).toBe('ps_full');
  });

  it.each([
    ['is not full yet', 0.969],
    ['does not say how full it is', undefined],
    ['cannot be asked', new Error('no core')],
  ])('leaves a failure as it is when Photoshop %s', async (_name, full) => {
    const conn = at(full, [fails('boom')]);
    await expect(conn.executeScript('1')).rejects.toThrow(/^boom$/);
  });

  it('leaves a failure that names what was wrong with the request as it is', async () => {
    const conn = at(1, [fails('Layer not found: Sky')]);
    await expect(conn.executeScript('1')).rejects.toThrow(/^Layer not found: Sky$/);
  });

  it('explains one failure that two calls share once', async () => {
    const shared = new Error('boom.');
    const conn = at(1, [
      () => {
        throw shared;
      },
    ]);
    for (let i = 0; i < 2; i++)
      await expect(conn.executeScript('1')).rejects.toHaveProperty('message', `boom. ${FULL_NOTE}`);
  });

  it('makes a call that comes while it is asked wait for Photoshop, as after any timeout', async () => {
    let answer: (full: number) => void = () => {};
    const ran: string[] = [];
    class Slow extends MockAdapter {
      howFull(): Promise<number | undefined> {
        return new Promise((resolve) => (answer = resolve));
      }
      override async run(script?: string): Promise<unknown> {
        ran.push(String(script));
        if (script === 'first') throw new Error('Script execution timeout after 30000ms (x).');
        return 'ok';
      }
    }
    const conn = makeConnection(new Slow(), () => 0);
    const first = conn.executeScript('first').catch((e: Error) => e.message);
    await vi.waitFor(() => expect(ran).toEqual(['first']));
    await Promise.resolve();
    await conn.executeScript('second');
    expect(ran).toEqual(['first', "'ready';", 'second']);
    answer(0.2);
    expect(await first).toContain('may still be working');
  });

  it('still counts a timeout as one, so the next script waits for an answer', async () => {
    const late = 'Script execution timeout after 30000ms (editmamei-core com).';
    const conn = at(1, [fails(late), fails(late)]);
    const first = (await conn.executeScript('1').catch((e: Error) => e)) as Error;
    expect(first.message).toBe(`${late} ${FULL_NOTE}`);
    await expect(conn.executeScript('2')).rejects.toThrow('This call did not run');
  });

  it('says nothing where the system has no such limit', async () => {
    const conn = makeConnection(new MockAdapter([true], [fails('No open document')]), () => 0);
    await expect(conn.executeScript('1')).rejects.toThrow(/^No open document$/);
    expect(await conn.askHowFull()).toBeUndefined();
    expect(conn.restartNotice(true)).toBeUndefined();
  });
});

describe('a Photoshop that never answered, on a PC without a screen', () => {
  const LATE = 'Script execution timeout after 30000ms (editmamei-core com).';
  const UNREGISTERED =
    'could not attach to Photoshop over COM - Server execution failed (0x80080005)';
  const fails = (message: string) => () => {
    throw new Error(message);
  };
  const at = (
    noScreen: boolean | undefined | Error,
    runs: Array<() => unknown>,
    running: boolean[] = [true]
  ) => {
    const adapter = Object.assign(new MockAdapter(running, runs), {
      noScreen: async () => {
        if (noScreen instanceof Error) throw noScreen;
        return noScreen;
      },
    });
    return makeConnection(adapter, () => 0);
  };
  const says = async (conn: PhotoshopConnection) =>
    ((await conn.executeScript('1').catch((e: Error) => e)) as Error).message;

  it.each([LATE, UNREGISTERED])(
    'is given the missing screen as the reason: %s',
    async (message) => {
      const conn = at(true, [fails(message)]);
      const said = await says(conn);
      expect(said).toBe(`${message.replace(/\)$/, ').')} ${NO_SCREEN_NOTE}`);
      expect(said).not.toContain('may still be working');
      expect(classifyError(said)).toBe('ps_no_screen');
      expect(await conn.whySilent()).toBe(NO_SCREEN_NOTE);
    }
  );

  it('is given it too when the call was not sent, because an earlier one got no answer', async () => {
    const conn = at(true, [fails(LATE)]);
    await says(conn);
    expect(await says(conn)).toMatch(/This call did not run.*has no screen now/);
  });

  it.each([
    ['there is a screen', false],
    ['it is not known', undefined],
    ['it could not be asked', new Error('no core')],
  ])('keeps the usual words when %s', async (_name, noScreen) => {
    const conn = at(noScreen, [fails(LATE)]);
    expect(await says(conn)).toContain('Photoshop may still be working');
    expect(await conn.whySilent()).toBeUndefined();
  });

  it('keeps the words of a failure that is an answer', async () => {
    expect(await says(at(true, [fails('Layer not found: Sky')]))).toBe('Layer not found: Sky');
  });

  it('does not blame the screen for a Photoshop that answered before and is only busy', async () => {
    const conn = at(true, [() => 'ok', fails(LATE)]);
    await conn.executeScript('1');
    expect(await says(conn)).toContain('Photoshop may still be working');
    expect(await conn.whySilent()).toBeUndefined();
  });

  it('counts anew once Photoshop was found closed', async () => {
    const conn = at(true, [() => 'ok', fails(LATE)], [true, false, true]);
    await conn.executeScript('1');
    expect(await conn.whySilent()).toBeUndefined();
    expect(await conn.isCurrentlyRunning()).toBe(false);
    expect(await conn.whySilent()).toBe(NO_SCREEN_NOTE);
    expect(await says(conn)).toContain(NO_SCREEN_NOTE);
  });

  it('is not said of a Photoshop that is closed', async () => {
    expect(await at(true, [fails(LATE)], [true, false]).whySilent()).toBe(NO_SCREEN_NOTE);
    expect(await at(true, [fails(LATE)], [false]).whySilent()).toBeUndefined();
  });
});
