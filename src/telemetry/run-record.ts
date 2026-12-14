/**
 * How the previous run of this engine ended, for the boot ping (`prev_exit`, `prev_uptime`).
 *
 * Each running process keeps a small record at `~/.editmamei/telemetry-runs/<pid>.json`: when it
 * started, when it was last seen, and, once it knows, how it ended. The next process to start claims
 * the records of processes that are gone, reports the most recent one, and deletes them all; older
 * ones go unreported, so the counts are a floor. A record is deleted before the boot ping carrying
 * it is delivered, so a process killed before its first send loses that one report. A
 * crash loop then reads as short runs that ended with `crash` or `unknown`, and a client that
 * starts a new process per call as short runs that ended with `client_closed`.
 *
 * Only two fixed tokens leave the machine: the exit kind and an uptime bucket. The record holds
 * times and nothing else. Nothing here throws: a record that can't be read, written or deleted is
 * skipped.
 */

import { homedir } from 'node:os';
import { join } from 'node:path';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, renameSync } from 'node:fs';
import { isPidAlive as defaultIsPidAlive } from './outbox.js';

/**
 * How a run ended. `unknown`: it never wrote an end (killed outright, a hard crash, a power loss),
 * which is how a client that kills its server process looks, on Windows above all.
 */
export const RUN_EXITS = ['client_closed', 'signal', 'crash', 'exit', 'unknown'] as const;
export type RunExit = (typeof RUN_EXITS)[number];

/** Uptime buckets. For an `unknown` exit the uptime runs to the last heartbeat, so it's a floor. */
export const RUN_UPTIMES = ['lt_10s', 'lt_1m', 'lt_10m', 'lt_1h', 'gte_1h'] as const;
export type RunUptime = (typeof RUN_UPTIMES)[number];

export interface PreviousRun {
  prev_exit: RunExit;
  prev_uptime: RunUptime;
}

interface RunFile {
  v: 1;
  started_ms: number;
  last_seen_ms: number;
  ended_ms?: number;
  exit?: Exclude<RunExit, 'unknown'>;
}

const DIRNAME = '.editmamei';
const RUNS_DIRNAME = 'telemetry-runs';
const RECORD_RE = /^(\d{1,10})\.json$/;
/** `<pid>.json.tmp`: a write in flight, owned by that pid. */
const TMP_RE = /^(\d{1,10})\.json\.tmp$/;
/** `<pid>.json.claim-<claimer>`: a record being reported, owned by the claimer. */
const CLAIM_RE = /^\d{1,10}\.json\.claim-(\d{1,10})$/;
/** Records read at boot. A host that left more than this behind loses the rest to the sweep. */
const MAX_RECORDS_READ = 500;
/** A record this old belongs to a process that is gone, even if its pid now names another one. */
const STALE_AFTER_MS = 24 * 60 * 60 * 1000;
/** Heartbeat cadence while running, so an `unknown` exit still has an uptime to report. */
export const HEARTBEAT_MS = 60_000;

export interface RunRecordOptions {
  /** Override the default `~/.editmamei` directory (tests). */
  dir?: string;
  /** Stand in for this process's pid (tests). */
  pid?: number;
  isPidAlive?: (pid: number) => boolean;
  now?: () => number;
}

export function uptimeBucket(ms: number): RunUptime {
  if (ms < 10_000) return 'lt_10s';
  if (ms < 60_000) return 'lt_1m';
  if (ms < 600_000) return 'lt_10m';
  if (ms < 3_600_000) return 'lt_1h';
  return 'gte_1h';
}

function readRecord(path: string): RunFile | null {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    const exit = raw.exit;
    if (
      raw.v !== 1 ||
      !Number.isFinite(raw.started_ms) ||
      !Number.isFinite(raw.last_seen_ms) ||
      (raw.ended_ms !== undefined && !Number.isFinite(raw.ended_ms)) ||
      (exit !== undefined &&
        (exit === 'unknown' || !(RUN_EXITS as readonly unknown[]).includes(exit)))
    ) {
      return null;
    }
    return raw as unknown as RunFile;
  } catch {
    return null;
  }
}

/** One process's run record. Inert until `begin()`. */
export class RunRecord {
  private readonly dir: string;
  private readonly pid: number;
  private readonly isPidAlive: (pid: number) => boolean;
  private readonly now: () => number;
  private state: RunFile | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(opts: RunRecordOptions = {}) {
    this.dir = join(opts.dir ?? join(homedir(), DIRNAME), RUNS_DIRNAME);
    this.pid = opts.pid ?? process.pid;
    this.isPidAlive = opts.isPidAlive ?? defaultIsPidAlive;
    this.now = opts.now ?? Date.now;
  }

  /**
   * Start this run's record and return how the previous finished run ended, or null when there is
   * none to report. Deletes every finished record it reads, so each is reported at most once.
   */
  begin(): PreviousRun | null {
    if (this.state) return null;
    const previous = this.takePrevious();
    const at = this.now();
    this.state = { v: 1, started_ms: at, last_seen_ms: at };
    this.write();
    this.timer = setInterval(() => this.touch(), HEARTBEAT_MS);
    this.timer.unref?.();
    return previous;
  }

  /** Record that this run is still alive. */
  touch(): void {
    if (!this.state || this.state.exit) return;
    this.state.last_seen_ms = this.now();
    this.write();
  }

  /** Record how this run ended. The first call wins; later ones (a signal after a close) are ignored. */
  end(exit: Exclude<RunExit, 'unknown'>): void {
    if (!this.state || this.state.exit) return;
    const at = this.now();
    this.state.exit = exit;
    this.state.ended_ms = at;
    this.state.last_seen_ms = at;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.write();
  }

  /**
   * Delete every run record, for when usage statistics are off. That includes engines still
   * running: the setting is global, so their records are no longer wanted either.
   */
  forget(): void {
    try {
      rmSync(this.dir, { recursive: true, force: true });
    } catch {
      // Left for the next boot to try again.
    }
  }

  private file(pid: number): string {
    return join(this.dir, `${pid}.json`);
  }

  private write(): void {
    if (!this.state) return;
    try {
      mkdirSync(this.dir, { recursive: true });
      const target = this.file(this.pid);
      const tmp = `${target}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.state));
      renameSync(tmp, target);
    } catch {
      // A record that can't be written is a run nobody reports; never an error.
    }
  }

  private takePrevious(): PreviousRun | null {
    let names: string[];
    try {
      names = readdirSync(this.dir);
    } catch {
      return null;
    }
    const now = this.now();
    let latest: { end: number; previous: PreviousRun } | null = null;
    let read = 0;
    for (const name of names) {
      const path = join(this.dir, name);
      // A half-written record, or a record another process claimed and never finished with:
      // leave it while its process lives (it may be mid-write), otherwise sweep it.
      const leftover = TMP_RE.exec(name) ?? CLAIM_RE.exec(name);
      if (leftover) {
        const owner = Number(leftover[1]);
        if (owner === this.pid || !this.isPidAlive(owner)) this.remove(path);
        continue;
      }
      const m = RECORD_RE.exec(name);
      if (!m) continue;
      const pid = Number(m[1]);
      if (read >= MAX_RECORDS_READ) {
        this.remove(path);
        continue;
      }
      read += 1;
      const seen = readRecord(path);
      if (!seen) {
        this.remove(path);
        continue;
      }
      const stale = now - seen.last_seen_ms > STALE_AFTER_MS;
      // A live process other than this one is still running its own run: leave its record.
      if (!seen.exit && !stale && pid !== this.pid && this.isPidAlive(pid)) continue;
      // Claim the record before reporting it. Two engines starting together both see it; the
      // rename succeeds for one of them only, so the run is reported once.
      const claimed = `${path}.claim-${this.pid}`;
      try {
        renameSync(path, claimed);
      } catch {
        continue;
      }
      const rec = readRecord(claimed) ?? seen;
      this.remove(claimed);
      const end = rec.ended_ms ?? rec.last_seen_ms;
      const previous: PreviousRun = {
        prev_exit: rec.exit ?? 'unknown',
        prev_uptime: uptimeBucket(Math.max(0, end - rec.started_ms)),
      };
      if (!latest || end > latest.end) latest = { end, previous };
    }
    return latest?.previous ?? null;
  }

  private remove(path: string): void {
    try {
      rmSync(path, { force: true });
    } catch {
      // Left for the next boot to try again.
    }
  }
}

/**
 * The process's own record, set by the telemetry client when it starts. `noteRunExit` lets the
 * process-level exit paths (signals, an uncaught exception, the client closing the pipe) mark it
 * without holding a reference to the client.
 */
let current: RunRecord | null = null;

export function setCurrentRun(record: RunRecord | null): void {
  current = record;
}

export function noteRunExit(exit: Exclude<RunExit, 'unknown'>): void {
  current?.end(exit);
}
