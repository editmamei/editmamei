import { describe, it, expect, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, appendFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  appendOutboxSync,
  claimOutboxForDrain,
  readOutbox,
  readOutboxWithDiscards,
  rewriteOutbox,
  clearOutbox,
  outboxPath,
  writeSessionStateSync,
  readSessionState,
  clearSessionState,
  sessionStatePath,
  isPidAlive,
  MAX_OUTBOX_EVENTS,
  MAX_OUTBOX_BYTES,
  type PersistedSessionState,
} from '@editmamei/telemetry/outbox.ts';
import type { TelemetryEvent } from '@editmamei/telemetry/events.ts';

const dirs: string[] = [];
function freshDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'editmamei-outbox-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  while (dirs.length) {
    try {
      rmSync(dirs.pop()!, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
  }
});

function usage(tool: string): TelemetryEvent {
  return {
    v: 2,
    type: 'usage',
    install_id: 'a'.repeat(32),
    ts_bucket: '2026-06-16',
    editmamei_version: '0.16.4',
    edition: 'community',
    platform: 'darwin',
    ps_version: '27.7.0',
    tool,
    success: true,
    error_class: null,
    duration_ms: 1,
  };
}

const STATE: PersistedSessionState = {
  install_id: 'a'.repeat(32),
  ts_bucket: '2026-06-16',
  editmamei_version: '0.16.4',
  edition: 'community',
  platform: 'darwin',
  ps_version: '27.7.0',
  tool_call_count: 3,
  distinct_tools: 2,
  any_failures: false,
};

describe('outbox events', () => {
  it('append + read round-trips events', () => {
    const dir = freshDir();
    appendOutboxSync([usage('photoshop_a'), usage('photoshop_b')], { dir });
    appendOutboxSync([usage('photoshop_c')], { dir });
    const got = readOutbox({ dir });
    expect(got.map((e) => (e as { tool: string }).tool)).toEqual([
      'photoshop_a',
      'photoshop_b',
      'photoshop_c',
    ]);
  });

  it('append of an empty array is a no-op (no file created)', () => {
    const dir = freshDir();
    appendOutboxSync([], { dir });
    expect(readOutbox({ dir })).toEqual([]);
  });

  it('read returns [] for a missing outbox', () => {
    expect(readOutbox({ dir: freshDir() })).toEqual([]);
  });

  it('read skips a corrupt line rather than discarding the whole file', () => {
    const dir = freshDir();
    appendOutboxSync([usage('photoshop_a')], { dir });
    appendFileSync(outboxPath({ dir }), 'not json at all\n', 'utf8');
    appendOutboxSync([usage('photoshop_b')], { dir });
    const got = readOutbox({ dir }).map((e) => (e as { tool: string }).tool);
    expect(got).toEqual(['photoshop_a', 'photoshop_b']);
  });

  it('bounds the result to the most recent MAX_OUTBOX_EVENTS', () => {
    const dir = freshDir();
    const many = Array.from({ length: MAX_OUTBOX_EVENTS + 50 }, (_v, i) => usage(`photoshop_${i}`));
    appendOutboxSync(many, { dir });
    const got = readOutbox({ dir });
    expect(got).toHaveLength(MAX_OUTBOX_EVENTS);
    // The OLDEST 50 were dropped — first kept is photoshop_50.
    expect((got[0] as { tool: string }).tool).toBe('photoshop_50');
  });

  it('clear removes the outbox', () => {
    const dir = freshDir();
    appendOutboxSync([usage('photoshop_a')], { dir });
    clearOutbox({ dir });
    expect(readOutbox({ dir })).toEqual([]);
  });
});

describe('session state', () => {
  it('write + read round-trips the session state', () => {
    const dir = freshDir();
    writeSessionStateSync(STATE, { dir });
    expect(readSessionState({ dir })).toEqual(STATE);
  });

  it('overwrites on repeated writes (latest wins)', () => {
    const dir = freshDir();
    writeSessionStateSync(STATE, { dir });
    writeSessionStateSync({ ...STATE, tool_call_count: 9, distinct_tools: 5 }, { dir });
    expect(readSessionState({ dir })?.tool_call_count).toBe(9);
  });

  it('read returns null when absent', () => {
    expect(readSessionState({ dir: freshDir() })).toBeNull();
  });

  it('read returns null on a corrupt / partial file', () => {
    const dir = freshDir();
    writeFileSync(sessionStatePath({ dir }), '{ not valid', 'utf8');
    expect(readSessionState({ dir })).toBeNull();
  });

  it('clear removes the marker', () => {
    const dir = freshDir();
    writeSessionStateSync(STATE, { dir });
    clearSessionState({ dir });
    expect(readSessionState({ dir })).toBeNull();
  });
});

describe('discard accounting', () => {
  it('reports nothing discarded on an ordinary read', () => {
    const dir = freshDir();
    appendOutboxSync([usage('photoshop_a'), usage('photoshop_b')], { dir });
    expect(readOutboxWithDiscards({ dir })).toMatchObject({ discarded: 0 });
  });

  it('reports what the MAX_OUTBOX_EVENTS bound threw away', () => {
    const dir = freshDir();
    const many = Array.from({ length: MAX_OUTBOX_EVENTS + 50 }, (_v, i) => usage(`photoshop_${i}`));
    appendOutboxSync(many, { dir });
    const { events, discarded } = readOutboxWithDiscards({ dir });
    expect(events).toHaveLength(MAX_OUTBOX_EVENTS);
    // The 50 oldest are gone — and, crucially, SAID to be gone. Before this counter the
    // caller cleared the file straight afterwards and the loss left no trace anywhere.
    expect(discarded).toBe(50);
  });

  it('counts a corrupt line as a discard', () => {
    const dir = freshDir();
    appendOutboxSync([usage('photoshop_a')], { dir });
    appendFileSync(outboxPath({ dir }), 'not json at all\n', 'utf8');
    expect(readOutboxWithDiscards({ dir })).toMatchObject({ discarded: 1 });
  });

  it('counts a line that parses to something other than an event as a discard', () => {
    const dir = freshDir();
    appendOutboxSync([usage('photoshop_a')], { dir });
    appendFileSync(outboxPath({ dir }), 'null\n7\n[]\n{}\n', 'utf8');
    const read = readOutboxWithDiscards({ dir });
    expect(read.events).toHaveLength(1);
    expect(read.discarded).toBe(4);
  });

  it('returns 0 from an append that lands cleanly', () => {
    const dir = freshDir();
    expect(appendOutboxSync([usage('photoshop_a')], { dir })).toBe(0);
  });

  it('returns 0 from an append of nothing', () => {
    expect(appendOutboxSync([], { dir: freshDir() })).toBe(0);
  });
});

describe('rewriteOutbox', () => {
  it('replaces the file with exactly the events given', () => {
    const dir = freshDir();
    appendOutboxSync([usage('photoshop_a'), usage('photoshop_b'), usage('photoshop_c')], { dir });
    rewriteOutbox([usage('photoshop_c')], { dir });
    expect(readOutbox({ dir }).map((e) => (e as { tool: string }).tool)).toEqual(['photoshop_c']);
  });

  it('clears the file when given nothing', () => {
    const dir = freshDir();
    appendOutboxSync([usage('photoshop_a')], { dir });
    rewriteOutbox([], { dir });
    expect(readOutbox({ dir })).toEqual([]);
  });
});

describe('byte-cap compaction', () => {
  /** A usage event padded to roughly `bytes` by stretching the tool name. */
  function fatUsage(bytes: number, marker: string): TelemetryEvent {
    const pad = Math.max(1, bytes - JSON.stringify(usage(marker)).length);
    return usage(`${marker}${'a'.repeat(pad)}`);
  }

  it('discards oldest events once the file passes the byte cap', () => {
    const dir = freshDir();
    // Well under MAX_OUTBOX_EVENTS, so the COUNT bound cannot be what trims this — the byte
    // cap has to. Before it was enforced, compaction rewrote the identical file back and
    // discarded nothing, so the file grew without bound while every append paid a full
    // read + rewrite.
    const fat = Math.floor(MAX_OUTBOX_BYTES / 8);
    for (let i = 0; i < 9; i++) {
      appendOutboxSync([fatUsage(fat, `e${i}_`)], { dir });
    }
    const { events, discarded } = readOutboxWithDiscards({ dir });
    expect(events.length).toBeLessThan(9);
    expect(events.length).toBeGreaterThan(0);
    expect(discarded).toBe(0); // the count bound discarded nothing…
    // …the compaction did, and it kept the NEWEST. The final append always survives.
    const tools = events.map((e) => (e as { tool: string }).tool);
    expect(tools[tools.length - 1].startsWith('e8_')).toBe(true);
    expect(tools.some((t) => t.startsWith('e0_'))).toBe(false);
  });

  it('keeps one event even when a single event exceeds the whole target', () => {
    const dir = freshDir();
    // Guards the empty-slice cliff: walking newest-first from `events.length` would break on
    // the first iteration and slice to [], deleting the entire backlog to make room for
    // nothing. One oversized event should cost the older ones, not everything.
    appendOutboxSync([usage('photoshop_small')], { dir });
    appendOutboxSync([fatUsage(MAX_OUTBOX_BYTES * 2, 'huge_')], { dir });
    appendOutboxSync([usage('photoshop_trigger')], { dir });
    expect(readOutbox({ dir }).length).toBeGreaterThan(0);
  });

  it('reports a failed append as a discard', () => {
    // The outbox directory path is occupied by a regular FILE, so ensureDir throws and the
    // append cannot land. privacy.md promises this case is counted in dropped_outbox.
    const parent = freshDir();
    const blocked = join(parent, 'not-a-dir');
    writeFileSync(blocked, 'x', 'utf8');
    expect(appendOutboxSync([usage('photoshop_a'), usage('photoshop_b')], { dir: blocked })).toBe(
      2
    );
  });
});

describe('isPidAlive', () => {
  it('reports this process as running', () => {
    expect(isPidAlive(process.pid)).toBe(true);
  });

  it('reports a process owned by another user (EPERM) as running', () => {
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' });
    });
    try {
      expect(isPidAlive(4242)).toBe(true);
    } finally {
      kill.mockRestore();
    }
  });

  it('reports a pid with no process as gone', () => {
    // Above the default pid ceiling on Linux, macOS and Windows alike.
    expect(isPidAlive(2 ** 30)).toBe(false);
  });
});

describe('drain claims and a sibling append in flight', () => {
  it('re-reads a half-written trailing line at release instead of losing it', () => {
    const dir = freshDir();
    appendOutboxSync([usage('photoshop_a')], { dir });
    const torn = JSON.stringify(usage('photoshop_torn')) + '\n';
    const half = Math.floor(torn.length / 2);
    // A sibling that opened the outbox before the claim has written half its line so far.
    appendFileSync(outboxPath({ dir }), torn.slice(0, half), 'utf8');

    const drain = claimOutboxForDrain({ dir, pid: 41, isPidAlive: () => false });
    expect(drain.events.map((e) => (e as { tool: string }).tool)).toEqual(['photoshop_a']);
    expect(drain.discarded).toBe(0);

    // The sibling's write finishes into the claimed file while the drain is on the network.
    const [claimFile] = readdirSync(dir).filter((n) => n.includes('.draining.'));
    appendFileSync(join(dir, claimFile!), torn.slice(half), 'utf8');

    expect(drain.release([])).toBe(0);
    expect(readOutbox({ dir }).map((e) => (e as { tool: string }).tool)).toEqual([
      'photoshop_torn',
    ]);
  });
});

describe('session-state files are per process', () => {
  it('two pids in one dir keep separate state', () => {
    const dir = freshDir();
    writeSessionStateSync({ ...STATE, tool_call_count: 1 }, { dir, pid: 11 });
    writeSessionStateSync({ ...STATE, tool_call_count: 2 }, { dir, pid: 12 });
    expect(readSessionState({ dir, pid: 11 })?.tool_call_count).toBe(1);
    expect(readSessionState({ dir, pid: 12 })?.tool_call_count).toBe(2);
    clearSessionState({ dir, pid: 11 });
    expect(readSessionState({ dir, pid: 11 })).toBeNull();
    expect(readSessionState({ dir, pid: 12 })?.tool_call_count).toBe(2);
  });
});
