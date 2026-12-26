/**
 * How the engine takes wrong calls: those made from the rules (wrong-calls.ts) and those an AI
 * really makes (seen-calls.ts), in every editor. Set WRONG_CALLS_REPORT to a file to get the
 * counts by verb.
 */
import { writeFileSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { opIsGuarded } from '@editmamei/verbs/correct/guard.ts';
import { unmet } from '@editmamei/verbs/needs.ts';
import { NEEDS } from '@editmamei/verbs/needs/index.ts';
import { setRawMachine } from '@editmamei/verbs/raw-develop.ts';
import { setPathPlatformForTests } from '@editmamei/utils/local-path.ts';
import { useSessionLogSandbox } from '../fixtures/session-log-sandbox.ts';
import { engineCall } from './engine-call.ts';
import { PROBED, probe, runsIn, verbNamed, type Args } from './probe.ts';
import { SEEN } from './seen-calls.ts';
import { wrongCalls, type WrongCall } from './wrong-calls.ts';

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

const ran = () => ({ content: [{ type: 'text' as const, text: 'ok' }], structuredContent: {} });
const opOf = (verb: string, call: Args): string => {
  const { opField } = verbNamed(verb);
  return opField ? String(call[opField]) : 'default';
};
const lacksOf = (verb: string, call: Args, editor: string) =>
  unmet(NEEDS[verb], opOf(verb, call), call, { editor }).some((u) => u.need.kind === 'lacks');

describe('calls an AI gets wrong', () => {
  const cases = SEEN.flatMap((c) =>
    PROBED.map((e) => [`${c.verb}: ${c.why}`, e.editor, c, e] as const)
  );

  it.each(cases)('%s, on %s', async (_why, _editor, { verb, args, means }, e) => {
    if ('call' in means) {
      if (!runsIn(e, verb, opOf(verb, means.call)) || lacksOf(verb, means.call, e.editor)) return;
      const r = await engineCall(e, verb, args, { main: ran });
      expect(r.refused, r.text).toBe(false);
      expect(r.main).toMatchObject(means.call);
      expect(Object.keys(r.main!).sort()).toEqual(Object.keys(means.call).sort());
      for (const f of means.notDone ?? []) expect(r.notDone.join()).toContain(f);
      return;
    }
    const r = await engineCall(e, verb, args, { main: ran });
    if ('finds' in means) {
      for (const f of means.finds) expect(r.main?.[f], r.text).toBeDefined();
      expect(r.adjusted.length).toBeGreaterThan(0);
    } else {
      expect(r.refused).toBe(true);
      expect(r.ran).toEqual([]);
      if ('offers' in means) expect(r.suggested).toEqual({ verb, args: means.offers });
    }
  });
});

/** Left to the AI, and why. Their refusals say what to do instead. */
const STILL_ASKED: Record<string, string> = {
  'layer reorder gimp': 'it moves a layer to the top or into a group only',
  'layer_mask create gimp': 'a mask from a path needs path to_selection, which GIMP lacks here',
  'layer_mask set photoshop': 'it turns vector masks on and off, never the pixel mask meant',
  'layer_mask set photocraft': 'it has pixel masks only, never the vector mask meant',
  'export_photo default gimp': 'another size than asked for: resize first, which the refusal says',
  'retouch clone photoshop': 'pixels from another layer than the one named',
  'text set gimp': 'the text’s place, and so the room it has, is not known',
  'text set photocraft': 'the same',
  'layer_style add gimp':
    'another style than asked for; and GIMP does not say which layer is meant',
  'layer_style set gimp': 'the same, or nothing left to set',
  'layer_style list gimp': 'GIMP does not say which layer is meant',
  'canvas_size default photoshop': 'the photo would sit elsewhere on the canvas',
  'convert_mode default gimp': 'nothing left to convert',
};

/** Half of one way to place a gradient and half of another: neither can be made whole. */
const HALVES = /^fill gradient_layer \w+: together end/;

/** A wrong call through the engine: the call with its op, and what became of it. */
async function through(c: WrongCall, main?: typeof ran) {
  const { opField } = verbNamed(c.verb);
  const e = PROBED.find((x) => x.editor === c.editor)!;
  const args = opField ? { [opField]: c.op, ...c.args } : c.args;
  return { args, r: await engineCall(e, c.verb, args, main ? { main } : {}) };
}

describe('wrong calls, by rule', () => {
  const verbs = [...new Set(wrongCalls().map((c) => c.verb))];

  it.each(verbs)('%s: one that runs breaks no rule any more', async (name) => {
    const left = new Set<string>();
    for (const c of wrongCalls()) {
      if (c.verb !== name || c.need.accepted || c.need.fix.do === 'ask') continue;
      // Nothing is left out of a call that deletes or replaces: it is refused as it is.
      if (opIsGuarded(verbNamed(name), c.op)) continue;
      const { args, r } = await through(c, ran);
      if (r.refused || !r.main) continue;
      const op = opOf(name, { ...args, ...r.main });
      const still = unmet(NEEDS[name], op, r.main, { editor: c.editor }).filter(
        (u) => !u.need.accepted && u.need.fix.do !== 'ask'
      );
      const key = `${name} ${op} ${c.editor}`;
      const what = `${key}: ${still.map((u) => `${u.need.kind} ${u.fields.join(', ')}`).join('; ')}`;
      if (still.length && !(key in STILL_ASKED) && !HALVES.test(what)) left.add(what);
    }
    expect([...left]).toEqual([]);
  });

  it('a call offered instead passes the rules, and the editor when it is sent', async () => {
    let offered = 0;
    const bad = new Set<string>();
    for (const c of wrongCalls()) {
      if (c.need.accepted) continue;
      const { args: sent, r } = await through(c);
      if (!r.suggested) continue;
      offered += 1;
      const { verb, args } = r.suggested;
      // Every part of the call that isn't in the one offered is named in the answer.
      for (const k of Object.keys(sent)) {
        if (!(k in args) && !r.text.includes(k)) bad.add(`${verb} ${JSON.stringify(sent)}: ${k}`);
      }
      const op = opOf(verb, args);
      const open = unmet(NEEDS[verb], op, args, { editor: c.editor }).filter(
        (u) => !u.need.accepted && u.need.fix.do !== 'step'
      );
      if (open.length)
        bad.add(`${c.editor} ${verb} ${JSON.stringify(args)}: ${open[0]!.need.kind}`);
      const e = PROBED.find((x) => x.editor === c.editor)!;
      expect(JSON.stringify(args)).not.toMatch(/⟦|undefined/);
      const again = await probe(e, verbNamed(verb), opOf(verb, args), args);
      // The stand-ins hold other layers and folders than the examples name, and no raw developer.
      if (again?.code === 'unsupported_field' && verb !== 'develop') {
        bad.add(`${c.editor} ${verb} ${JSON.stringify(args)}: ${again.message}`);
      }
    }
    expect(offered).toBeGreaterThan(250);
    expect([...bad]).toEqual([]);
  });
});

describe('the count', () => {
  it('by verb, over every editor', async () => {
    const counts = new Map<string, number[]>();
    for (const c of wrongCalls()) {
      // One the editors run today is not a failure to count.
      if (c.need.accepted) continue;
      const { r } = await through(c);
      const n = counts.get(c.verb) ?? [0, 0, 0];
      n[r.refused ? (r.suggested ? 1 : 2) : 0]! += 1;
      counts.set(c.verb, n);
    }
    const file = process.env.WRONG_CALLS_REPORT;
    if (file) {
      const row = (v: string, n: number[]) =>
        `| ${v} | ${n.reduce((a, b) => a + b, 0)} | ${n.join(' | ')} |`;
      const all = [...counts.values()].reduce((a, n) => a.map((x, i) => x + n[i]!), [0, 0, 0]);
      writeFileSync(
        file,
        [
          '| Tool | Wrong calls | Put right | Answered with a call to send | Refused |',
          '|---|---|---|---|---|',
          ...[...counts].sort().map(([v, n]) => row(v, n)),
          row('all', all),
        ].join('\n')
      );
    }
    expect(counts.size).toBeGreaterThan(30);
    expect(SEEN.length).toBeGreaterThanOrEqual(40);
  });
});
