/** run_steps: any editor, old names still run and are reported, rollback only where it's safe. */
import { describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { runSteps } from '@editmamei/verbs/steps.ts';
import { VerbError } from '@editmamei/verbs/types.ts';

function deps(fail: string[] = [], loaded = ['photoshop', 'gimp']) {
  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  return {
    calls,
    d: {
      invoke: async (tool: string, args: Record<string, unknown>): Promise<ToolResult> => {
        calls.push({ tool, args });
        return fail.includes(tool)
          ? { content: [{ type: 'text', text: `${tool} broke` }], isError: true }
          : { content: [{ type: 'text', text: `${tool} done\nmore` }] };
      },
      has: (t: string) => t !== 'gone',
      loadedEditors: () => loaded,
    },
  };
}

async function code(p: () => Promise<unknown>): Promise<string> {
  try {
    await p();
  } catch (e) {
    if (e instanceof VerbError) return e.code;
    throw e;
  }
  return 'none';
}

describe('run_steps', () => {
  it('runs verbs and old names in order and names the verb for each old name', async () => {
    const { d, calls } = deps();
    const r = await runSteps(d, {
      steps: [
        { tool: 'add_adjustment', args: { document: 'gimp:2', type: 'exposure' } },
        { tool: 'ps_add_adjustment_layer', args: { type: 'vibrance' } },
      ],
    });
    expect(calls.map((c) => c.tool)).toEqual(['add_adjustment', 'ps_add_adjustment_layer']);
    expect(r.isError).toBeFalsy();
    expect(r.structuredContent).toMatchObject({
      completed: 2,
      failed: 0,
      legacy_names: [{ step: 2, tool: 'ps_add_adjustment_layer', verb: 'add_adjustment' }],
    });
  });

  it('stops starting steps once the list has run past its overall ceiling', async () => {
    let clock = 0;
    const { d, calls } = deps();
    const timed = {
      ...d,
      now: () => clock,
      invoke: async (tool: string, args: Record<string, unknown>) => {
        // The first step runs long: 300 s and a little more.
        if (tool === 'a') clock += 300_001;
        return d.invoke(tool, args);
      },
    };
    const r = await runSteps(timed, {
      steps: [{ tool: 'a' }, { tool: 'b' }, { tool: 'c' }],
      on_error: 'continue',
    });
    expect(calls.map((c) => c.tool)).toEqual(['a']);
    expect(r.isError).toBe(true);
    expect(r.structuredContent).toMatchObject({ stopped: true, completed: 1, failed: 1 });
    const text = r.content?.[0];
    expect(text && 'text' in text ? text.text : '').toMatch(
      /^Sequence exceeded its 300000ms budget before step 2 \(b\) could run; stopped after 1\/3 step\(s\)\./
    );
  });

  it('never cuts a running step short, and runs every step inside the ceiling', async () => {
    let clock = 0;
    const { d, calls } = deps();
    const timed = {
      ...d,
      now: () => clock,
      invoke: async (tool: string, args: Record<string, unknown>) => {
        clock += 99_000;
        return d.invoke(tool, args);
      },
    };
    const r = await runSteps(timed, { steps: [{ tool: 'a' }, { tool: 'b' }, { tool: 'c' }] });
    expect(calls.map((c) => c.tool)).toEqual(['a', 'b', 'c']);
    expect(r.isError).toBeFalsy();
  });

  it('stops at the first failure by default, and keeps going with continue', async () => {
    const steps = [{ tool: 'a' }, { tool: 'b' }, { tool: 'c' }];
    const stop = deps(['b']);
    const r1 = await runSteps(stop.d, { steps });
    expect(stop.calls.map((c) => c.tool)).toEqual(['a', 'b']);
    expect(r1.isError).toBe(true);
    expect(r1.structuredContent).toMatchObject({ stopped: true, failed: 1 });
    const go = deps(['b']);
    await runSteps(go.d, { steps, on_error: 'continue' });
    expect(go.calls.map((c) => c.tool)).toEqual(['a', 'b', 'c']);
  });

  it('refuses nesting, approval tools, unknown tools and bad shapes before running anything', async () => {
    for (const steps of [
      [{ tool: 'run_steps' }],
      [{ tool: 'ps_sequence' }],
      [{ tool: 'relight' }],
      [{ tool: 'gone' }],
      [{ tool: 'a', args: [] }],
      [],
    ]) {
      const { d, calls } = deps();
      expect(await code(() => runSteps(d, { steps }))).toBe('bad_input');
      expect(calls).toEqual([]);
    }
  });

  it('names the new tool when a step uses a renamed tool by its old name', async () => {
    const { d, calls } = deps();
    d.has = (t: string) => t !== 'ps_execute_script';
    await expect(
      runSteps(d, { steps: [{ tool: 'ps_execute_script', args: { script: '1' } }] })
    ).rejects.toThrow(/ps_execute_script is now execute_script/);
    expect(calls).toEqual([]);
  });

  it('hands rollback to ps_sequence only for a Photoshop-only list on the current document', async () => {
    const ok = deps([], ['photoshop']);
    await runSteps(ok.d, {
      steps: [{ tool: 'add_adjustment', args: { type: 'exposure' } }],
      on_error: 'rollback',
    });
    expect(ok.calls).toEqual([
      {
        tool: 'ps_sequence',
        args: {
          steps: [{ tool: 'add_adjustment', args: { type: 'exposure' } }],
          on_error: 'rollback',
        },
      },
    ]);
    const cases: [unknown[], string[]][] = [
      [[{ tool: 'export_photo', args: { file_path: 'x.jpg' } }], ['photoshop']],
      [[{ tool: 'select', args: { document: 'ps:2', mode: 'all' } }], ['photoshop']],
      [[{ tool: 'select', args: { mode: 'all' } }], ['photoshop', 'gimp']],
      [[{ tool: 'gimp_select', args: {} }], ['photoshop']],
    ];
    for (const [steps, loaded] of cases) {
      const { d, calls } = deps([], loaded);
      expect(await code(() => runSteps(d, { steps, on_error: 'rollback' }))).toBe('bad_input');
      expect(calls).toEqual([]);
    }
  });
});
