import type {
  AfterTimeout,
  PhotoshopConnection,
  PhotoshopInfo,
} from '@editmamei/platform/connection.ts';
import { FULL, FULL_NOTE, nearlyFullNote, reminder } from '@editmamei/platform/restart-notice.ts';

export interface RecordedScript {
  script: string;
  timeout?: number;
}

export interface FakeConnectionOptions {
  info?: PhotoshopInfo | null;
  result?: unknown;
  resultFor?: (script: string) => unknown;
  throwOnExecute?: Error | null;
  /** Seeds isCurrentlyRunning(). Defaults to `info !== null`; flip later with setCurrentlyRunning(). */
  currentlyRunning?: boolean;
  /** How full Photoshop is, from 0 to 1. Change it later with `full`. */
  full?: number;
  /** What waitForEnd() answers. Defaults to `ended`: the fake has nothing to wait for. */
  after?: AfterTimeout;
  /** What ping() answers. Defaults to `info !== null`; false models a detected install that won't answer. */
  pingReaches?: boolean;
}

const DEFAULT_INFO: PhotoshopInfo = {
  version: '2024',
  path: 'C:/Program Files/Adobe/Adobe Photoshop 2024/Photoshop.exe',
  appName: 'Adobe Photoshop 2024',
};

/**
 * Drop-in stand-in for `PhotoshopConnection` used in tests.
 *
 * Records every script handed to `executeScript` so tests can assert
 * what would have been sent to Photoshop, without launching the app.
 *
 * Cast to `PhotoshopConnection` with `as unknown as PhotoshopConnection`
 * when passing into Editmamei factories — structural typing covers the
 * surface that the tools actually use.
 */
export class FakePhotoshopConnection {
  public executions: RecordedScript[] = [];
  public ensureRunningCalls = 0;
  public pingCalls = 0;
  public versionCalls = 0;
  public full: number | undefined;
  public waits: number[] = [];
  private readonly after: AfterTimeout;
  private reminded = 0;
  private completed = 0;

  private info: PhotoshopInfo | null;
  private result: unknown;
  private resultFor?: (script: string) => unknown;
  private throwOnExecute: Error | null;
  private everReachedPhotoshop = false;
  private currentlyRunning: boolean;
  private readonly pingReaches: boolean;
  // The as-constructed value, restored by reset() — currentlyRunning is mutable via
  // setCurrentlyRunning() (unlike info/result/etc., which stay fixed for the fake's
  // lifetime), so reset() needs its OWN initial value to return to, not a hardcoded
  // default that could disagree with what this test explicitly configured.
  private readonly initialCurrentlyRunning: boolean;

  constructor(options: FakeConnectionOptions = {}) {
    this.info = options.info === undefined ? DEFAULT_INFO : options.info;
    this.full = options.full;
    this.after = options.after ?? 'ended';
    this.result = options.result ?? '{ status: "ok" }';
    this.resultFor = options.resultFor;
    this.throwOnExecute = options.throwOnExecute ?? null;
    this.currentlyRunning = options.currentlyRunning ?? this.info !== null;
    this.initialCurrentlyRunning = this.currentlyRunning;
    this.pingReaches = options.pingReaches ?? this.info !== null;
  }

  async ping(): Promise<boolean> {
    this.pingCalls++;
    // Mirrors PhotoshopConnection.ping, which is itself built on executeScript
    // in production — a successful ping is a successful round trip.
    const reached = this.pingReaches;
    if (reached) this.everReachedPhotoshop = true;
    return reached;
  }

  scriptsRun(): number {
    return this.completed;
  }

  async askHowFull(): Promise<number | undefined> {
    return this.full;
  }

  restartNotice(always = false): string | undefined {
    const { full } = this;
    if (full === undefined) return undefined;
    const now = reminder(full);
    const due = now > this.reminded;
    this.reminded = Math.max(now, this.reminded);
    if (now === 0 || !(due || always)) return undefined;
    return full >= FULL ? FULL_NOTE : nearlyFullNote(full);
  }

  /** Mirrors PhotoshopConnection.whySilent: nothing is known of a fake's screen. */
  async whySilent(): Promise<string | undefined> {
    return undefined;
  }

  async getVersion(): Promise<string> {
    this.versionCalls++;
    return this.info?.version ?? 'Unknown';
  }

  async executeScript(script: string, timeout?: number): Promise<unknown> {
    this.executions.push({ script, timeout });
    if (this.throwOnExecute) {
      throw this.throwOnExecute;
    }
    // Mirrors PhotoshopConnection.executeScript (2026-08-11) — only a script that
    // actually completed counts as having reached Photoshop.
    this.everReachedPhotoshop = true;
    this.completed++;
    if (this.resultFor) {
      return this.resultFor(script);
    }
    return this.result;
  }

  getPhotoshopInfo(): PhotoshopInfo | null {
    return this.info;
  }

  /** Mirrors PhotoshopConnection.waitForEnd, and records the limit it was given. */
  async waitForEnd(limitMs: number): Promise<AfterTimeout> {
    this.waits.push(limitMs);
    return this.after;
  }

  /** Mirrors PhotoshopConnection.hasReachedPhotoshop (2026-08-11). */
  hasReachedPhotoshop(): boolean {
    return this.everReachedPhotoshop;
  }

  /** Mirrors PhotoshopConnection.isCurrentlyRunning (2026-08-11). */
  async isCurrentlyRunning(): Promise<boolean> {
    return this.currentlyRunning;
  }

  /** Test helper — flip apparent running state without touching `info`, e.g. to simulate a quit. */
  setCurrentlyRunning(running: boolean): void {
    this.currentlyRunning = running;
  }

  /**
   * Mirrors PhotoshopConnection.ensureDetected (2026-08-01). The real one
   * single-flights detector.detect() and is AWAITED by PhotoshopAPIFactory —
   * that factory call is the first gate every runScript passes, so a double
   * without this method fails every tool test. The fake has nothing to detect:
   * its info is whatever the test injected, so this just resolves it.
   */
  async ensureDetected(): Promise<PhotoshopInfo | null> {
    return this.info;
  }

  async ensurePhotoshopRunning(): Promise<void> {
    this.ensureRunningCalls++;
  }

  /** Test helper — the script of the most recent execution. */
  lastScript(): string {
    if (this.executions.length === 0) {
      throw new Error('FakePhotoshopConnection: no script has been executed yet.');
    }
    return this.executions[this.executions.length - 1].script;
  }

  /** Test helper — every script body the fake has received. */
  allScripts(): string[] {
    return this.executions.map((e) => e.script);
  }

  /** Test helper — the timeout (if any) of the most recent execution. */
  lastTimeout(): number | undefined {
    if (this.executions.length === 0) {
      throw new Error('FakePhotoshopConnection: no script has been executed yet.');
    }
    return this.executions[this.executions.length - 1].timeout;
  }

  reset(): void {
    this.executions = [];
    this.ensureRunningCalls = 0;
    this.pingCalls = 0;
    this.versionCalls = 0;
    this.everReachedPhotoshop = false;
    this.currentlyRunning = this.initialCurrentlyRunning;
  }

  /** Cast helper so tests don't repeat the `as unknown as` dance. */
  asConnection(): PhotoshopConnection {
    return this as unknown as PhotoshopConnection;
  }
}

export function makeConnection(options?: FakeConnectionOptions): FakePhotoshopConnection {
  return new FakePhotoshopConnection(options);
}
