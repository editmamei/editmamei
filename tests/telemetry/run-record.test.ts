import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RunRecord, uptimeBucket } from '@editmamei/telemetry/run-record.ts';

let dir: string;
const runsDir = () => join(dir, 'telemetry-runs');

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'em-runs-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function record(pid: number, now: () => number, alive: (pid: number) => boolean = () => false) {
  return new RunRecord({ dir, pid, now, isPidAlive: alive });
}

describe('uptimeBucket', () => {
  it('buckets by the bounds', () => {
    expect(uptimeBucket(0)).toBe('lt_10s');
    expect(uptimeBucket(9_999)).toBe('lt_10s');
    expect(uptimeBucket(10_000)).toBe('lt_1m');
    expect(uptimeBucket(59_999)).toBe('lt_1m');
    expect(uptimeBucket(60_000)).toBe('lt_10m');
    expect(uptimeBucket(600_000)).toBe('lt_1h');
    expect(uptimeBucket(3_600_000)).toBe('gte_1h');
  });
});

describe('RunRecord', () => {
  it('reports nothing on a first boot', () => {
    expect(record(10, () => 1_000).begin()).toBeNull();
  });

  it('reports a run that ended with how it ended and how long it ran', () => {
    let t = 1_000;
    const first = record(10, () => t);
    first.begin();
    t += 30_000;
    first.end('client_closed');
    t += 5_000;
    expect(record(11, () => t).begin()).toEqual({
      prev_exit: 'client_closed',
      prev_uptime: 'lt_1m',
    });
  });

  it('reports a run that never wrote an end as unknown, up to its last heartbeat', () => {
    let t = 1_000;
    const first = record(10, () => t);
    first.begin();
    t += 120_000;
    first.touch();
    t += 900_000; // killed: no end, no more heartbeats
    expect(record(11, () => t).begin()).toEqual({ prev_exit: 'unknown', prev_uptime: 'lt_10m' });
  });

  it('keeps the first exit noted', () => {
    let t = 1_000;
    const first = record(10, () => t);
    first.begin();
    first.end('client_closed');
    t += 1_000;
    first.end('signal');
    expect(record(11, () => t).begin()?.prev_exit).toBe('client_closed');
  });

  it('reports each run once and leaves a live process alone', () => {
    let t = 1_000;
    const alive = (pid: number) => pid === 20;
    const live = record(20, () => t, alive);
    live.begin();
    const gone = record(21, () => t, alive);
    gone.begin();
    gone.end('crash');
    t += 1_000;
    expect(record(22, () => t, alive).begin()?.prev_exit).toBe('crash');
    // 21 is reported and gone; 20 is still running; 22 is this run.
    expect(readdirSync(runsDir()).sort()).toEqual(['20.json', '22.json']);
    t += 1_000;
    expect(
      record(
        23,
        () => t,
        (pid) => pid === 20 || pid === 22
      ).begin()
    ).toBeNull();
  });

  it('reports the most recent of several finished runs and clears them all', () => {
    let t = 1_000;
    for (const [pid, exit] of [
      [30, 'signal'],
      [31, 'crash'],
    ] as const) {
      const r = record(pid, () => t);
      r.begin();
      t += 2_000;
      r.end(exit);
    }
    expect(record(32, () => t).begin()?.prev_exit).toBe('crash');
    expect(readdirSync(runsDir())).toEqual(['32.json']);
  });

  it('treats a day-old record as gone even if its pid is alive again', () => {
    let t = 1_000;
    record(40, () => t).begin();
    t += 25 * 60 * 60 * 1000;
    expect(
      record(
        41,
        () => t,
        () => true
      ).begin()?.prev_exit
    ).toBe('unknown');
  });

  it('reports a run once when another engine claims it first', () => {
    let t = 1_000;
    const gone = record(70, () => t);
    gone.begin(); // killed: no end, so the next boot asks whether 70 is alive
    t += 5_000;
    const path = join(runsDir(), '70.json');
    // Engine 12 starts at the same moment and claims 70's record between our read and our claim.
    const raced = record(
      11,
      () => t,
      (pid) => {
        if (pid === 70) renameSync(path, `${path}.claim-12`);
        return pid === 12;
      }
    );
    expect(raced.begin()).toBeNull();
    // 12's claim is left for 12 to finish while it lives.
    expect(readdirSync(runsDir()).sort()).toEqual(['11.json', '70.json.claim-12']);
  });

  it('sweeps a dead process leftovers and keeps a live one in flight', () => {
    mkdirSync(runsDir(), { recursive: true });
    for (const name of ['80.json.tmp', '81.json.tmp', '82.json.claim-83', '84.json.claim-85']) {
      writeFileSync(join(runsDir(), name), '{}');
    }
    const alive = (pid: number) => pid === 80 || pid === 83;
    expect(record(90, () => 1_000, alive).begin()).toBeNull();
    expect(readdirSync(runsDir()).sort()).toEqual(['80.json.tmp', '82.json.claim-83', '90.json']);
  });

  it('drops unreadable and foreign files without throwing', () => {
    mkdirSync(runsDir(), { recursive: true });
    writeFileSync(join(runsDir(), '50.json'), '{not json');
    writeFileSync(join(runsDir(), '51.json'), JSON.stringify({ v: 1, started_ms: 'x' }));
    writeFileSync(
      join(runsDir(), '52.json'),
      JSON.stringify({ v: 1, started_ms: 1, last_seen_ms: 2, exit: 'unknown' })
    );
    writeFileSync(join(runsDir(), 'notes.txt'), 'leave me');
    expect(record(53, () => 1_000).begin()).toBeNull();
    expect(readdirSync(runsDir()).sort()).toEqual(['53.json', 'notes.txt']);
  });

  it('does nothing before begin and is idempotent after', () => {
    const r = record(60, () => 1_000);
    r.touch();
    r.end('exit');
    expect(() => readdirSync(runsDir())).toThrow();
    r.begin();
    expect(r.begin()).toBeNull();
  });
});
