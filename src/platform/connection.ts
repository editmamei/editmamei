import { Logger } from '../utils/logger.js';
import {
  PHOTOSHOP_BUSY_POLL_MS,
  PHOTOSHOP_BUSY_RETRY_MS,
  PHOTOSHOP_SETTLE_TIMEOUT_MS,
  isBusyRefusal,
  isScriptTimeoutMessage,
} from '../utils/operation-timeouts.js';
import { classifyError } from '../utils/session-log.js';
import { resolveHostPlatform, type HostPlatform } from './host-platform.js';
import type { PhotoshopInfo } from './ports.js';
import { didNotRegister, NO_SCREEN_NOTE } from './no-screen.js';
import {
  FULL,
  FULL_NOTE,
  NOT_ABOUT_ROOM,
  STARTED_AGAIN,
  nearlyFullNote,
  reminder,
} from './restart-notice.js';

// Re-exported so the many modules that already reach for the install record
// through this one keep working; the type itself is declared alongside the
// ports it travels over.
export type { PhotoshopInfo } from './ports.js';

/**
 * Shorten a string for a log line, marking how much was dropped so a reader can
 * tell a truncated script from a short one.
 *
 * @internal exported for unit tests only — not a stable public API.
 */
export function truncateForLog(s: string, maxLen: number): string {
  if (s.length <= maxLen) return s;
  return `${s.slice(0, maxLen)}…[+${s.length - maxLen} chars]`;
}

/**
 * Added to a timeout message that doesn't already say Photoshop may carry on.
 * It says "working" because telemetry's error classes match on message text:
 * "Photoshop ... not ... running" reads as `ps_not_running`, not `timeout`.
 */
const MAY_STILL_BE_WORKING =
  ' Photoshop may still be working on that script, so check its state before retrying.';

/**
 * How long a search that found no Photoshop is trusted before the next one. A search can miss an
 * install, and Photoshop can be installed while the server runs, so the answer never stands for good.
 */
export const NOT_FOUND_TTL_MS = 60_000;

/**
 * How long a confirmed-running Photoshop is trusted before we probe again.
 *
 * The probe spawns a process every time it runs — pure fixed overhead, paid on
 * every script, and multiplied fifteen to twenty-five times over inside an
 * orchestration tool that chains many of them. The trade is that a Photoshop
 * which quits inside the window goes unnoticed until the next script fails
 * against it; that failure clears the latch, so the call after it probes and
 * relaunches as normal.
 */
export const RUNNING_LATCH_TTL_MS = 30_000;

/**
 * The least time one check for an answer gets. A check starts a process, and
 * one cut off near the end of the wait would miss a Photoshop that is free.
 */
const MIN_ANSWER_CHECK_MS = 2_000;

/** How old an answer to "how full is Photoshop" may be while scripts run. Asking starts a process. */
export const HOW_FULL_TTL_MS = 20_000;

/**
 * What became of a script that timed out. `ended`: Photoshop answers again, and it runs one script at a time. `busy`: it
 * does not answer yet. `failed`: it could not be asked, because it has quit or answered with an error. `restarted`: the
 * Photoshop that answers is another one than the one that had the script, so nobody finished it.
 */
export type AfterTimeout = 'ended' | 'busy' | 'failed' | 'restarted';

export interface PhotoshopConnectionOptions {
  /** Injected clock (tests). Defaults to Date.now. */
  now?: () => number;
  /** Injected pause (tests). Defaults to a real timer. */
  sleep?: (ms: number) => Promise<void>;
  /**
   * Injected host (tests). Defaults to resolving the real one — which
   * succeeds on every OS, handing back inert ports where Photoshop cannot
   * exist. Supplying a host lets a test exercise platform-specific behaviour
   * anywhere.
   */
  host?: HostPlatform;
}

/**
 * The server's single handle on the local Photoshop.
 *
 * Owns three things the tool layer should not have to think about: which
 * install we are talking to, whether it is running, and serializing scripts
 * onto it. Everything platform-specific lives behind the adapter resolved at
 * construction.
 */
export class PhotoshopConnection {
  private readonly logger: Logger;
  private readonly host: HostPlatform;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  private photoshopInfo: PhotoshopInfo | null = null;

  /**
   * The in-flight detect(), shared by every concurrent caller.
   *
   * Boot starts a Photoshop probe without awaiting it, so that the MCP
   * handshake is never held up behind a Photoshop round trip. That leaves a
   * window in which the boot probe is still detecting when the first tool call
   * arrives. Both callers used to see a null install, start competing
   * detections, and the loser could resolve null — leaving the connection
   * convinced no Photoshop had been found while one had. Sharing one promise
   * makes the second caller await the first result instead of racing it.
   */
  private detectInFlight: Promise<PhotoshopInfo | null> | null = null;

  /** Whether the last search for an install ended without one. Undefined until one has ended. */
  private lastSearchFoundNone: boolean | undefined;

  /** When that search ended, on `now()`. */
  private lastSearchAt = 0;

  /** Epoch ms until which a running Photoshop is trusted without probing; 0 = stale. */
  private runningLatchUntil = 0;

  /** Set once a script has ever completed against Photoshop. See `hasReachedPhotoshop`. */
  private everReachedPhotoshop = false;

  /** Whether the Photoshop that runs has answered: unlike the above, no longer true once it was found closed. */
  private thisOneAnswered = false;

  /**
   * `awaited` once a script times out. A timeout stops the wait, not Photoshop,
   * which can still be running that script, so the next script waits for
   * Photoshop to answer first. After that, how the wait ended: `failed` when the
   * check broke for another reason than a busy Photoshop, `restarted` when another
   * Photoshop answered than the one that had the script. It lives here because
   * this object is the one thing the host and a separately bundled module both
   * hold: state in a shared utility would exist once per bundle, and a timeout in
   * one wouldn't be seen by the other.
   */
  private answer: 'answered' | 'awaited' | 'failed' | 'restarted' = 'answered';

  /** The Photoshop processes when that script timed out. Undefined: not known. */
  private hadTheScript: Promise<number[] | undefined> = Promise.resolve(undefined);

  /** Whether a full wait for that answer has already run out, so the next ones are short. */
  private waitedInFull = false;

  /** Since when Photoshop has been busy, on `now()`. Undefined once it has taken a script. */
  private busySince: number | undefined;

  /** The end of the line of scripts and waits. See `inLine`. */
  private line: Promise<unknown> = Promise.resolve();

  /** How full Photoshop was when last asked, and when that was. See `restart-notice.ts`. */
  private full: number | undefined;
  private fullAskedAt = -Infinity;

  /** The last reminder given, so each is given once. */
  private reminded = 0;

  private ran = 0;

  constructor(opts: PhotoshopConnectionOptions = {}) {
    this.logger = new Logger('PhotoshopConnection');
    this.now = opts.now ?? Date.now;
    this.sleep = opts.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    // Resolution succeeds anywhere; on a platform Photoshop does not exist
    // for, the ports it hands back refuse every call with the reason.
    this.host = opts.host ?? resolveHostPlatform();
  }

  /**
   * Prove Photoshop is reachable by running a trivial script and checking what
   * comes back. Detecting the install on disk is not enough — that succeeds
   * with Photoshop closed.
   */
  async ping(): Promise<boolean> {
    try {
      this.logger.debug('Pinging Photoshop');
      const result = await this.executeScript("'pong';");
      return typeof result === 'string' && result.trim() === 'pong';
    } catch (error) {
      this.logger.error('Ping failed', error);
      return false;
    }
  }

  /**
   * Resolve the install, sharing one in-flight detection across concurrent
   * callers. A failed detection is not cached, so a transient miss during boot
   * cannot leave the connection permanently convinced there is no Photoshop.
   */
  async ensureDetected(): Promise<PhotoshopInfo | null> {
    if (this.photoshopInfo) return this.photoshopInfo;

    if (!this.detectInFlight) {
      this.detectInFlight = this.host.detector
        .detect()
        .catch((error: unknown) => {
          this.noteSearch(false);
          throw error;
        })
        .then((info) => {
          // Before the hook below: an install the adapter refuses is still on this computer.
          this.noteSearch(!!info);
          if (info) {
            // Hand the install to the adapter BEFORE caching it. The hook
            // validates what it is given and can reject — caching first would
            // leave a permanently half-configured connection that never
            // re-detects, so every later call would fail with the downstream
            // symptom instead of this cause.
            this.host.adapter.useInstall?.(info);
            this.photoshopInfo = info;
          }
          return info;
        })
        .finally(() => {
          // Cleared whatever the outcome, so a failure is retryable.
          this.detectInFlight = null;
        });
    }

    return this.detectInFlight;
  }

  /**
   * Whether Photoshop is known not to be on this computer: the last search ended and found none.
   * It keeps that answer until a later search finds an install; `searched()` runs the next one.
   */
  isKnownMissing(): boolean {
    return this.photoshopInfo === null && this.lastSearchFoundNone === true;
  }

  /**
   * Resolves once a recent search for the install has ended, whatever it found: it searches when none
   * has ended yet, and again when one that found nothing is `NOT_FOUND_TTL_MS` old. Never rejects.
   */
  async searched(): Promise<void> {
    if (this.photoshopInfo || this.lastSearchFoundNone === false) return;
    const recent = this.now() - this.lastSearchAt < NOT_FOUND_TTL_MS;
    if (this.lastSearchFoundNone && recent) return;
    await this.ensureDetected().catch(() => null);
  }

  private noteSearch(found: boolean): void {
    this.lastSearchFoundNone = !found;
    this.lastSearchAt = this.now();
  }

  async getVersion(): Promise<string> {
    try {
      await this.ensureDetected();
      return this.photoshopInfo?.version || 'Unknown';
    } catch (error) {
      this.logger.error('Failed to read the Photoshop version', error);
      throw error;
    }
  }

  async executeScript(script: string, timeout?: number): Promise<unknown> {
    try {
      await this.ensureDetected();
      if (!this.photoshopInfo) {
        throw new Error(
          'Photoshop info not available — the local install could not be detected. ' +
            'Check that Photoshop is installed (set PHOTOSHOP_PATH to override detection).'
        );
      }

      await this.ensureRunning(this.photoshopInfo);

      // Guarded rather than left to the logger's own level check: the argument
      // is built before the call, so the gate inside the logger cannot prevent
      // the work. At the default level this ran on every single script for no
      // observable benefit.
      if (this.logger.isDebugEnabled()) {
        this.logger.debug(
          `Executing script (${script.length} chars, PS ${this.photoshopInfo.version}, ${this.host.os}): ${truncateForLog(script, 200)}`
        );
      }

      const result = await this.inLine((joinedAt) => this.runOnceTaken(script, timeout, joinedAt));
      // A script that ran is itself proof Photoshop is up, so refresh the latch
      // and spare a busy session the probe between calls.
      this.runningLatchUntil = this.now() + RUNNING_LATCH_TTL_MS;
      // Distinct from `photoshopInfo`, which is pure disk/registry detection and
      // says nothing about whether Photoshop ever answered — see `hasReachedPhotoshop`.
      this.everReachedPhotoshop = true;
      this.thisOneAnswered = true;
      this.ran++;
      if (this.now() - this.fullAskedAt >= HOW_FULL_TTL_MS) void this.askHowFull();
      return result;
    } catch (error) {
      // Clear the latch so the next call probes — and can relaunch — rather
      // than trusting a Photoshop that just failed to run something.
      this.runningLatchUntil = 0;
      const timedOut = error instanceof Error && isScriptTimeoutMessage(error.message);
      // Only now: this waits, and a call that comes meanwhile has to find the above.
      const explained = (await this.blameFull(error)) || (await this.blameNoScreen(error));
      this.logFailure(script, error);
      if (timedOut) {
        if (!explained && !/may have kept executing/.test(error.message)) {
          throw new Error(error.message.replace(/\.?\s*$/, '.') + MAY_STILL_BE_WORKING, {
            cause: error,
          });
        }
      }
      throw error;
    }
  }

  /**
   * One script or wait at a time, in the order they join. A script that is tried
   * again keeps its place, so an export sent after an edit can't overtake it, and
   * only one call at a time asks a busy Photoshop whether it is free.
   */
  private inLine<T>(work: (joinedAt: number) => Promise<T>): Promise<T> {
    const joinedAt = this.now();
    const done = this.line.then(() => work(joinedAt));
    // Only the end counts: a result kept here would stay in memory until the next call.
    this.line = done.then(
      () => undefined,
      () => undefined
    );
    return done;
  }

  /**
   * Runs a script, trying again for a short while when Photoshop turns it away.
   * A script that was turned away never started, so nothing runs twice.
   */
  private async runOnceTaken(
    script: string,
    timeout: number | undefined,
    joinedAt: number
  ): Promise<unknown> {
    await this.settleAfterTimeout(joinedAt);
    const limitMs = Math.min(PHOTOSHOP_BUSY_RETRY_MS, timeout ?? Infinity);
    for (;;) {
      try {
        const result = await this.host.adapter.run(script, timeout);
        this.busySince = undefined;
        return result;
      } catch (error) {
        const message = error instanceof Error ? error.message : '';
        // Here, before the next in line starts: it has to find this.
        if (isScriptTimeoutMessage(message)) {
          this.answer = 'awaited';
          this.waitedInFull = false;
          this.busySince = this.now();
          this.hadTheScript = this.processIds().catch(() => undefined);
          throw error;
        }
        if (!isBusyRefusal(message)) {
          this.busySince = undefined;
          throw error;
        }
        if (this.now() + PHOTOSHOP_BUSY_POLL_MS > this.busyUntil(limitMs, joinedAt)) throw error;
      }
      this.logger.debug('Photoshop is busy and took no script; trying again');
      await this.sleep(PHOTOSHOP_BUSY_POLL_MS);
    }
  }

  /**
   * Until when a call keeps asking a busy Photoshop. The time it stood in line
   * while Photoshop was busy counts, so calls sent together wait no longer than
   * one would.
   */
  private busyUntil(limitMs: number, joinedAt: number): number {
    this.busySince ??= this.now();
    return Math.max(joinedAt, this.busySince) + limitMs;
  }

  /**
   * After a script timed out, waits up to `limitMs` for Photoshop to answer
   * again, and says what became of the script.
   */
  async waitForEnd(limitMs: number): Promise<AfterTimeout> {
    return this.inLine(async (joinedAt) => {
      await this.waitForAnswer(limitMs, joinedAt);
      if (this.answer === 'answered') return 'ended';
      return this.answer === 'awaited' ? 'busy' : this.answer;
    });
  }

  /** Whether none of the processes that ran when the script timed out is there any more. Not known reads as no. */
  private async wasRestarted(): Promise<boolean> {
    const before = await this.hadTheScript;
    if (!before) return false;
    const now = await this.processIds().catch(() => undefined);
    return !!now?.length && !now.some((id) => before.includes(id));
  }

  /**
   * Waits for Photoshop to answer after an earlier script timed out, and refuses
   * to run the next one if it doesn't. Any failure but a busy Photoshop means it
   * answered, or is gone, and the script that follows reports that better than
   * this can.
   */
  private async settleAfterTimeout(joinedAt: number): Promise<void> {
    const limitMs = this.waitedInFull ? PHOTOSHOP_BUSY_RETRY_MS : PHOTOSHOP_SETTLE_TIMEOUT_MS;
    const cause = await this.waitForAnswer(limitMs, joinedAt);
    if (this.answer !== 'awaited') return;
    throw new Error(
      `Photoshop did not answer within ${limitMs}ms: an earlier script ` +
        'timed out and may still be working, or a dialog may be open. This call did not run. ' +
        'Try again once Photoshop is free.',
      { cause }
    );
  }

  /**
   * Moves `answer` on from `awaited`, or leaves it there when `limitMs` runs out,
   * and then returns what Photoshop said last. A busy Photoshop either lets a
   * script wait until it times out, or turns it away at once. Both mean it isn't
   * free yet; only the second leaves time to ask again.
   */
  private async waitForAnswer(limitMs: number, joinedAt: number): Promise<unknown> {
    if (this.answer !== 'awaited') return undefined;
    const until = this.busyUntil(limitMs, joinedAt);
    this.logger.debug(
      `Waiting up to ${Math.max(until - this.now(), 0)}ms for Photoshop to answer after a timeout`
    );
    for (;;) {
      try {
        const left = Math.max(until - this.now(), MIN_ANSWER_CHECK_MS);
        await this.host.adapter.run("'ready';", left);
        this.answer = (await this.wasRestarted()) ? 'restarted' : 'answered';
        this.busySince = undefined;
        return undefined;
      } catch (error) {
        const message = error instanceof Error ? error.message : '';
        const timedOut = isScriptTimeoutMessage(message);
        if (!timedOut && !isBusyRefusal(message)) {
          this.answer = 'failed';
          this.busySince = undefined;
          return error;
        }
        if (timedOut || this.now() + PHOTOSHOP_BUSY_POLL_MS > until) {
          if (limitMs >= PHOTOSHOP_SETTLE_TIMEOUT_MS) this.waitedInFull = true;
          return error;
        }
      }
      await this.sleep(PHOTOSHOP_BUSY_POLL_MS);
    }
  }

  /**
   * Make sure Photoshop is up, launching it if not.
   *
   * Skipped entirely while the freshness latch is live. A negative probe is
   * never latched — it falls straight through to the launch.
   */
  private async ensureRunning(info: PhotoshopInfo): Promise<void> {
    if (this.now() < this.runningLatchUntil) return;

    if (await this.host.adapter.isRunning()) {
      this.runningLatchUntil = this.now() + RUNNING_LATCH_TTL_MS;
      return;
    }

    this.thisOneAnswered = false;
    this.logger.info('Photoshop is not running; launching it');
    await this.host.adapter.launch(info.path);
  }

  /**
   * Record a failed script with the surrounding detail that makes it
   * diagnosable: which Photoshop, which platform, how long the script was, and
   * enough of its head to recognize.
   */
  private logFailure(script: string, error: unknown): void {
    const psVersion = this.photoshopInfo?.version ?? 'unknown';
    this.logger.error(
      `Script execution failed (PS ${psVersion}, ${this.host.os}, ${script.length} chars)`,
      error,
      `\n--- script head (200 chars) ---\n${truncateForLog(script, 200)}`
    );

    // Opt-in: dump the whole failing script so it can be replayed by hand. Off
    // by default so template content does not end up in captured logs.
    if (process.env.LOG_SCRIPT_ON_ERROR === '1') {
      this.logger.error(`--- full failing script ---\n${script}\n--- end script ---`);
    }
  }

  getPhotoshopInfo(): PhotoshopInfo | null {
    return this.photoshopInfo;
  }

  /**
   * Whether a script has EVER completed against Photoshop on this connection —
   * i.e. genuine proof of a live round trip, not just that an install was found on
   * disk (`getPhotoshopInfo()` populates from pure detection and stays populated
   * even when Photoshop never answers). Callers that want to piggyback more work
   * onto "Photoshop is reachable" — without risking `ensureRunning()`'s auto-launch
   * as a side effect of a call that was never going to touch Photoshop — must gate
   * on this, not on `getPhotoshopInfo() !== null`.
   *
   * STICKY, not live: once true it stays true for the rest of the process, even
   * after Photoshop quits. It answers "was Photoshop EVER reached on this
   * connection", not "is it running right now" — see `isCurrentlyRunning` for that.
   */
  hasReachedPhotoshop(): boolean {
    return this.everReachedPhotoshop;
  }

  /**
   * Whether Photoshop is running RIGHT NOW, checked directly via the platform
   * adapter's process check — unlike `executeScript`/`ping`, this never launches
   * it (skips `ensureRunning` entirely). For callers that must never be the thing
   * that starts Photoshop even when `hasReachedPhotoshop()` is stale-true (it was
   * reached earlier in the session and has since quit) — the background
   * ps_version probe in EditmameiServer is the motivating case. Cheap: a single
   * process-existence check (`tasklist` / `ps`), not a script round trip.
   */
  async isCurrentlyRunning(): Promise<boolean> {
    if (!this.photoshopInfo) return false;
    try {
      const running = await this.host.adapter.isRunning();
      if (!running) this.thisOneAnswered = false;
      return running;
    } catch {
      return false;
    }
  }

  /** How many scripts have run to their end: whether a call reached Photoshop shows in it. */
  scriptsRun(): number {
    return this.ran;
  }

  /** Asks how full Photoshop is. Never throws, and starts no Photoshop. */
  async askHowFull(): Promise<number | undefined> {
    this.fullAskedAt = this.now();
    try {
      this.full = await this.host.adapter.howFull?.();
    } catch {
      this.full = undefined;
    }
    return this.full;
  }

  /**
   * A failure in a Photoshop that is full gets the reason, and what to do, after what Photoshop said. Returns whether it
   * did.
   */
  private async blameFull(error: unknown): Promise<boolean> {
    if (!(error instanceof Error) || !this.host.adapter.howFull) return false;
    if (error.message.includes(FULL_NOTE)) return true;
    if (NOT_ABOUT_ROOM.has(classifyError(error.message) ?? '')) return false;
    if (((await this.askHowFull()) ?? 0) < FULL) return false;
    error.message = [error.message.trim().replace(/([^.!?])$/, '$1.'), FULL_NOTE]
      .filter(Boolean)
      .join(' ');
    return true;
  }

  /**
   * Why a Photoshop that runs is silent, when the PC tells: it has not answered since it started, and there is no screen.
   * For a call that failed or got no answer; a Photoshop that did answer is only busy. Never throws, and starts nothing.
   */
  async whySilent(): Promise<string | undefined> {
    return this.thisOneAnswered ? undefined : this.noScreenNote();
  }

  private async noScreenNote(): Promise<string | undefined> {
    const { adapter } = this.host;
    if (!adapter.noScreen) return undefined;
    try {
      return (await adapter.noScreen()) && (await adapter.isRunning()) ? NO_SCREEN_NOTE : undefined;
    } catch {
      return undefined;
    }
  }

  /** As blameFull, for a Photoshop that never answered because it started without a screen. */
  private async blameNoScreen(error: unknown): Promise<boolean> {
    if (!(error instanceof Error)) return false;
    if (error.message.includes(NO_SCREEN_NOTE)) return true;
    const { message } = error;
    // Windows says by itself that this Photoshop did not register, whatever an earlier one answered.
    const note = didNotRegister(message)
      ? await this.noScreenNote()
      : isScriptTimeoutMessage(message) || /This call did not run/.test(message)
        ? await this.whySilent()
        : undefined;
    if (!note) return false;
    error.message = `${message.trim().replace(/([^.!?])$/, '$1.')} ${note}`;
    return true;
  }

  /**
   * What to tell the person when Photoshop is nearly full, or nothing. Said once for each reminder, unless `always`: an
   * answer about how Photoshop is doing says it every time.
   */
  restartNotice(always = false): string | undefined {
    const { full } = this;
    if (full === undefined) return undefined;
    const now = reminder(full);
    const due = now > this.reminded;
    if (due || full < STARTED_AGAIN) this.reminded = now;
    if (now === 0 || !(due || always)) return undefined;
    return full >= FULL ? FULL_NOTE : nearlyFullNote(full);
  }

  /** The ids of every Photoshop process, or undefined when that could not be found out. It starts nothing. */
  async processIds(): Promise<number[] | undefined> {
    const { adapter } = this.host;
    if (adapter.processIds) return adapter.processIds();
    return (await this.isCurrentlyRunning()) ? [0] : [];
  }
}
