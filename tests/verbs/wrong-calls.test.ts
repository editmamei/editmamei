/**
 * How the engine takes wrong calls: those made from the rules (wrong-calls.ts) and those an AI
 * really makes (seen-calls.ts), in every editor. Set WRONG_CALLS_REPORT to a file to get the
 * counts by verb.
 */
import { writeFileSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { unmet } from '@editmamei/verbs/needs.ts';
import { NEEDS } from '@editmamei/verbs/needs/index.ts';
import { setRawMachine } from '@editmamei/verbs/raw-develop.ts';
import { setPathPlatformForTests } from '@editmamei/utils/local-path.ts';
import { useSessionLogSandbox } from '../fixtures/session-log-sandbox.ts';
import { PROBED, probe, probeCall, runsIn, verbNamed } from './probe.ts';
import { SEEN } from './seen-calls.ts';
import { wrongCalls } from './wrong-calls.ts';

setRawMachine(() => ({
  discover: { platform: 'linux', env: {}, isFile: () => false, readDir: () => [] },
  libraw: undefined,
}));
setPathPlatformForTests('win32');
afterAll(() => {
  setRawMachine(undefined);
  setPathPlatformForTests(undefined);
});
useSessionLogSandbox();

/** What came of the calls of one verb. */
interface Count {
  calls: number;
  refused: number;
  ran: number;
}

describe('calls an AI gets wrong', () => {
  const cases = SEEN.flatMap((c) =>
    PROBED.map((e) => [`${c.verb}: ${c.why}`, e.editor, c, e] as const)
  );

  it.each(cases)('%s, on %s: the call it means is a right one', async (_why, _editor, c, e) => {
    const verb = verbNamed(c.verb);
    if (!('call' in c.means)) return;
    const op = verb.opField ? String(c.means.call[verb.opField]) : 'default';
    if (!runsIn(e, c.verb, op)) return;
    const broken = unmet(NEEDS[c.verb], op, c.means.call, { editor: e.editor });
    // What an editor has no control for, the engine leaves out and says so.
    if (broken.some((u) => u.need.kind === 'lacks')) return;
    expect(broken).toEqual([]);
    const refused = await probeCall(e, verb, c.means.call);
    // The stand-ins hold no layers and find no objects: only the call's own form counts here.
    expect(/^unsupported/.test(refused?.code ?? ''), refused?.message).toBe(false);
  });
});

describe('the count', () => {
  it('by verb, over every editor', async () => {
    const counts = new Map<string, Count>();
    const add = (verb: string, refused: boolean) => {
      const n = counts.get(verb) ?? { calls: 0, refused: 0, ran: 0 };
      n.calls += 1;
      n[refused ? 'refused' : 'ran'] += 1;
      counts.set(verb, n);
    };
    for (const c of wrongCalls()) {
      // One the editors run today is not a failure to count.
      if (c.need.accepted) continue;
      const e = PROBED.find((x) => x.editor === c.editor)!;
      add(c.verb, (await probe(e, verbNamed(c.verb), c.op, c.args)) !== undefined);
    }
    const seen = { calls: 0, refused: 0, ran: 0 };
    const ran = new Set<string>();
    for (const c of SEEN) {
      const refused = await probeCall(PROBED[0]!, verbNamed(c.verb), c.args);
      seen.calls += 1;
      seen[refused ? 'refused' : 'ran'] += 1;
      if (!refused) ran.add(c.why);
    }
    const file = process.env.WRONG_CALLS_REPORT;
    if (file) {
      const rows = [...counts]
        .sort()
        .map(([v, n]) => `| ${v} | ${n.calls} | ${n.refused} | ${n.ran} |`);
      writeFileSync(
        file,
        [
          '| Tool | Wrong calls | Refused | Ran |',
          '|---|---|---|---|',
          ...rows,
          `| seen (Photoshop) | ${seen.calls} | ${seen.refused} | ${seen.ran} |`,
          `ran: ${[...ran].join('; ')}`,
        ].join('\n')
      );
    }
    expect(counts.size).toBeGreaterThan(30);
    expect(SEEN.length).toBeGreaterThanOrEqual(40);
  });
});
