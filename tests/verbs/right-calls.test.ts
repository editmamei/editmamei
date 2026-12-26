/**
 * A right call reaches its editor exactly as it was sent: the engine only changes what is wrong
 * (src/verbs/correct). Every op, in every editor that runs it, over the calls made for it.
 */
import { afterAll, describe, expect, it, vi } from 'vitest';
import { CORE_VERBS } from '@editmamei/verbs/catalog.ts';
import { checkVerbArgs, LAYER_FIELDS, normalizeCall } from '@editmamei/verbs/check-args.ts';
import { unmet } from '@editmamei/verbs/needs.ts';
import { NEEDS } from '@editmamei/verbs/needs/index.ts';
import type { VerbSpec } from '@editmamei/verbs/types.ts';
import { setPathPlatformForTests } from '@editmamei/utils/local-path.ts';
import { useSessionLogSandbox } from '../fixtures/session-log-sandbox.ts';
import { engineCall } from './engine-call.ts';
import { callsOf } from './needs-calls.ts';
import { PROBED, runsIn, type Args } from './probe.ts';

// One test makes every call of a verb, which can take a slow machine longer than the usual limit.
vi.setConfig({ testTimeout: 60_000 });
setPathPlatformForTests('win32');
afterAll(() => setPathPlatformForTests(undefined));
useSessionLogSandbox();

/** The arguments a binding got before the engine corrected anything, or undefined for a refusal. */
function asSent(verb: VerbSpec, op: string, call: Args): Args | undefined {
  try {
    const checked = checkVerbArgs(verb, op, normalizeCall(verb, call));
    const args = verb.prepare ? verb.prepare(op, checked) : checked;
    return Object.fromEntries(Object.entries(args).filter(([k]) => !LAYER_FIELDS.has(k)));
  } catch {
    return undefined;
  }
}

const verbs = CORE_VERBS.filter((v) =>
  PROBED.some((e) => v.ops.some((o) => runsIn(e, v.name, o.name)))
);

describe('a right call', () => {
  it.each(verbs.map((v) => [v.name, v] as const))('%s goes through as sent', async (_n, verb) => {
    let tried = 0;
    const changed: string[] = [];
    for (const e of PROBED) {
      for (const { name: op } of verb.ops) {
        if (!runsIn(e, verb.name, op)) continue;
        for (const { how, args } of callsOf(verb, op)) {
          const editing = verb.editField !== undefined && args[verb.editField] !== undefined;
          const wrong = unmet(NEEDS[verb.name], op, args, { editor: e.editor, editing });
          if (wrong.some((u) => !u.need.accepted)) continue;
          const call = verb.opField ? { [verb.opField]: op, ...args } : args;
          const sent = asSent(verb, op, call);
          if (!sent) continue;
          tried += 1;
          const r = await engineCall(e, verb.name, call, {
            main: () => ({ content: [{ type: 'text', text: 'ok' }], structuredContent: {} }),
          });
          const same =
            !r.refused &&
            r.ran.length === 1 &&
            r.read.length === 0 &&
            r.adjusted.length + r.notDone.length === 0 &&
            JSON.stringify(r.main) === JSON.stringify(sent);
          if (!same) {
            changed.push(
              `${e.editor} ${op} ${how}: ${[...r.adjusted, ...r.notDone, r.text].join('; ')}`
            );
          }
        }
      }
    }
    expect(changed).toEqual([]);
    expect(tried).toBeGreaterThan(0);
  });
});
