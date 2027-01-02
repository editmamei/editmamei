import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, vi } from 'vitest';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/client/validators/ajv';
import { createSequenceTools, HISTORY_UNSAFE_TOOLS } from '@editmamei/tools/sequence-tools.ts';
import { tierOf, TOOL_TIERS } from '@editmamei/core/tool-tiers.ts';
import { groupOf } from '@editmamei/core/tool-groups.ts';
import {
  getToolTimeoutMs,
  DEFAULT_SCRIPT_TIMEOUT_MS,
  SEQUENCE_OVERALL_TIMEOUT_MS,
} from '@editmamei/utils/operation-timeouts.ts';
import { currentToolBudget } from '@editmamei/utils/tool-budget-context.ts';
import { runScript } from '@editmamei/utils/run-script.ts';
import { classifyError } from '@editmamei/utils/session-log.ts';
import { makeConnection } from '../fixtures/fake-connection.ts';
import { assertToolShape, callTool, textOf } from '../fixtures/tool-helpers.ts';
import {
  ToolRegistry,
  type ToolDefinition,
  type ToolResult,
} from '@editmamei/core/tool-registry.ts';

// ps_sequence never talks to Photoshop itself — every step is dispatched
// through an injected invokeTool and validated through an injected hasTool,
// exactly the seams the real CE module wires to host.invokeTool / host.hasTool
// (src/modules/ce/index.ts). Most tests drive those seams directly. The budget
// tests instead go through a real ToolRegistry — and one through a fake
// connection — because the nested dispatch is the thing under test there.

type FakeInvoke = (name: string, args: Record<string, unknown>) => Promise<ToolResult>;
type HasTool = (name: string) => boolean;

/** Accepts any tool name — the injected registry-lookup stand-in for tests that don't care about it. */
const allow: HasTool = () => true;

/** Minimal registrable tool, for the tests that need a real ToolRegistry dispatch. */
function fakeTool(name: string, handler: ToolDefinition['handler']): ToolDefinition {
  return {
    tool: { name, description: `${name} description`, inputSchema: { type: 'object' } },
    handler,
  };
}

const ok = (text = 'ok'): ToolResult => ({ content: [{ type: 'text' as const, text }] });
const fail = (text = 'boom'): ToolResult => ({
  content: [{ type: 'text' as const, text }],
  isError: true,
});

/** A ps_inspect(what='history') result shaped the way performRollback reads it. */
function historyResult(
  index: number,
  opts: {
    stateName?: string;
    total?: number;
    documentName?: string | null;
    stateId?: number;
  } = {}
): ToolResult {
  const { stateName = `state-${index}`, total = index + 1, documentName = 'doc.psd' } = opts;
  return {
    content: [{ type: 'text' as const, text: 'history' }],
    structuredContent: {
      currentIndex: index,
      currentState: stateName,
      totalStates: total,
      ...(opts.stateId !== undefined ? { currentStateId: opts.stateId } : {}),
      context:
        documentName === null
          ? { hasDocument: false }
          : { hasDocument: true, document: { name: documentName } },
    },
  };
}

describe('createSequenceTools', () => {
  it('returns one well-formed tool', () => {
    const tools = createSequenceTools(async () => ok(), allow);
    assertToolShape(tools);
    expect(tools.map((t) => t.tool.name)).toEqual(['ps_sequence']);
  });

  it('is registered at community tier and appears in the automation group', () => {
    expect(tierOf('ps_sequence')).toBe('community');
    expect(groupOf('ps_sequence')).toBe('automation');
  });

  it('carries no dispatch deadline of its own', () => {
    // The tool runs no script itself; it dispatches other tools that are each
    // already bounded. A finite budget here would be inherited by every one of
    // them through budgetContextFor's min(own, outer.remaining) and become
    // their real ceiling.
    expect(getToolTimeoutMs('ps_sequence')).toBe(Number.POSITIVE_INFINITY);
    // Every other community tool stays finite — this is a deliberate exception,
    // not a licence for the table to hold sentinels generally.
    expect(getToolTimeoutMs('ps_create_layer')).toBeLessThanOrEqual(DEFAULT_SCRIPT_TIMEOUT_MS);
    expect(Number.isFinite(getToolTimeoutMs('ps_create_layer'))).toBe(true);
  });

  it('hands a step a real, finite script timeout — no sentinel reaches the runner', async () => {
    // The assertion the whole design rests on. Every other budget test reads
    // `deadline - Date.now()`, which is a proxy; only this one follows a value
    // all the way to what a platform runner is actually given. If the sentinel
    // ever survived getToolTimeoutMs's scaling — Infinity * 0 is NaN, and NaN
    // compares false against every bound in run-script — it would arrive here
    // as a script timeout and fail every step instantly.
    const conn = makeConnection();
    const registry = new ToolRegistry();
    // ps_read_scene deliberately: its budget differs from
    // DEFAULT_SCRIPT_TIMEOUT_MS, so the bounds below can tell the step's own
    // budget apart from a fallback to the shared default — a tool whose budget
    // happens to equal the default could not. It is also absent from
    // HISTORY_UNSAFE_TOOLS, so extending this test to on_error='rollback'
    // later fails on a budget assertion rather than at validation.
    registry.register(
      'ps_read_scene',
      fakeTool('ps_read_scene', async () => {
        await runScript(conn.asConnection(), 'inner script');
        return ok();
      })
    );

    const invoke: FakeInvoke = (name, args) => registry.execute(name, args) as Promise<ToolResult>;
    const [seq] = createSequenceTools(invoke, allow);
    registry.register('ps_sequence', seq);

    await registry.execute('ps_sequence', {
      steps: [{ tool: 'ps_read_scene', args: {} }],
    });

    // One execution, and the bounds below show it carried the STEP's budget.
    // This length check cannot fail today — ps_sequence holds no connection, so
    // it cannot add one — but it would catch a future regression that gave it
    // one. The invariant itself is pinned by the source scan below, not here.
    expect(conn.executions).toHaveLength(1);
    const timeout = conn.executions[0].timeout;
    expect(Number.isFinite(timeout), `runner got a non-finite timeout: ${timeout}`).toBe(true);
    const own = getToolTimeoutMs('ps_read_scene');
    expect(own).not.toBe(DEFAULT_SCRIPT_TIMEOUT_MS);
    const TOLERANCE_MS = 500;
    expect(timeout).toBeGreaterThan(own - TOLERANCE_MS);
    expect(timeout).toBeLessThanOrEqual(own);
  });

  it('runs no script of its own — the invariant the unbounded budget depends on', () => {
    // An unbounded budget is only safe while ps_sequence dispatches other tools
    // and executes nothing itself. If it ever ran its own script without an
    // explicit timeoutMs, the sentinel would reach a platform runner, where
    // setTimeout coerces it and the script is killed almost immediately.
    //
    // Scanned from source rather than exercised: the handler holds no
    // connection today, so a behavioural check could never fail — it would pass
    // by construction and guard nothing. What can regress is someone giving it
    // one, and that shows up here.
    const src = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        '..',
        '..',
        'src',
        'tools',
        'sequence-tools.ts'
      ),
      'utf8'
    );
    // Anti-vacuity: a mis-resolved path would read something else (or nothing)
    // and the scan below would pass while guarding nothing.
    expect(src, 'did not read sequence-tools.ts').toContain('createSequenceTools');
    expect(
      /\brunScript\s*\(|\bexecuteScript\s*\(|PhotoshopAPIFactory|PhotoshopConnection/.test(src),
      'sequence-tools.ts now runs a script directly — pass that call an explicit timeoutMs, ' +
        'because ps_sequence has no dispatch deadline to inherit one from'
    ).toBe(false);
  });

  it('gives every nested step its own full budget, however long the sequence has run', async () => {
    // min(own, Infinity) === own, so a step dispatched last sees exactly what
    // it would see standing alone. Driven through a real ToolRegistry so a
    // genuine nested budgetContextFor exists.
    const registry = new ToolRegistry();
    const seen = new Map<string, number>();

    for (const name of ['ps_inspect', 'ps_undo', 'ps_read_scene']) {
      registry.register(
        name,
        fakeTool(name, async () => {
          const b = currentToolBudget();
          seen.set(name, b ? b.deadline - Date.now() : Number.NaN);
          return name === 'ps_inspect' ? historyResult(5, { stateName: 'S5' }) : ok();
        })
      );
    }

    const invoke: FakeInvoke = (name, args) => registry.execute(name, args) as Promise<ToolResult>;
    const [seq] = createSequenceTools(invoke, allow);
    registry.register('ps_sequence', seq);

    // The clock has to actually MOVE for this to discriminate: a sequence that
    // finishes instantly is under every finite budget too. Step one jumps it
    // 200s, so a finite deadline would have only ~160s left when step two is
    // dispatched and would clamp ps_read_scene's 164s below its own budget.
    vi.useFakeTimers();
    try {
      const start = Date.now();
      registry.register(
        'ps_create_layer',
        fakeTool('ps_create_layer', async () => {
          const b = currentToolBudget();
          seen.set('ps_create_layer', b ? b.deadline - Date.now() : Number.NaN);
          vi.setSystemTime(start + 200_000);
          return ok();
        })
      );

      await registry.execute('ps_sequence', {
        on_error: 'rollback',
        steps: [
          { tool: 'ps_create_layer', args: { name: 'a' } },
          { tool: 'ps_read_scene', args: {} },
        ],
      });

      // Each step's remaining time is its OWN budget, not a slice of a shared
      // one — including the step dispatched 200s in.
      const TOLERANCE_MS = 500;
      for (const tool of ['ps_create_layer', 'ps_read_scene']) {
        const remaining = seen.get(tool)!;
        const own = getToolTimeoutMs(tool);
        expect(remaining, `${tool} should see its own budget`).toBeGreaterThan(own - TOLERANCE_MS);
        expect(remaining).toBeLessThanOrEqual(own);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves rollback a full budget even after the sequence has run its cap', async () => {
    // A finite deadline here would be spent by the time the cap fires, since
    // the cap is only checked between steps — performRollback's own probes
    // would then find nothing left and report undo_failed. With no deadline to
    // inherit there is nothing to run out of.
    const registry = new ToolRegistry();
    let inspectRemaining = 0;

    registry.register(
      'ps_inspect',
      fakeTool('ps_inspect', async () => {
        const b = currentToolBudget();
        inspectRemaining = b ? b.deadline - Date.now() : Number.NaN;
        return historyResult(5, { stateName: 'S5' });
      })
    );
    registry.register(
      'ps_undo',
      fakeTool('ps_undo', async () => ok())
    );

    const invoke: FakeInvoke = (name, args) => registry.execute(name, args) as Promise<ToolResult>;
    // `now` must resolve Date.now at CALL time: the default binds the function
    // reference when the factory runs, which here is before the timers are
    // faked, so the cap would read a clock the test never moves.
    const [seq] = createSequenceTools(invoke, allow, { now: () => Date.now() });
    registry.register('ps_sequence', seq);

    vi.useFakeTimers();
    let result: ToolResult & { structuredContent?: Record<string, unknown> };
    try {
      const start = Date.now();
      // Step one burns the whole allowance, exactly as a real slow step does,
      // so the cap fires on the next iteration with the deadline genuinely
      // aged. Advancing the clock BEFORE dispatch would not work: the deadline
      // is computed at dispatch, so it would simply start late and the test
      // could not tell a finite budget from an absent one.
      registry.register(
        'ps_create_layer',
        fakeTool('ps_create_layer', async () => {
          vi.setSystemTime(start + SEQUENCE_OVERALL_TIMEOUT_MS + 1_000);
          return ok();
        })
      );
      result = (await registry.execute('ps_sequence', {
        on_error: 'rollback',
        steps: [
          { tool: 'ps_create_layer', args: { name: 'a' } },
          { tool: 'ps_create_layer', args: { name: 'b' } },
        ],
      })) as ToolResult & { structuredContent?: Record<string, unknown> };
    } finally {
      vi.useRealTimers();
    }

    expect(result.structuredContent?.cap_exceeded).toBe(true);
    expect(result.structuredContent?.ran_steps).toBe(1);
    expect(result.structuredContent?.rolled_back).toBe(true);
    // Rollback's probe got ps_inspect's whole budget, not a remainder. Under a
    // finite sequence deadline this is what came back <= 0, producing
    // undo_failed on every cap-path rollback.
    expect(inspectRemaining).toBeGreaterThan(getToolTimeoutMs('ps_inspect') - 500);
  });

  it('stays unbounded at every EDITMAMEI_SCRIPT_TIMEOUT_MS scale', async () => {
    // The scale is resolved once at module load, so each value needs a fresh
    // module. Scaling multiplies the table entry, and a non-finite one is
    // returned unscaled, so no clamp or underflow regime applies to it.
    // '1e-320' is the load-bearing one: it passes resolveScriptTimeoutScale's
    // positive-and-finite check but underflows the scale to exactly 0, and
    // Infinity * 0 is NaN. Without the non-finite early return in
    // getToolTimeoutMs this iteration fails; the larger values cannot catch it,
    // because Infinity survives any non-zero scale unchanged.
    for (const env of ['1e-320', '400', '5000', '30000', '300000']) {
      vi.resetModules();
      vi.stubEnv('EDITMAMEI_SCRIPT_TIMEOUT_MS', env);
      try {
        const mod = await import('@editmamei/utils/operation-timeouts.ts');
        // The sweep's teeth rest on one entry resolving to a scale of exactly
        // 0, where Infinity * scale is NaN. Read that off the module rather
        // than recomputing it here: a clamp added to resolveScriptTimeoutScale
        // would otherwise leave this loop passing while covering nothing.
        if (env === '1e-320') {
          expect(mod.SCRIPT_TIMEOUT_SCALE, 'this entry must underflow the scale to 0').toBe(0);
        }
        expect(mod.getToolTimeoutMs('ps_sequence'), `EDITMAMEI_SCRIPT_TIMEOUT_MS=${env}`).toBe(
          Number.POSITIVE_INFINITY
        );
        // And a scaled ordinary tool stays finite, so the sentinel isn't
        // leaking into the rest of the table through the scale arithmetic.
        expect(Number.isFinite(mod.getToolTimeoutMs('ps_create_layer'))).toBe(true);
      } finally {
        vi.unstubAllEnvs();
        vi.resetModules();
      }
    }
  });

  it('every HISTORY_UNSAFE_TOOLS entry names a real, currently classified tool', () => {
    // A rename in tool-tiers.ts that isn't mirrored here would otherwise
    // silently drop a guard entry with no test ever noticing.
    for (const name of HISTORY_UNSAFE_TOOLS) {
      expect(Object.keys(TOOL_TIERS), `${name} is not in TOOL_TIERS`).toContain(name);
    }
  });

  it('no HISTORY_UNSAFE_TOOLS entry is Pro-tier', () => {
    // A pro-tier name here would compile into CE dist as a string literal —
    // in the description, the validation error, and the Set itself — and
    // trip the leak guard (tests/integration/build-output.test.ts), since
    // this file ships in every edition (dev-tier gating happens at
    // registration, not at compile time). Community-only is the ceiling this
    // list can safely name; anything else is caught after the fact by
    // performRollback's document_changed/history_evicted checks instead.
    for (const name of HISTORY_UNSAFE_TOOLS) {
      expect(TOOL_TIERS[name], `${name} must not be pro-tier`).not.toBe('pro');
    }
  });

  // ---------- ordering ----------

  it('runs steps in order, each receiving exactly its own args', async () => {
    const invoked: Array<{ name: string; args: unknown }> = [];
    const invokeTool: FakeInvoke = async (name, args) => {
      invoked.push({ name, args });
      return ok();
    };
    const tools = createSequenceTools(invokeTool, allow);
    await callTool(tools, 'ps_sequence', {
      steps: [
        { tool: 'tool_a', args: {} },
        { tool: 'tool_b', args: { steps: 2 } },
        { tool: 'tool_c', args: { steps: 3 } },
      ],
    });
    expect(invoked).toEqual([
      { name: 'tool_a', args: {} },
      { name: 'tool_b', args: { steps: 2 } },
      { name: 'tool_c', args: { steps: 3 } },
    ]);
  });

  // ---------- validation, before any step runs ----------

  it('validation refuses a tool the injected registry lookup rejects, and runs nothing', async () => {
    const invoked: string[] = [];
    const invokeTool: FakeInvoke = async (name) => {
      invoked.push(name);
      return ok();
    };
    const hasTool: HasTool = (name) => name !== 'tool_not_registered';
    const tools = createSequenceTools(invokeTool, hasTool);
    const res = await callTool(tools, 'ps_sequence', {
      steps: [{ tool: 'tool_not_registered', args: {} }],
    });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/not a tool registered right now/);
    expect(invoked).toEqual([]);
  });

  it('validation refuses ps_sequence nesting itself even when the lookup would allow it', async () => {
    const invoked: string[] = [];
    const invokeTool: FakeInvoke = async (name) => {
      invoked.push(name);
      return ok();
    };
    const tools = createSequenceTools(invokeTool, allow);
    const res = await callTool(tools, 'ps_sequence', {
      steps: [{ tool: 'ps_sequence', args: { steps: [{ tool: 'tool_a', args: {} }] } }],
    });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/cannot nest ps_sequence/);
    expect(invoked).toEqual([]);
  });

  it('validation refuses a tool that asks for approval, before any step runs', async () => {
    const invoked: string[] = [];
    const invokeTool: FakeInvoke = async (name) => {
      invoked.push(name);
      return ok();
    };
    const tools = createSequenceTools(invokeTool, allow);
    const res = await callTool(tools, 'ps_sequence', {
      steps: [
        { tool: 'tool_a', args: {} },
        { tool: 'ps_relight', args: { lights: [{}] } },
      ],
    });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/"ps_relight" asks the person to approve/);
    expect(invoked).toEqual([]);
  });

  it('validation refuses an out-of-range step count and runs nothing', async () => {
    const invoked: string[] = [];
    const invokeTool: FakeInvoke = async (name) => {
      invoked.push(name);
      return ok();
    };
    const tools = createSequenceTools(invokeTool, allow);
    const tooMany = Array.from({ length: 26 }, () => ({ tool: 'tool_a', args: {} }));
    const res = await callTool(tools, 'ps_sequence', { steps: tooMany });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/must contain 1 to 25 items/);
    expect(invoked).toEqual([]);
  });

  // Each refusal made before any step runs has a class of its own, so telemetry can say
  // which mistake a caller keeps making instead of filing them all as schema_validation.
  const REFUSALS: Array<[string, Record<string, unknown>, string]> = [
    [
      'too many steps',
      { steps: Array.from({ length: 26 }, () => ({ tool: 'tool_a', args: {} })) },
      'sequence_step_count',
    ],
    ['no steps', { steps: [] }, 'sequence_step_count'],
    [
      'an unregistered tool',
      { steps: [{ tool: 'tool_not_registered', args: {} }] },
      'sequence_unknown_tool',
    ],
    [
      'an unsafe tool under rollback',
      { steps: [{ tool: 'ps_export', args: {} }], on_error: 'rollback' },
      'sequence_rollback_unsafe',
    ],
    ['nesting', { steps: [{ tool: 'ps_sequence', args: {} }] }, 'sequence_step_not_allowed'],
    [
      'an approval tool',
      { steps: [{ tool: 'ps_relight', args: {} }] },
      'sequence_step_not_allowed',
    ],
    ['steps sent as text', { steps: '[{"tool":"tool_a"}]' }, 'sequence_bad_shape'],
    ['a step that is not an object', { steps: ['tool_a'] }, 'sequence_bad_shape'],
    ['a step with no tool', { steps: [{ args: {} }] }, 'sequence_bad_shape'],
    [
      'args that are not an object',
      { steps: [{ tool: 'tool_a', args: [] }] },
      'sequence_bad_shape',
    ],
    [
      'an unknown on_error',
      { steps: [{ tool: 'tool_a' }], on_error: 'retry' },
      'sequence_bad_shape',
    ],
  ];

  it.each(REFUSALS)('refusing %s classifies as its own class', async (_what, args, errorClass) => {
    const invoked: string[] = [];
    const hasTool: HasTool = (name) => name !== 'tool_not_registered';
    const tools = createSequenceTools(async (name) => {
      invoked.push(name);
      return ok();
    }, hasTool);
    const res = await callTool(tools, 'ps_sequence', args);
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/^Error validating sequence: /);
    expect(classifyError(textOf(res))).toBe(errorClass);
    expect(invoked).toEqual([]);
  });

  it('a tool name chosen by the caller cannot pull a refusal into another class', async () => {
    const tools = createSequenceTools(
      async () => ok(),
      () => false
    );
    for (const name of [
      'layer not found',
      'Validation',
      'timeout',
      'file_not_found',
      '" is a group, not an art layer',
    ]) {
      const res = await callTool(tools, 'ps_sequence', { steps: [{ tool: name, args: {} }] });
      expect(classifyError(textOf(res))).toBe('sequence_unknown_tool');
    }
  });

  it('rejects an invalid on_error value', async () => {
    const tools = createSequenceTools(async () => ok(), allow);
    const res = await callTool(tools, 'ps_sequence', {
      steps: [{ tool: 'tool_a', args: {} }],
      on_error: 'retry',
    });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/on_error/);
  });

  it('rejects an invalid return value', async () => {
    const tools = createSequenceTools(async () => ok(), allow);
    const res = await callTool(tools, 'ps_sequence', {
      steps: [{ tool: 'tool_a', args: {} }],
      return: 'verbose',
    });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/return/);
  });

  it('defaults on_error to "stop" and return to "summary" when omitted', async () => {
    const tools = createSequenceTools(async () => ok(), allow);
    const res = await callTool(tools, 'ps_sequence', { steps: [{ tool: 'tool_a', args: {} }] });
    const sc = res.structuredContent as { on_error: string; return: string };
    expect(sc.on_error).toBe('stop');
    expect(sc.return).toBe('summary');
  });

  // ---------- on_error policies ----------

  it('on_error=stop halts at the first failing step', async () => {
    const invoked: string[] = [];
    const invokeTool: FakeInvoke = async (name) => {
      invoked.push(name);
      return name === 'tool_fail' ? fail() : ok();
    };
    const tools = createSequenceTools(invokeTool, allow);
    const res = await callTool(tools, 'ps_sequence', {
      steps: [
        { tool: 'tool_a', args: {} },
        { tool: 'tool_fail', args: {} },
        { tool: 'tool_c', args: {} },
      ],
      on_error: 'stop',
    });
    expect(invoked).toEqual(['tool_a', 'tool_fail']);
    expect(res.isError).toBe(true);
    const sc = res.structuredContent as { failed_step: unknown; ran_steps: number };
    expect(sc.failed_step).toEqual({ index: 1, tool: 'tool_fail' });
    expect(sc.ran_steps).toBe(2);
  });

  it('a thrown (rejected) invokeTool call reaches the synthetic error path and stops (on_error=stop)', async () => {
    const invoked: string[] = [];
    const invokeTool: FakeInvoke = async (name) => {
      invoked.push(name);
      if (name === 'tool_throws') throw new Error('kernel depth exceeded');
      return ok();
    };
    const tools = createSequenceTools(invokeTool, allow);
    const res = await callTool(tools, 'ps_sequence', {
      steps: [
        { tool: 'tool_a', args: {} },
        { tool: 'tool_throws', args: {} },
        { tool: 'tool_c', args: {} },
      ],
      on_error: 'stop',
    });
    expect(invoked).toEqual(['tool_a', 'tool_throws']);
    expect(res.isError).toBe(true);
    const sc = res.structuredContent as {
      failed_step: unknown;
      steps: Array<{ ok: boolean; text: string }>;
    };
    expect(sc.failed_step).toEqual({ index: 1, tool: 'tool_throws' });
    expect(sc.steps[1].ok).toBe(false);
    expect(sc.steps[1].text).toMatch(/kernel depth exceeded/);
    expect(textOf(res)).toBe(
      'Sequence stopped at step 2 (tool_throws) after a failure; 2/3 step(s) ran.\nStep 2 error: kernel depth exceeded'
    );
  });

  it('on_error=continue records the failure and runs every remaining step', async () => {
    const invoked: string[] = [];
    const invokeTool: FakeInvoke = async (name) => {
      invoked.push(name);
      return name === 'tool_fail' ? fail() : ok();
    };
    const tools = createSequenceTools(invokeTool, allow);
    const res = await callTool(tools, 'ps_sequence', {
      steps: [
        { tool: 'tool_a', args: {} },
        { tool: 'tool_fail', args: {} },
        { tool: 'tool_c', args: {} },
      ],
      on_error: 'continue',
    });
    expect(invoked).toEqual(['tool_a', 'tool_fail', 'tool_c']);
    expect(res.isError).toBeFalsy();
    const sc = res.structuredContent as { failed_step: unknown; ran_steps: number };
    expect(sc.failed_step).toEqual({ index: 1, tool: 'tool_fail' });
    expect(sc.ran_steps).toBe(3);
  });

  it('on_error=continue reports the FIRST failure when several steps fail', async () => {
    const invokeTool: FakeInvoke = async (name) => (name === 'tool_ok' ? ok() : fail());
    const tools = createSequenceTools(invokeTool, allow);
    const res = await callTool(tools, 'ps_sequence', {
      steps: [
        { tool: 'tool_fail_1', args: {} }, // fails first
        { tool: 'tool_ok', args: {} },
        { tool: 'tool_fail_2', args: {} }, // fails too, but should not overwrite failed_step
      ],
      on_error: 'continue',
    });
    const sc = res.structuredContent as {
      failed_step: unknown;
      steps: Array<{ index: number; ok: boolean }>;
    };
    expect(sc.failed_step).toEqual({ index: 0, tool: 'tool_fail_1' });
    expect(sc.steps.map((s) => s.ok)).toEqual([false, true, false]);
  });

  // ---------- the failing step's error, in the sequence's own message ----------

  // The message is the first thing a caller reads, and it is the text an error
  // class is read from. So it ends with the step's own error, word for word, and
  // must classify exactly as that error does standing alone.
  const STEP_ERRORS: Array<[string, string]> = [
    ['Error selecting layer: Layer not found: "Sky"', 'layer_not_found'],
    [
      'Error applying filter: General Photoshop error occurred. This functionality may not be available in this version of Photoshop.\n- The command "Gaussian Blur" is not currently available.',
      'ps_command_unavailable',
    ],
    [
      "Error applying filter: Tool 'ps_filter' exceeded its 120000ms budget: Script execution timeout",
      'timeout',
    ],
    ['Error filling layer: No active document', 'no_document'],
    ['Error running script: JSON is undefined', 'extendscript_reference_error'],
    ['Error deselecting: ', 'ps_empty_error'],
    ['Error merging layers: Merge failed: unexpected state', 'ps_op_failed'],
    // A step's own bad arguments keep the step's class, not a sequence-refusal one.
    ['Error validating arguments: Missing required argument: name', 'schema_validation'],
    ['boom', 'other'],
  ];

  it.each(STEP_ERRORS)(
    'on_error=stop ends its message with the step error %j, and classifies as %s',
    async (stepError, errorClass) => {
      expect(classifyError(stepError), 'the fixture itself').toBe(errorClass);
      const invokeTool: FakeInvoke = async (name) =>
        name === 'tool_fail' ? fail(stepError) : ok();
      const tools = createSequenceTools(invokeTool, allow);
      const res = await callTool(tools, 'ps_sequence', {
        steps: [
          { tool: 'tool_a', args: {} },
          { tool: 'tool_fail', args: {} },
        ],
      });
      expect(textOf(res)).toBe(
        `Sequence stopped at step 2 (tool_fail) after a failure; 2/2 step(s) ran.\nStep 2 error: ${stepError}`
      );
      expect(classifyError(textOf(res))).toBe(errorClass);
      expect((res.structuredContent as { message: string }).message).toBe(textOf(res));
    }
  );

  it.each(STEP_ERRORS)(
    'on_error=rollback keeps the step error %j last, after the rollback outcome (%s)',
    async (stepError, errorClass) => {
      let historyReads = 0;
      const invokeTool: FakeInvoke = async (name) => {
        if (name === 'ps_inspect') {
          historyReads++;
          if (historyReads === 2) return historyResult(6, { stateName: 'S6', total: 11 });
          return historyResult(5, { stateName: 'S5', total: 10 });
        }
        if (name === 'ps_undo') return ok('Undo successful');
        return name === 'tool_fail' ? fail(stepError) : ok();
      };
      const tools = createSequenceTools(invokeTool, allow);
      const res = await callTool(tools, 'ps_sequence', {
        steps: [
          { tool: 'tool_a', args: {} },
          { tool: 'tool_fail', args: {} },
        ],
        on_error: 'rollback',
      });
      expect(textOf(res)).toBe(
        `Sequence stopped at step 2 (tool_fail) after a failure; document verified restored to its state before step 1 ("S5", 1 step undone).\nStep 2 error: ${stepError}`
      );
      expect(classifyError(textOf(res))).toBe(errorClass);
    }
  );

  it('a rollback that did not complete still ends the message with the step error', async () => {
    let historyReads = 0;
    const invokeTool: FakeInvoke = async (name) => {
      if (name === 'ps_inspect') {
        historyReads++;
        if (historyReads === 1) return historyResult(5, { stateName: 'S5', total: 10 });
        return historyResult(4, { stateName: 'S4', total: 10 }); // the cursor went backward
      }
      return name === 'tool_fail' ? fail('Error selecting layer: Layer not found: "Sky"') : ok();
    };
    const tools = createSequenceTools(invokeTool, allow);
    const res = await callTool(tools, 'ps_sequence', {
      steps: [{ tool: 'tool_fail', args: {} }],
      on_error: 'rollback',
    });
    expect((res.structuredContent as { rollback_reason: string }).rollback_reason).toBe(
      'cursor_moved_backward'
    );
    expect(textOf(res)).toMatch(
      /^Sequence stopped at step 1 \(tool_fail\) after a failure; rollback did not complete: /
    );
    expect(textOf(res)).toMatch(/\.\nStep 1 error: Error selecting layer: Layer not found: "Sky"$/);
    expect(classifyError(textOf(res))).toBe('layer_not_found');
  });

  // The rollback sentence here names Photoshop, and a rule such as "photoshop …
  // not … running" would reach from it into a step error on the same line.
  it.each(STEP_ERRORS)(
    'a rollback that found its history state gone still classifies the step error %j as %s',
    async (stepError, errorClass) => {
      let historyReads = 0;
      const invokeTool: FakeInvoke = async (name) => {
        if (name === 'ps_inspect') {
          historyReads++;
          if (historyReads === 1) return historyResult(5, { stateName: 'S5', total: 10 });
          if (historyReads === 2) return historyResult(8, { stateName: 'S8', total: 13 });
          return historyResult(6, { stateName: 'S-evicted', total: 13 });
        }
        if (name === 'ps_undo') return ok('Undo successful');
        return fail(stepError);
      };
      const tools = createSequenceTools(invokeTool, allow);
      const res = await callTool(tools, 'ps_sequence', {
        steps: [{ tool: 'tool_fail', args: {} }],
        on_error: 'rollback',
      });
      expect((res.structuredContent as { rollback_reason: string }).rollback_reason).toBe(
        'history_evicted'
      );
      expect(textOf(res)).toMatch(/Photoshop's history buffer is finite/);
      expect(textOf(res).endsWith(`.\nStep 1 error: ${stepError}`)).toBe(true);
      expect(classifyError(textOf(res))).toBe(errorClass);
    }
  );

  it('a rollback whose undo failed can decide the class with its own error', async () => {
    let historyReads = 0;
    const invokeTool: FakeInvoke = async (name) => {
      if (name === 'ps_inspect') {
        historyReads++;
        return historyReads === 1
          ? historyResult(5, { stateName: 'S5', total: 10 })
          : historyResult(8, { stateName: 'S8', total: 13 });
      }
      if (name === 'ps_undo') return fail('Error undoing: No active document');
      return fail('boom');
    };
    const tools = createSequenceTools(invokeTool, allow);
    const res = await callTool(tools, 'ps_sequence', {
      steps: [{ tool: 'tool_fail', args: {} }],
      on_error: 'rollback',
    });
    expect((res.structuredContent as { rollback_reason: string }).rollback_reason).toBe(
      'undo_failed'
    );
    expect(textOf(res).endsWith('.\nStep 1 error: boom')).toBe(true);
    expect(classifyError('boom')).toBe('other');
    expect(classifyError(textOf(res))).toBe('no_document');
  });

  it('a step that fails without any text is reported as failing with no message', async () => {
    const invokeTool: FakeInvoke = async () => ({ content: [], isError: true });
    const tools = createSequenceTools(invokeTool, allow);
    const res = await callTool(tools, 'ps_sequence', { steps: [{ tool: 'tool_fail', args: {} }] });
    expect(textOf(res)).toBe(
      'Sequence stopped at step 1 (tool_fail) after a failure; 1/1 step(s) ran.\nStep 1 failed with no message.'
    );
    expect(classifyError(textOf(res))).toBe('ps_empty_error');
  });

  it('quotes at most 2000 characters of a step error', async () => {
    const invokeTool: FakeInvoke = async () => fail('x'.repeat(5000));
    const tools = createSequenceTools(invokeTool, allow);
    const res = await callTool(tools, 'ps_sequence', { steps: [{ tool: 'tool_fail', args: {} }] });
    expect(textOf(res)).toBe(
      `Sequence stopped at step 1 (tool_fail) after a failure; 1/1 step(s) ran.\nStep 1 error: ${'x'.repeat(2000)}…`
    );
  });

  it('on_error=continue leaves the message without the step error, since the call is not an error', async () => {
    const invokeTool: FakeInvoke = async (name) =>
      name === 'tool_fail' ? fail('Error selecting layer: Layer not found: "Sky"') : ok();
    const tools = createSequenceTools(invokeTool, allow);
    const res = await callTool(tools, 'ps_sequence', {
      steps: [
        { tool: 'tool_fail', args: {} },
        { tool: 'tool_b', args: {} },
      ],
      on_error: 'continue',
    });
    expect(res.isError).toBeFalsy();
    expect(textOf(res)).toBe(
      'Sequence completed all 2 step(s); step 1 (tool_fail) failed and was recorded.'
    );
  });

  it('a registry observer sees the same error class for a failed sequence as for its failing step', async () => {
    // The real path: the registry hands an observer the first text block of an
    // error result, for the step's own dispatch and again for the sequence's. It
    // calls the observer before execute() settles.
    const seen = new Map<string, string | undefined>();
    const registry = new ToolRegistry({
      onCall: (entry) => {
        seen.set(entry.tool, entry.error);
      },
    });
    registry.register(
      'ps_select_layer',
      fakeTool('ps_select_layer', async () => fail('Error selecting layer: Layer not found: "Sky"'))
    );
    const invoke: FakeInvoke = (name, args) => registry.execute(name, args) as Promise<ToolResult>;
    const [seq] = createSequenceTools(invoke, allow);
    registry.register('ps_sequence', seq);

    await registry.execute('ps_sequence', { steps: [{ tool: 'ps_select_layer', args: {} }] });

    expect(classifyError(seen.get('ps_select_layer'))).toBe('layer_not_found');
    expect(classifyError(seen.get('ps_sequence'))).toBe('layer_not_found');
  });

  // ---------- rollback: verified restore ----------

  it('on_error=rollback verifies the restore (re-reads index, state name, and document) before reporting success', async () => {
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    let historyReads = 0;
    const invokeTool: FakeInvoke = async (name, args) => {
      calls.push({ name, args });
      if (name === 'ps_inspect') {
        historyReads++;
        // 1: capture (index 5). 2: pre-undo re-read (index 8, 3 edits ran).
        // 3: post-undo verification re-read (back to 5 — matches).
        if (historyReads === 1) return historyResult(5, { stateName: 'S5', total: 10 });
        if (historyReads === 2) return historyResult(8, { stateName: 'S8', total: 13 });
        return historyResult(5, { stateName: 'S5', total: 13 });
      }
      if (name === 'ps_undo') return ok('Undo successful');
      if (name === 'tool_fail') return fail();
      return ok();
    };
    const tools = createSequenceTools(invokeTool, allow);
    const res = await callTool(tools, 'ps_sequence', {
      steps: [
        { tool: 'tool_a', args: {} },
        { tool: 'tool_fail', args: {} },
        { tool: 'tool_c', args: {} }, // never reached — rollback stops the loop
      ],
      on_error: 'rollback',
    });
    expect(calls.map((c) => c.name)).toEqual([
      'ps_inspect', // capture, before step 1
      'tool_a',
      'tool_fail', // fails
      'ps_inspect', // re-read to compute the rollback distance
      'ps_undo', // the actual restore
      'ps_inspect', // re-read AGAIN to verify it actually landed
    ]);
    expect(calls[4]).toEqual({ name: 'ps_undo', args: { steps: 3 } });
    const sc = res.structuredContent as {
      rolled_back: boolean;
      rollback_reason?: string;
      failed_step: unknown;
    };
    expect(sc.rolled_back).toBe(true);
    expect(sc.rollback_reason).toBeUndefined();
    expect(sc.failed_step).toEqual({ index: 1, tool: 'tool_fail' });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/verified restored/);
  });

  it('on_error=rollback with no in-document edits (delta<=0) still re-verifies before reporting success', async () => {
    const calls: string[] = [];
    const invokeTool: FakeInvoke = async (name) => {
      calls.push(name);
      if (name === 'ps_inspect') return historyResult(5, { stateName: 'S5' });
      if (name === 'tool_fail') return fail();
      return ok();
    };
    const tools = createSequenceTools(invokeTool, allow);
    const res = await callTool(tools, 'ps_sequence', {
      steps: [{ tool: 'tool_fail', args: {} }],
      on_error: 'rollback',
    });
    // capture, the failing step, the pre-undo check, the post-check — never ps_undo.
    expect(calls).toEqual(['ps_inspect', 'tool_fail', 'ps_inspect', 'ps_inspect']);
    const sc = res.structuredContent as { rolled_back: boolean };
    expect(sc.rolled_back).toBe(true);
    expect(textOf(res)).not.toMatch(/nothing to roll back/);
    expect(textOf(res)).toMatch(/verified already at its state/);
  });

  it('on_error=rollback refuses at validation when a step sits outside history scope', async () => {
    const invoked: string[] = [];
    const invokeTool: FakeInvoke = async (name) => {
      invoked.push(name);
      return ok();
    };
    const tools = createSequenceTools(invokeTool, allow);
    const res = await callTool(tools, 'ps_sequence', {
      steps: [
        { tool: 'tool_a', args: {} },
        { tool: 'ps_close_document', args: {} },
      ],
      on_error: 'rollback',
    });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/can't be honored/);
    // Not even the history capture ran — refused at validation, before step 1.
    expect(invoked).toEqual([]);
  });

  it('on_error=rollback fails validation for ps_undo and ps_redo too, since they move the cursor rollback depends on', async () => {
    const tools = createSequenceTools(async () => ok(), allow);
    const res = await callTool(tools, 'ps_sequence', {
      steps: [{ tool: 'ps_undo', args: {} }],
      on_error: 'rollback',
    });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/can't be honored/);
  });

  it('the pre-sequence history capture failing (invokeTool throws) refuses before any step runs', async () => {
    const invoked: string[] = [];
    const invokeTool: FakeInvoke = async (name) => {
      invoked.push(name);
      if (name === 'ps_inspect') throw new Error('Photoshop is busy');
      return ok();
    };
    const tools = createSequenceTools(invokeTool, allow);
    const res = await callTool(tools, 'ps_sequence', {
      steps: [{ tool: 'tool_a', args: {} }],
      on_error: 'rollback',
    });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/capturing history state/);
    expect(invoked).toEqual(['ps_inspect']);
  });

  it('the pre-sequence history capture returning unusable data refuses before any step runs', async () => {
    const invoked: string[] = [];
    const invokeTool: FakeInvoke = async (name) => {
      invoked.push(name);
      // Missing currentState/totalStates — extractHistorySnapshot must reject this.
      if (name === 'ps_inspect') {
        return {
          content: [{ type: 'text' as const, text: 'history' }],
          structuredContent: { currentIndex: 5 },
        };
      }
      return ok();
    };
    const tools = createSequenceTools(invokeTool, allow);
    const res = await callTool(tools, 'ps_sequence', {
      steps: [{ tool: 'tool_a', args: {} }],
      on_error: 'rollback',
    });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toMatch(/capturing history state/);
    expect(invoked).toEqual(['ps_inspect']);
  });

  // ---------- rollback reason tokens ----------

  it('rollback_reason=undo_failed when ps_undo itself returns isError', async () => {
    let historyReads = 0;
    const invokeTool: FakeInvoke = async (name) => {
      if (name === 'ps_inspect') {
        historyReads++;
        return historyReads === 1 ? historyResult(5) : historyResult(8);
      }
      if (name === 'ps_undo') return fail('Photoshop refused the undo');
      if (name === 'tool_fail') return fail();
      return ok();
    };
    const tools = createSequenceTools(invokeTool, allow);
    const res = await callTool(tools, 'ps_sequence', {
      steps: [{ tool: 'tool_fail', args: {} }],
      on_error: 'rollback',
    });
    const sc = res.structuredContent as { rolled_back: boolean; rollback_reason: string };
    expect(sc.rolled_back).toBe(false);
    expect(sc.rollback_reason).toBe('undo_failed');
  });

  it('rollback_reason=cursor_moved_backward when the index is earlier than the capture', async () => {
    let historyReads = 0;
    const invokeTool: FakeInvoke = async (name) => {
      if (name === 'ps_inspect') {
        historyReads++;
        // Captured at 5; by the time we check, it's already at 3 — a step
        // must have called undo/redo on its own.
        return historyReads === 1 ? historyResult(5) : historyResult(3);
      }
      if (name === 'tool_fail') return fail();
      return ok();
    };
    const tools = createSequenceTools(invokeTool, allow);
    const res = await callTool(tools, 'ps_sequence', {
      steps: [{ tool: 'tool_fail', args: {} }],
      on_error: 'rollback',
    });
    const sc = res.structuredContent as { rolled_back: boolean; rollback_reason: string };
    expect(sc.rolled_back).toBe(false);
    expect(sc.rollback_reason).toBe('cursor_moved_backward');
  });

  it('rollback_reason=document_changed when the active document differs from the capture', async () => {
    let historyReads = 0;
    const invokeTool: FakeInvoke = async (name) => {
      if (name === 'ps_inspect') {
        historyReads++;
        return historyReads === 1
          ? historyResult(5, { documentName: 'A.psd' })
          : historyResult(5, { documentName: 'B.psd' });
      }
      if (name === 'tool_fail') return fail();
      return ok();
    };
    const tools = createSequenceTools(invokeTool, allow);
    const res = await callTool(tools, 'ps_sequence', {
      steps: [{ tool: 'tool_fail', args: {} }],
      on_error: 'rollback',
    });
    const sc = res.structuredContent as { rolled_back: boolean; rollback_reason: string };
    expect(sc.rolled_back).toBe(false);
    expect(sc.rollback_reason).toBe('document_changed');
  });

  it('rollback_reason=history_evicted when the verification re-read does not match the capture', async () => {
    let historyReads = 0;
    const invokeTool: FakeInvoke = async (name) => {
      if (name === 'ps_inspect') {
        historyReads++;
        if (historyReads === 1) return historyResult(5, { stateName: 'S5', total: 10 });
        if (historyReads === 2) return historyResult(8, { stateName: 'S8', total: 13 });
        // Post-undo: ps_undo claimed success, but the buffer evicted state 5 —
        // the cursor landed somewhere that is neither the right index nor name.
        return historyResult(6, { stateName: 'S-evicted', total: 13 });
      }
      if (name === 'ps_undo') return ok('Undo successful'); // clamps/lies — see doc comment
      if (name === 'tool_fail') return fail();
      return ok();
    };
    const tools = createSequenceTools(invokeTool, allow);
    const res = await callTool(tools, 'ps_sequence', {
      steps: [{ tool: 'tool_fail', args: {} }],
      on_error: 'rollback',
    });
    const sc = res.structuredContent as { rolled_back: boolean; rollback_reason: string };
    expect(sc.rolled_back).toBe(false);
    expect(sc.rollback_reason).toBe('history_evicted');
    expect(textOf(res)).toMatch(/rollback did not complete/);
  });

  describe('by history state ID', () => {
    type Read = Parameters<typeof historyResult>;
    /** Rollback over one failing step: the capture, the read before undoing, the read after. */
    async function rollback(
      reads: Read[],
      undo: ToolResult = ok('Went back')
    ): Promise<{ sc: Record<string, unknown>; text: string; undos: Record<string, unknown>[] }> {
      const undos: Record<string, unknown>[] = [];
      let n = 0;
      const invokeTool: FakeInvoke = async (name, args) => {
        if (name === 'ps_inspect') return historyResult(...reads[Math.min(n++, reads.length - 1)]);
        if (name === 'ps_undo') {
          undos.push(args);
          return undo;
        }
        if (name === 'tool_fail') return fail();
        return ok();
      };
      const res = await callTool(createSequenceTools(invokeTool, allow), 'ps_sequence', {
        steps: [{ tool: 'tool_fail', args: {} }],
        on_error: 'rollback',
      });
      return { sc: res.structuredContent as Record<string, unknown>, text: textOf(res), undos };
    }
    const full = { total: 51, stateName: 'Name Change' };

    it('restores a document whose history list is full, where the index no longer moves', async () => {
      // At the limit every new state drops the oldest, so the cursor stays at index 50
      // with the same name: the index path would see nothing to undo and fail.
      const { sc, undos } = await rollback([
        [50, { ...full, stateId: 100 }],
        [50, { ...full, stateId: 106 }],
        [44, { ...full, stateId: 100 }],
      ]);
      expect(undos).toEqual([{ to_state_id: 100 }]);
      expect(sc.rolled_back).toBe(true);
    });

    it('reports history_evicted when Photoshop has dropped the captured state', async () => {
      const { sc, text } = await rollback(
        [
          [50, { ...full, stateId: 100 }],
          [50, { ...full, stateId: 160 }],
        ],
        {
          ...fail('History state 100 is no longer in the document history'),
          structuredContent: { evicted: true },
        }
      );
      expect(sc.rolled_back).toBe(false);
      expect(sc.rollback_reason).toBe('history_evicted');
      expect(text).toMatch(/no longer has the state before step 1/);
    });

    it('reports undo_failed with Photoshop’s reason when the state is still there', async () => {
      const { sc, text } = await rollback(
        [
          [50, { ...full, stateId: 100 }],
          [50, { ...full, stateId: 106 }],
        ],
        {
          ...fail('Photoshop could not go back to history state 100: it is busy.'),
          structuredContent: { undone: false, reason: 'it is busy.' },
        }
      );
      expect(sc.rollback_reason).toBe('undo_failed');
      expect(text).toContain('could not go back to history state 100: it is busy.');
    });

    it('reports cursor_moved_backward without undoing when the cursor is older than the capture', async () => {
      const { sc, undos } = await rollback([
        [10, { stateId: 100 }],
        [9, { stateId: 98 }],
      ]);
      expect(undos).toEqual([]);
      expect(sc.rollback_reason).toBe('cursor_moved_backward');
    });

    it('reports undo_failed when the re-read lands on another state', async () => {
      const { sc } = await rollback([
        [10, { stateId: 100 }],
        [12, { stateId: 104 }],
        [11, { stateId: 101 }],
      ]);
      expect(sc.rolled_back).toBe(false);
      expect(sc.rollback_reason).toBe('undo_failed');
    });

    it('needs no undo when the failing step changed nothing', async () => {
      const { sc, undos } = await rollback([
        [10, { stateId: 100 }],
        [10, { stateId: 100 }],
      ]);
      expect(undos).toEqual([]);
      expect(sc.rolled_back).toBe(true);
    });

    it('fails closed as undo_failed when the read before undoing has no ID', async () => {
      const { sc, undos } = await rollback([
        [10, { stateId: 100 }],
        [12, {}],
      ]);
      expect(undos).toEqual([]);
      expect(sc.rollback_reason).toBe('undo_failed');
    });

    it('reports undo_failed when going back fails for a reason other than eviction', async () => {
      const { sc } = await rollback(
        [
          [10, { stateId: 100 }],
          [12, { stateId: 104 }],
        ],
        fail('Error undoing: Photoshop is busy')
      );
      expect(sc.rollback_reason).toBe('undo_failed');
    });

    it('reports document_changed when the document is another one after going back', async () => {
      const { sc } = await rollback([
        [10, { stateId: 100 }],
        [12, { stateId: 104 }],
        [10, { stateId: 100, documentName: 'other.psd' }],
      ]);
      expect(sc.rollback_reason).toBe('document_changed');
    });
  });

  it("rollback_reason=undo_failed when performRollback's first read (before undoing) is unusable", async () => {
    let historyReads = 0;
    const invokeTool: FakeInvoke = async (name) => {
      if (name === 'ps_inspect') {
        historyReads++;
        if (historyReads === 1) return historyResult(5); // capture succeeds
        return { content: [{ type: 'text' as const, text: 'history' }] }; // performRollback's own read fails
      }
      if (name === 'tool_fail') return fail();
      return ok();
    };
    const tools = createSequenceTools(invokeTool, allow);
    const res = await callTool(tools, 'ps_sequence', {
      steps: [{ tool: 'tool_fail', args: {} }],
      on_error: 'rollback',
    });
    const sc = res.structuredContent as { rolled_back: boolean; rollback_reason: string };
    expect(sc.rolled_back).toBe(false);
    expect(sc.rollback_reason).toBe('undo_failed');
    expect(textOf(res)).toMatch(/rollback did not complete/);
  });

  it("rollback_reason=undo_failed when performRollback's second read (after undoing) is unusable", async () => {
    let historyReads = 0;
    const invokeTool: FakeInvoke = async (name) => {
      if (name === 'ps_inspect') {
        historyReads++;
        if (historyReads === 1) return historyResult(5); // capture
        if (historyReads === 2) return historyResult(8); // pre-undo read, delta=3
        // Post-undo verification read comes back unusable.
        return { content: [{ type: 'text' as const, text: 'history' }] };
      }
      if (name === 'ps_undo') return ok('Undo successful');
      if (name === 'tool_fail') return fail();
      return ok();
    };
    const tools = createSequenceTools(invokeTool, allow);
    const res = await callTool(tools, 'ps_sequence', {
      steps: [{ tool: 'tool_fail', args: {} }],
      on_error: 'rollback',
    });
    const sc = res.structuredContent as { rolled_back: boolean; rollback_reason: string };
    expect(sc.rolled_back).toBe(false);
    expect(sc.rollback_reason).toBe('undo_failed');
  });

  it('on_error=rollback also runs performRollback from the time-budget branch, and the message reports both the cap and the rollback', async () => {
    let historyReads = 0;
    const invokeTool: FakeInvoke = async (name) => {
      if (name === 'ps_inspect') {
        historyReads++;
        // 1: capture (index 5, 1 edit already happened from tool_a).
        // 2: pre-undo re-read after the cap fires (index 6).
        // 3: post-undo verification re-read (back to 5 — matches).
        if (historyReads === 1) return historyResult(5, { stateName: 'S5', total: 10 });
        if (historyReads === 2) return historyResult(6, { stateName: 'S6', total: 11 });
        return historyResult(5, { stateName: 'S5', total: 11 });
      }
      if (name === 'ps_undo') return ok('Undo successful');
      return ok();
    };
    let t = 0;
    const now = () => {
      const v = t;
      t += 200_000;
      return v;
    };
    const tools = createSequenceTools(invokeTool, allow, { now });
    const res = await callTool(tools, 'ps_sequence', {
      steps: [
        { tool: 'tool_a', args: {} },
        { tool: 'tool_b', args: {} }, // cap fires before this one runs
        { tool: 'tool_c', args: {} },
      ],
      on_error: 'rollback',
    });
    const sc = res.structuredContent as {
      cap_exceeded: boolean;
      rolled_back: boolean;
      failed_step: unknown;
    };
    expect(sc.cap_exceeded).toBe(true);
    expect(sc.rolled_back).toBe(true);
    expect(sc.failed_step).toEqual({ index: 1, tool: 'tool_b' });
    // buildMessage's out-of-budget arm names both the cap AND the rollback.
    expect(textOf(res)).toMatch(/exceeded its \d+ms budget/);
    expect(textOf(res)).toMatch(/Document rolled back/);
  });

  // ---------- return modes + image stripping ----------

  it("return=summary carries a per-step summary line plus the last step's full result", async () => {
    const invokeTool: FakeInvoke = async (name) => ({
      content: [{ type: 'text' as const, text: `${name} line1\nline2` }],
      structuredContent: { tool: name },
    });
    const tools = createSequenceTools(invokeTool, allow);
    const res = await callTool(tools, 'ps_sequence', {
      steps: [
        { tool: 'tool_a', args: {} },
        { tool: 'tool_b', args: {} },
      ],
      return: 'summary',
    });
    const sc = res.structuredContent as { steps: unknown; final: ToolResult };
    expect(sc.steps).toEqual([
      { index: 0, tool: 'tool_a', ok: true, duration_ms: expect.any(Number), text: 'tool_a line1' },
      { index: 1, tool: 'tool_b', ok: true, duration_ms: expect.any(Number), text: 'tool_b line1' },
    ]);
    expect(sc.final).toEqual({
      content: [{ type: 'text', text: 'tool_b line1\nline2' }],
      structuredContent: { tool: 'tool_b' },
    });
  });

  it("return=full carries every step's full result", async () => {
    const invokeTool: FakeInvoke = async (name) => ok(`${name} ok`);
    const tools = createSequenceTools(invokeTool, allow);
    const res = await callTool(tools, 'ps_sequence', {
      steps: [
        { tool: 'tool_a', args: {} },
        { tool: 'tool_b', args: {} },
      ],
      return: 'full',
    });
    const sc = res.structuredContent as { steps: Array<{ result: ToolResult }>; final?: unknown };
    expect(sc.steps).toEqual([
      {
        index: 0,
        tool: 'tool_a',
        ok: true,
        duration_ms: expect.any(Number),
        result: ok('tool_a ok'),
      },
      {
        index: 1,
        tool: 'tool_b',
        ok: true,
        duration_ms: expect.any(Number),
        result: ok('tool_b ok'),
      },
    ]);
    expect(sc.final).toBeUndefined();
  });

  it('return=full strips inline image content from every step except the last', async () => {
    const image = { type: 'image' as const, data: 'AAAA', mimeType: 'image/jpeg' };
    const invokeTool: FakeInvoke = async (name) => ({
      content: [{ type: 'text' as const, text: `${name} ok` }, image],
    });
    const tools = createSequenceTools(invokeTool, allow);
    const res = await callTool(tools, 'ps_sequence', {
      steps: [
        { tool: 'tool_a', args: {} },
        { tool: 'tool_b', args: {} },
      ],
      return: 'full',
    });
    const sc = res.structuredContent as { steps: Array<{ result: ToolResult }> };
    expect(sc.steps[0].result.content).toEqual([{ type: 'text', text: 'tool_a ok' }]);
    expect(sc.steps[1].result.content).toContainEqual(image);
  });

  it('return=summary never leaks image data through the per-step text line, and keeps it on the final result', async () => {
    const image = { type: 'image' as const, data: 'AAAA', mimeType: 'image/jpeg' };
    const invokeTool: FakeInvoke = async (name) => ({
      content: [{ type: 'text' as const, text: `${name} ok` }, image],
    });
    const tools = createSequenceTools(invokeTool, allow);
    const res = await callTool(tools, 'ps_sequence', {
      steps: [
        { tool: 'tool_a', args: {} },
        { tool: 'tool_b', args: {} },
      ],
      return: 'summary',
    });
    const sc = res.structuredContent as {
      steps: Array<{ text: string }>;
      final: ToolResult;
    };
    // Every non-last step reduces to a plain text line — there is no field an
    // image could ride on, which is what makes summary mode safe by
    // construction rather than by an explicit strip.
    expect(sc.steps[0].text).toBe('tool_a ok');
    expect(JSON.stringify(sc.steps[0])).not.toContain('AAAA');
    expect(sc.final.content).toContainEqual(image);
  });

  // ---------- overall time budget ----------

  it('the overall time budget fires with a fake clock, stopping before the step that would have run', async () => {
    const invoked: string[] = [];
    const invokeTool: FakeInvoke = async (name) => {
      invoked.push(name);
      return ok();
    };
    // Advances 200s per call. Two checks in: 2*200s = 400s > the 300s cap.
    let t = 0;
    const now = () => {
      const v = t;
      t += 200_000;
      return v;
    };
    const tools = createSequenceTools(invokeTool, allow, { now });
    const res = await callTool(tools, 'ps_sequence', {
      steps: [
        { tool: 'tool_a', args: {} },
        { tool: 'tool_b', args: {} },
        { tool: 'tool_c', args: {} },
      ],
    });
    // Only the first step actually ran; the cap fired before the second.
    expect(invoked).toEqual(['tool_a']);
    const sc = res.structuredContent as {
      cap_exceeded: boolean;
      failed_step: unknown;
      ran_steps: number;
    };
    expect(sc.cap_exceeded).toBe(true);
    expect(sc.failed_step).toEqual({ index: 1, tool: 'tool_b' });
    // The never-run synthetic cap entry must not count as a step that ran.
    expect(sc.ran_steps).toBe(1);
    expect(res.isError).toBe(true);
    expect(textOf(res)).toBe(
      `Sequence exceeded its ${SEQUENCE_OVERALL_TIMEOUT_MS}ms budget before step 2 (tool_b) could run; stopped after 1/3 step(s).`
    );
    expect(classifyError(textOf(res))).toBe('timeout');
  });

  it('a time-budget abort names the step that never ran, not a step that failed earlier', async () => {
    const invokeTool: FakeInvoke = async (name) => (name === 'tool_fail' ? fail() : ok());
    let t = 0;
    const now = () => {
      const v = t;
      t += 200_000;
      return v;
    };
    const tools = createSequenceTools(invokeTool, allow, { now });
    const res = await callTool(tools, 'ps_sequence', {
      steps: [
        { tool: 'tool_fail', args: {} }, // fails, and on_error=continue carries on
        { tool: 'tool_b', args: {} }, // the budget runs out before this one
      ],
      on_error: 'continue',
    });
    const sc = res.structuredContent as { cap_exceeded: boolean; failed_step: unknown };
    expect(sc.cap_exceeded).toBe(true);
    // failed_step keeps meaning the first failure.
    expect(sc.failed_step).toEqual({ index: 0, tool: 'tool_fail' });
    expect(textOf(res)).toBe(
      `Sequence exceeded its ${SEQUENCE_OVERALL_TIMEOUT_MS}ms budget before step 2 (tool_b) could run; stopped after 1/2 step(s).`
    );
    expect(classifyError(textOf(res))).toBe('timeout');
  });

  it("a time-budget abort makes `final` the last REAL step's result, not the synthetic cap stub, and keeps its image", async () => {
    const image = { type: 'image' as const, data: 'AAAA', mimeType: 'image/jpeg' };
    const invokeTool: FakeInvoke = async (name) => ({
      content: [{ type: 'text' as const, text: `${name} ok` }, image],
    });
    let t = 0;
    const now = () => {
      const v = t;
      t += 200_000;
      return v;
    };
    const tools = createSequenceTools(invokeTool, allow, { now });
    const res = await callTool(tools, 'ps_sequence', {
      steps: [
        { tool: 'tool_a', args: {} },
        { tool: 'tool_b', args: {} },
      ],
      return: 'summary',
    });
    const sc = res.structuredContent as { cap_exceeded: boolean; final: ToolResult };
    expect(sc.cap_exceeded).toBe(true);
    // `final` is tool_a's result (the last one that actually ran) — not the
    // "budget exceeded" stub for the never-run tool_b — and still carries the
    // image, since it's the real last step, not the synthetic one.
    expect(sc.final.content).toEqual([{ type: 'text', text: 'tool_a ok' }, image]);
    // The cap notice still surfaces in the text and status fields.
    expect(textOf(res)).toMatch(/exceeded its \d+ms budget/);
  });
});

/**
 * A tool's outputSchema is not documentation-only: an MCP client validates
 * every structuredContent it gets back against it (Ajv, via
 * AjvJsonSchemaValidator — @modelcontextprotocol/client callTool()). A schema
 * that no real call output can satisfy — the `oneOf`
 * that caused HIGH 2 — fails every call at the CLIENT, not in this repo's own
 * tests, so this exercises the exact validator a real client uses against the
 * exact shapes runSequence produces.
 */
describe('ps_sequence outputSchema validates its own structuredContent (the same Ajv path an MCP client uses)', () => {
  const ajvValidator = new AjvJsonSchemaValidator();

  function assertValidAgainstOwnSchema(
    tools: ReturnType<typeof createSequenceTools>,
    structuredContent: unknown
  ): void {
    const schema = tools[0].tool.outputSchema as Record<string, unknown>;
    const check = ajvValidator.getValidator(schema);
    const result = check(structuredContent);
    expect(result.valid, result.errorMessage).toBe(true);
  }

  it('summary success validates', async () => {
    const invokeTool: FakeInvoke = async (name) => ok(`${name} ok`);
    const tools = createSequenceTools(invokeTool, allow);
    const res = await callTool(tools, 'ps_sequence', {
      steps: [
        { tool: 'tool_a', args: {} },
        { tool: 'tool_b', args: {} },
      ],
      return: 'summary',
    });
    assertValidAgainstOwnSchema(tools, res.structuredContent);
  });

  it('full success validates', async () => {
    const invokeTool: FakeInvoke = async (name) => ok(`${name} ok`);
    const tools = createSequenceTools(invokeTool, allow);
    const res = await callTool(tools, 'ps_sequence', {
      steps: [
        { tool: 'tool_a', args: {} },
        { tool: 'tool_b', args: {} },
      ],
      return: 'full',
    });
    assertValidAgainstOwnSchema(tools, res.structuredContent);
  });

  it('stop-on-error with a failed step validates', async () => {
    const invokeTool: FakeInvoke = async (name) => (name === 'tool_fail' ? fail() : ok());
    const tools = createSequenceTools(invokeTool, allow);
    const res = await callTool(tools, 'ps_sequence', {
      steps: [
        { tool: 'tool_a', args: {} },
        { tool: 'tool_fail', args: {} },
      ],
      on_error: 'stop',
    });
    assertValidAgainstOwnSchema(tools, res.structuredContent);
  });

  it('a failed rollback with a rollback_reason validates', async () => {
    let historyReads = 0;
    const invokeTool: FakeInvoke = async (name) => {
      if (name === 'ps_inspect') {
        historyReads++;
        if (historyReads === 1) return historyResult(5, { stateName: 'S5', total: 10 });
        if (historyReads === 2) return historyResult(8, { stateName: 'S8', total: 13 });
        return historyResult(6, { stateName: 'S-evicted', total: 13 });
      }
      if (name === 'ps_undo') return ok('Undo successful');
      if (name === 'tool_fail') return fail();
      return ok();
    };
    const tools = createSequenceTools(invokeTool, allow);
    const res = await callTool(tools, 'ps_sequence', {
      steps: [{ tool: 'tool_fail', args: {} }],
      on_error: 'rollback',
    });
    const sc = res.structuredContent as { rolled_back: boolean; rollback_reason: string };
    expect(sc.rolled_back).toBe(false);
    expect(sc.rollback_reason).toBe('history_evicted');
    assertValidAgainstOwnSchema(tools, res.structuredContent);
  });

  it('a time-budget abort validates', async () => {
    const invokeTool: FakeInvoke = async () => ok();
    let t = 0;
    const now = () => {
      const v = t;
      t += 200_000;
      return v;
    };
    const tools = createSequenceTools(invokeTool, allow, { now });
    const res = await callTool(tools, 'ps_sequence', {
      steps: [
        { tool: 'tool_a', args: {} },
        { tool: 'tool_b', args: {} },
        { tool: 'tool_c', args: {} },
      ],
    });
    assertValidAgainstOwnSchema(tools, res.structuredContent);
  });
});
