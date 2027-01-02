/** run_steps: any editor, old names still run and are reported, rollback only where it's safe. */
import { describe, expect, it } from 'vitest';
import type { ToolDefinition, ToolResult } from '@editmamei/core/tool-registry.ts';
import type { HostApi } from '@editmamei/kernel/host-api.ts';
import { createVerbsModule } from '@editmamei/verbs/module.ts';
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
    const r2 = await runSteps(go.d, { steps, on_error: 'continue' });
    expect(go.calls.map((c) => c.tool)).toEqual(['a', 'b', 'c']);
    // Every step ran, as asked: the failed step is reported on its own, not as the call failing.
    expect(r2.isError).toBeFalsy();
    expect(r2.structuredContent).toMatchObject({
      stopped: false,
      completed: 2,
      failed: 1,
      steps: [{ ok: true }, { ok: false }, { ok: true }],
    });
  });

  it('fails a stop call whose last step fails, though nothing was left to stop', async () => {
    const { d } = deps(['c']);
    const r = await runSteps(d, { steps: [{ tool: 'a' }, { tool: 'b' }, { tool: 'c' }] });
    expect(r.isError).toBe(true);
    expect(r.structuredContent).toMatchObject({ stopped: false, failed: 1 });
  });

  it('fails a continue call that a failed open stopped, and one where every step ran fine is ok', async () => {
    const opened = deps(['open_photo']);
    const r = await runSteps(opened.d, {
      steps: [{ tool: 'open_photo' }, { tool: 'b' }],
      on_error: 'continue',
    });
    expect(opened.calls.map((c) => c.tool)).toEqual(['open_photo']);
    expect(r.isError).toBe(true);
    expect(r.structuredContent).toMatchObject({ stopped: true, failed: 1 });
    const head = r.content?.[0];
    expect(head && 'text' in head ? head.text : '').toMatch(/; stopped at a failed open\./);
    const clean = deps();
    const ok = await runSteps(clean.d, { steps: [{ tool: 'a' }], on_error: 'continue' });
    expect(ok.isError).toBeFalsy();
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

describe('run_steps with a document beside its steps', () => {
  const SCOPES: Record<string, 'document' | 'none' | 'opens'> = {
    select: 'document',
    fill: 'document',
    my_mindset: 'none',
    develop: 'opens',
  };
  const scoped = (loaded?: string[]) => {
    const { d, calls } = deps([], loaded);
    return { calls, d: { ...d, scope: (t: string) => SCOPES[t] } };
  };

  it('gives it to each step that takes one and names none', async () => {
    const { d, calls } = scoped();
    await runSteps(d, {
      document: 'ps:7',
      steps: [
        { tool: 'select', args: { mode: 'all' } },
        { tool: 'fill' },
        { tool: 'fill', args: { document: 'ps:8' } },
        { tool: 'fill', args: { document_id: 9 } },
        { tool: 'my_mindset', args: {} },
      ],
    });
    expect(calls.map((c) => c.args)).toEqual([
      { document: 'ps:7', mode: 'all' },
      { document: 'ps:7' },
      { document: 'ps:8' },
      { document_id: 9 },
      {},
    ]);
  });

  it('takes it from a placeholder', async () => {
    const { d, calls } = scoped();
    await runSteps(d, { document: '{photo}', vars: { photo: 'ps:7' }, steps: [{ tool: 'fill' }] });
    expect(calls[0]!.args).toEqual({ document: 'ps:7' });
    await expect(runSteps(d, { document: '{photo}', steps: [{ tool: 'fill' }] })).rejects.toThrow(
      /photo/
    );
  });

  it.each(['open_photo', 'new_canvas', 'develop'])(
    'leaves the steps after %s on the photo that it opened',
    async (tool) => {
      const { d, calls } = scoped();
      await runSteps(d, {
        document: 'ps:7',
        steps: [{ tool: 'fill' }, { tool }, { tool: 'fill' }],
      });
      expect(calls.map((c) => c.args)).toEqual([{ document: 'ps:7' }, {}, {}]);
    }
  );

  it('is refused with rollback, and with an old name that would edit the current photo', async () => {
    const { d, calls } = scoped(['photoshop']);
    const steps = [{ tool: 'fill' }];
    await expect(runSteps(d, { document: 'ps:7', steps, on_error: 'rollback' })).rejects.toThrow(
      /current document only; leave out document/
    );
    await expect(
      runSteps(d, { document: 'ps:7', steps: [...steps, { tool: 'ps_add_adjustment_layer' }] })
    ).rejects.toThrow(/^step 2: ps_add_adjustment_layer is an old name.*Use add_adjustment/);
    expect(calls).toEqual([]);
  });

  it('reads what each step acts on from the verbs themselves', async () => {
    const calls: { tool: string; args: Record<string, unknown> }[] = [];
    const registered = new Map<string, ToolDefinition>();
    createVerbsModule({ spec: () => undefined }).register({
      abi: 3,
      registerTools: (defs: ToolDefinition[]) => {
        for (const d of defs) registered.set(d.tool.name, d);
      },
      invokeTool: async (tool: string, args: Record<string, unknown>) => {
        calls.push({ tool, args });
        return { content: [] };
      },
      executeScript: async () => undefined,
      hasTool: () => true,
    } as unknown as HostApi);
    await registered.get('run_steps')!.handler({
      document: 'ps:7',
      steps: [
        { tool: 'add_adjustment', args: { type: 'exposure' } },
        { tool: 'inspect', args: { what: 'documents' } },
        { tool: 'inspect', args: { what: 'layers' } },
        { tool: 'develop', args: { op: 'open_raw' } },
        { tool: 'add_adjustment', args: { type: 'exposure' } },
      ],
    });
    expect(calls.map((c) => c.args.document)).toEqual([
      'ps:7',
      undefined,
      'ps:7',
      undefined,
      undefined,
    ]);
  });
});

describe('run_steps error class', () => {
  type Fail = Record<string, { text: string; code?: string }>;
  const failing = (by: Fail) => ({
    invoke: async (tool: string): Promise<ToolResult> =>
      tool in by
        ? {
            content: [{ type: 'text', text: by[tool].text }],
            isError: true,
            ...(by[tool].code ? { structuredContent: { code: by[tool].code } } : {}),
          }
        : { content: [{ type: 'text', text: 'done' }] },
    has: () => true,
    loadedEditors: () => ['photoshop'],
  });
  const run = async (by: Fail, tools: string[]): Promise<Record<string, unknown>> => {
    const r = await runSteps(failing(by), {
      steps: tools.map((tool) => ({ tool })),
      on_error: 'continue',
    });
    return r.structuredContent ?? {};
  };

  it("names a refused step's own code, and puts it on the step", async () => {
    const sc = await run(
      { text: { text: 'A text box needs a height.', code: 'unsupported_field' } },
      ['layer', 'text']
    );
    expect(sc.error_class).toBe('unsupported_field');
    expect(sc.steps).toMatchObject([{ ok: true }, { ok: false, error_class: 'unsupported_field' }]);
  });

  it('reads the class from the message when the step has no code', async () => {
    const sc = await run({ layer: { text: 'Layer not found: a.' } }, ['layer']);
    expect(sc.error_class).toBe('layer_not_found');
  });

  it("reads a wrapped tool's cause over the verb's edit_failed", async () => {
    const r = await runSteps(
      {
        ...failing({}),
        invoke: async (): Promise<ToolResult> => ({
          content: [{ type: 'text', text: 'Layer not found: a.' }],
          isError: true,
          structuredContent: { code: 'edit_failed', tool: 'ps_set_layer' },
        }),
      },
      { steps: [{ tool: 'layer' }] }
    );
    expect(r.structuredContent?.error_class).toBe('layer_not_found');
  });

  it('classes a step that throws from its message', async () => {
    const r = await runSteps(
      {
        ...failing({}),
        invoke: async (): Promise<ToolResult> => {
          throw new Error('General Photoshop error');
        },
      },
      { steps: [{ tool: 'layer' }] }
    );
    expect(r.structuredContent?.error_class).toBe('ps_general_error');
  });

  it('classes a step the overall ceiling stopped as a timeout', async () => {
    let clock = 0;
    const r = await runSteps(
      {
        ...failing({}),
        now: () => clock,
        invoke: async (): Promise<ToolResult> => {
          clock += 300_001;
          return { content: [{ type: 'text', text: 'done' }] };
        },
      },
      { steps: [{ tool: 'layer' }, { tool: 'layer' }] }
    );
    expect(r.structuredContent?.error_class).toBe('timeout');
  });

  it('names one class for several failures that share it', async () => {
    const same = { text: 'no', code: 'bad_input' };
    const sc = await run({ text: same, fill: same }, ['text', 'fill']);
    expect(sc.error_class).toBe('bad_input');
  });

  it('names no class when failures differ, so a real one is not hidden behind a refusal', async () => {
    const sc = await run(
      { text: { text: 'no', code: 'bad_input' }, fill: { text: 'General Photoshop error' } },
      ['text', 'fill']
    );
    expect(sc).not.toHaveProperty('error_class');
  });

  it('names no class when nothing failed', async () => {
    expect(await run({}, ['layer'])).not.toHaveProperty('error_class');
  });

  const sequenceResult = (rolled: boolean, extra: Record<string, unknown>) => ({
    ...failing({}),
    invoke: async (): Promise<ToolResult> => ({
      content: [{ type: 'text', text: 'Sequence stopped at step 2 (text) after a failure' }],
      isError: true,
      structuredContent: {
        rolled_back: rolled,
        cap_exceeded: false,
        failed_step: { index: 1, tool: 'text' },
        ...extra,
      },
    }),
  });
  const refusal: ToolResult = {
    content: [{ type: 'text', text: 'no' }],
    isError: true,
    structuredContent: { code: 'unsupported_field' },
  };
  const rollback = { steps: [{ tool: 'layer' }, { tool: 'text' }], on_error: 'rollback' };

  it.each([
    ['summary', { steps: [{ index: 1, tool: 'text' }], final: refusal }],
    ['full', { steps: [{ index: 1, tool: 'text', result: refusal }] }],
  ])("names the failed step's class after a rollback (return=%s)", async (_mode, extra) => {
    const r = await runSteps(sequenceResult(true, extra), rollback);
    expect(r.structuredContent?.error_class).toBe('unsupported_field');
  });

  it('leaves the message to class a rollback that did not complete', async () => {
    const r = await runSteps(sequenceResult(false, { final: refusal }), rollback);
    expect(r.structuredContent).not.toHaveProperty('error_class');
  });
});

describe('run_steps with replace_last', () => {
  const edit = { tool: 'add_adjustment', args: { type: 'exposure', exposure: 1 } };

  it.each([true, 'yes', 'maybe'])(
    'rollback refuses replace_last=%s in any step before anything runs',
    async (replace_last) => {
      const { d, calls } = deps([], ['photoshop']);
      const steps = [edit, { tool: 'add_adjustment', args: { ...edit.args, replace_last } }];
      await expect(runSteps(d, { steps, on_error: 'rollback' })).rejects.toThrow(
        /^step 2: rollback can't undo replace_last/
      );
      expect(calls).toEqual([]);
    }
  );

  it('rollback takes a step whose replace_last says no', async () => {
    const { d, calls } = deps([], ['photoshop']);
    const steps = [{ ...edit, args: { ...edit.args, replace_last: false } }];
    await runSteps(d, { steps, on_error: 'rollback' });
    expect(calls.map((c) => c.tool)).toEqual(['ps_sequence']);
  });

  it('carries what each step said of its target and of the last edit', async () => {
    const { d } = deps();
    const told = {
      target: { on: 'dog' },
      replaced: false,
      last_edit: 'kept',
      checkpoint_id: 'cp-1',
      note: 'The photo is as it was.',
    };
    const answers: ToolResult[] = [
      {
        content: [{ type: 'text', text: 'first' }],
        structuredContent: { ...told, layer: 'Photo' },
        isError: true,
      },
      { content: [{ type: 'text', text: 'second' }], structuredContent: { layer: 'Photo' } },
      { content: [{ type: 'text', text: 'third' }], structuredContent: { replaced: true } },
    ];
    d.invoke = async () => answers.shift()!;
    const r = await runSteps(d, { steps: [edit, edit, edit], on_error: 'continue' });
    const [first, second, third] = (r.structuredContent as { steps: Record<string, unknown>[] })
      .steps;
    expect(first!.told).toEqual(told);
    expect(second).not.toHaveProperty('told');
    expect(third!.told).toEqual({ replaced: true });
    expect((r.content[0] as { text: string }).text).toContain(
      'FAILED 1. add_adjustment: first The photo is as it was.'
    );
  });
});
