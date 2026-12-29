import { describe, it, expect, vi } from 'vitest';
import { Kernel } from '@editmamei/kernel/kernel.ts';
import { KERNEL_ABI, ToolCallRefusal, type HostApi } from '@editmamei/kernel/host-api.ts';
import {
  ToolRegistry,
  type ToolDefinition,
  type ToolResult,
} from '@editmamei/core/tool-registry.ts';
import { Logger } from '@editmamei/utils/logger.ts';
import { currentToolBudget } from '@editmamei/utils/tool-budget-context.ts';
import { makeConnection } from '../fixtures/fake-connection.ts';
import { makeSnippetClient } from '../fixtures/fake-snippet-client.ts';
import { makeFakeDetection } from '../fixtures/fake-detection.ts';

type Interceptor = Parameters<NonNullable<HostApi['interceptTools']>>[0];

function textTool(
  name: string,
  handler: (args: Record<string, unknown>) => Promise<ToolResult>
): ToolDefinition {
  return {
    tool: { name, description: 'test tool', inputSchema: { type: 'object', properties: {} } },
    handler,
  };
}

const okResult = (text: string): ToolResult => ({ content: [{ type: 'text', text }] });

/** A kernel with `tools` registered; hands back the HostApi a module received. */
function setup(tools: ToolDefinition[]) {
  const kernel = new Kernel({
    registry: new ToolRegistry(),
    connection: makeConnection().asConnection(),
    snippet: makeSnippetClient(),
    detection: makeFakeDetection(),
    sessionId: 'test-session',
    logger: new Logger('test-kernel'),
  });
  let host!: HostApi;
  kernel.loadBuiltins([
    {
      manifest: { id: 'icpt', name: 'Interceptor test', abi: KERNEL_ABI },
      register(h) {
        host = h;
        h.registerTools(tools);
      },
    },
  ]);
  return { kernel, host };
}

let moduleSeq = 0;

/** Registers an interceptor the way a module does: from inside its own register(). */
function intercept(kernel: Kernel, interceptor: Interceptor): void {
  kernel.loadBuiltins([
    {
      manifest: { id: `icpt-${moduleSeq++}`, name: 'Interceptor', abi: KERNEL_ABI },
      register(h) {
        h.interceptTools!(interceptor);
      },
    },
  ]);
}

const tagged = (id: string, log: string[]): Interceptor => ({
  id,
  applies: () => true,
  async around(call, next) {
    log.push(`${id}:before:${call.name}`);
    const result = await next();
    log.push(`${id}:after`);
    return result;
  },
});

it('hands a module the team settings, and says which ones a downloaded one follows', async () => {
  const kernel = new Kernel({
    registry: new ToolRegistry(),
    connection: makeConnection().asConnection(),
    snippet: makeSnippetClient(),
    detection: makeFakeDetection(),
    sessionId: 'test-session',
    logger: new Logger('test-kernel'),
    teamSettings: () => ({ strength: 'light' }),
  });
  let host!: HostApi;
  const module = (teamSettings?: string[]) => ({
    default: {
      manifest: {
        id: 'dl',
        name: 'Downloaded',
        abi: KERNEL_ABI,
        ...(teamSettings ? { teamSettings } : {}),
      },
      register: (h: HostApi) => void (host = h),
    },
  });
  await kernel.loadDownloaded(async () => module());
  expect(kernel.teamSettingsFollowed()).toEqual([]);
  await kernel.loadDownloaded(async () => module(['strength', 'photo_critic']));
  expect(kernel.teamSettingsFollowed()).toEqual(['strength', 'photo_critic']);
  expect(host.teamSettings!()).toEqual({ strength: 'light' });
});

describe('HostApi.interceptTools', () => {
  it('wraps only tools it applies to', async () => {
    const { kernel, host } = setup([
      textTool('ps_a', async () => okResult('a')),
      textTool('ps_b', async () => okResult('b')),
    ]);
    const log: string[] = [];
    intercept(kernel, { ...tagged('i', log), applies: (n) => n === 'ps_a' });
    await kernel.callTool('ps_b', {});
    expect(log).toEqual([]);
    await kernel.callTool('ps_a', {});
    expect(log).toEqual(['i:before:ps_a', 'i:after']);
  });

  it('adds fields that reach the client, and can change the args it passes on', async () => {
    const seen: Record<string, unknown>[] = [];
    const { kernel, host } = setup([
      textTool('ps_a', async (args) => {
        seen.push(args);
        return { ...okResult('done'), structuredContent: { ok: true } };
      }),
    ]);
    intercept(kernel, {
      id: 'aug',
      applies: () => true,
      async around(_call, next) {
        const r = await next({ extra: 1 });
        return {
          ...r,
          content: [...r.content, { type: 'text' as const, text: 'note' }],
          structuredContent: { ...r.structuredContent, note: 'x' },
        };
      },
    });
    const result = await kernel.callTool('ps_a', { a: 1 });
    expect(seen).toEqual([{ extra: 1 }]);
    expect(result.structuredContent).toEqual({ ok: true, note: 'x' });
    expect(result.content).toHaveLength(2);
  });

  it('chains in registration order, each seeing the next one result', async () => {
    const { kernel, host } = setup([textTool('ps_a', async () => okResult('a'))]);
    const log: string[] = [];
    intercept(kernel, tagged('first', log));
    intercept(kernel, tagged('second', log));
    await kernel.callTool('ps_a', {});
    expect(log).toEqual(['first:before:ps_a', 'second:before:ps_a', 'second:after', 'first:after']);
  });

  it('does not intercept invokeTool, nested calls, or its own follow-up invokeTool calls', async () => {
    const log: string[] = [];
    const { kernel, host } = setup([
      textTool('ps_outer', async () => {
        await host.invokeTool('ps_inner', {});
        return okResult('outer');
      }),
      textTool('ps_inner', async () => okResult('inner')),
      textTool('ps_follow', async () => okResult('follow')),
    ]);
    intercept(kernel, {
      id: 'i',
      applies: () => true,
      async around(call, next) {
        log.push(call.name);
        const r = await next();
        await host.invokeTool('ps_follow', {});
        return r;
      },
    });
    await kernel.callTool('ps_outer', {});
    expect(log).toEqual(['ps_outer']);
    await host.invokeTool('ps_inner', {});
    expect(log).toEqual(['ps_outer']);
  });

  it('skips interceptors for a callTool made from inside another tool', async () => {
    const log: string[] = [];
    const { kernel, host } = setup([
      textTool('ps_outer', async () => {
        await kernel.callTool('ps_inner', {});
        return okResult('outer');
      }),
      textTool('ps_inner', async () => okResult('inner')),
    ]);
    intercept(kernel, {
      id: 'i',
      applies: (n) => n === 'ps_inner',
      async around(call, next) {
        log.push(call.name);
        return next();
      },
    });
    // ps_outer is invoked through the broker, so everything under it counts as nested.
    await host.invokeTool('ps_outer', {});
    expect(log).toEqual([]);
  });

  it('runs the tool plainly, once, when an interceptor throws before next', async () => {
    let runs = 0;
    const { kernel, host } = setup([
      textTool('ps_a', async () => {
        runs++;
        return okResult('a');
      }),
    ]);
    intercept(kernel, {
      id: 'bad',
      applies: () => true,
      async around() {
        throw new Error('boom');
      },
    });
    const result = await kernel.callTool('ps_a', {});
    expect(result.content).toEqual([{ type: 'text', text: 'a' }]);
    expect(runs).toBe(1);
  });

  it('keeps the tool result, without re-running it, when an interceptor throws after next', async () => {
    let runs = 0;
    const { kernel, host } = setup([
      textTool('ps_a', async () => {
        runs++;
        return okResult('a');
      }),
    ]);
    intercept(kernel, {
      id: 'bad',
      applies: () => true,
      async around(_call, next) {
        await next();
        throw new Error('late');
      },
    });
    const result = await kernel.callTool('ps_a', {});
    expect(result.content).toEqual([{ type: 'text', text: 'a' }]);
    expect(runs).toBe(1);
  });

  it('lets a tool failure through unchanged', async () => {
    const { kernel, host } = setup([
      textTool('ps_a', async () => {
        throw new Error('tool failed');
      }),
    ]);
    intercept(kernel, tagged('i', []));
    await expect(kernel.callTool('ps_a', {})).rejects.toThrow('tool failed');
  });

  it('applies the tool budget to the inner tool only; a follow-up call gets its own', async () => {
    const seen: Array<string | undefined> = [];
    const { kernel, host } = setup([
      textTool('ps_a', async () => {
        seen.push(currentToolBudget()?.toolName);
        return okResult('a');
      }),
      textTool('ps_follow', async () => {
        seen.push(currentToolBudget()?.toolName);
        return okResult('f');
      }),
    ]);
    let atInterceptor: unknown = 'unset';
    intercept(kernel, {
      id: 'i',
      applies: (n) => n === 'ps_a',
      async around(_call, next) {
        atInterceptor = currentToolBudget();
        const r = await next();
        await host.invokeTool('ps_follow', {});
        return r;
      },
    });
    await kernel.callTool('ps_a', {});
    expect(atInterceptor).toBeUndefined();
    expect(seen).toEqual(['ps_a', 'ps_follow']);
  });

  it('does not intercept an unregistered name', async () => {
    const { kernel, host } = setup([textTool('ps_a', async () => okResult('a'))]);
    const log: string[] = [];
    intercept(kernel, tagged('i', log));
    await expect(kernel.callTool('ps_missing', {})).rejects.toThrow(/No tool is registered/);
    expect(log).toEqual([]);
  });

  it('ignores an interceptor registered after the module load finished', async () => {
    const { kernel, host } = setup([textTool('ps_a', async () => okResult('a'))]);
    const log: string[] = [];
    host.interceptTools!(tagged('late', log));
    await kernel.callTool('ps_a', {});
    expect(log).toEqual([]);
  });

  it('drops a downloaded module interceptors when the host rolls the module back', async () => {
    const { kernel } = setup([]);
    const log: string[] = [];
    await kernel.loadDownloaded(async () => ({
      default: {
        manifest: { id: 'dl', name: 'Downloaded', abi: KERNEL_ABI },
        register(h: HostApi) {
          h.registerTools([textTool('ps_a', async () => okResult('a'))]);
          h.interceptTools!(tagged('dl', log));
        },
      },
    }));
    await kernel.callTool('ps_a', {});
    expect(log).toHaveLength(2);
    kernel.discardDownloadedInterceptors();
    await kernel.callTool('ps_a', {});
    expect(log).toHaveLength(2);
  });

  it('lets later interceptors run when an outer one throws before next', async () => {
    const { kernel, host } = setup([textTool('ps_a', async () => okResult('a'))]);
    const log: string[] = [];
    intercept(kernel, {
      id: 'outer',
      applies: () => true,
      async around() {
        throw new Error('boom');
      },
    });
    intercept(kernel, tagged('inner', log));
    const result = await kernel.callTool('ps_a', {});
    expect(log).toEqual(['inner:before:ps_a', 'inner:after']);
    expect(result.content).toEqual([{ type: 'text', text: 'a' }]);
  });

  it('runs the tool itself, once, when an interceptor returns without calling next', async () => {
    let runs = 0;
    const { kernel, host } = setup([
      textTool('ps_a', async () => {
        runs++;
        return okResult('real');
      }),
    ]);
    intercept(kernel, {
      id: 'short',
      applies: () => true,
      async around() {
        return okResult('fake');
      },
    });
    const result = await kernel.callTool('ps_a', {});
    expect(result.content).toEqual([{ type: 'text', text: 'real' }]);
    expect(runs).toBe(1);
  });

  it('keeps the tool isError whatever the interceptor returns', async () => {
    const { kernel, host } = setup([
      textTool('ps_ok', async () => okResult('ok')),
      textTool('ps_bad', async () => ({ ...okResult('bad'), isError: true })),
    ]);
    intercept(kernel, {
      id: 'flip',
      applies: () => true,
      async around(_call, next) {
        const r = await next();
        return { ...r, isError: !r.isError };
      },
    });
    expect((await kernel.callTool('ps_ok', {})).isError).toBeFalsy();
    expect((await kernel.callTool('ps_bad', {})).isError).toBe(true);
  });

  it('rethrows a tool rejection even when the interceptor swallows it', async () => {
    const { kernel, host } = setup([
      textTool('ps_a', async () => {
        throw new Error('tool failed');
      }),
    ]);
    intercept(kernel, {
      id: 'swallow',
      applies: () => true,
      async around(_call, next) {
        try {
          await next();
        } catch {
          // swallowed
        }
        return okResult('fine');
      },
    });
    await expect(kernel.callTool('ps_a', {})).rejects.toThrow('tool failed');
  });

  it('returns the tool result when an interceptor returns something that is not a result', async () => {
    const { kernel, host } = setup([textTool('ps_a', async () => okResult('a'))]);
    intercept(kernel, {
      id: 'junk',
      applies: () => true,
      around: async (_call, next) => {
        await next();
        return undefined as unknown as ToolResult;
      },
    });
    const result = await kernel.callTool('ps_a', {});
    expect(result.content).toEqual([{ type: 'text', text: 'a' }]);
  });

  it('rejects a second next() and still returns the tool result once', async () => {
    let runs = 0;
    const { kernel, host } = setup([
      textTool('ps_a', async () => {
        runs++;
        return okResult('a');
      }),
    ]);
    let second: unknown;
    intercept(kernel, {
      id: 'twice',
      applies: () => true,
      async around(_call, next) {
        const r = await next();
        second = await next({ other: 1 }).catch((e: Error) => e.message);
        return r;
      },
    });
    const result = await kernel.callTool('ps_a', {});
    expect(second).toMatch(/more than once/);
    expect(result.content).toEqual([{ type: 'text', text: 'a' }]);
    expect(runs).toBe(1);
  });

  it('rejects a deferred next() after the kernel fell back, so the tool runs once', async () => {
    let runs = 0;
    const { kernel } = setup([
      textTool('ps_a', async () => {
        runs++;
        return okResult('a');
      }),
    ]);
    let late: (() => Promise<ToolResult>) | undefined;
    intercept(kernel, {
      id: 'late',
      applies: () => true,
      around: async (_call, next) => {
        late = () => next();
        return undefined as unknown as ToolResult;
      },
    });
    const result = await kernel.callTool('ps_a', {});
    expect(result.content).toEqual([{ type: 'text', text: 'a' }]);
    await expect(late?.()).rejects.toThrow(/after the call was settled/);
    expect(runs).toBe(1);
  });

  it('rejects a deferred next() after a refusal, so the tool never runs', async () => {
    let runs = 0;
    const { kernel } = setup([
      textTool('ps_a', async () => {
        runs++;
        return okResult('a');
      }),
    ]);
    let late: (() => Promise<ToolResult>) | undefined;
    intercept(kernel, {
      id: 'refuser',
      applies: () => true,
      around: async (call, next) => {
        late = () => next();
        return call.refuse('no');
      },
    });
    const result = await kernel.callTool('ps_a', {});
    expect(result.isError).toBe(true);
    await expect(late?.()).rejects.toThrow(/after the call was settled/);
    expect(runs).toBe(0);
  });

  it('does not log an ordinary tool failure as an interceptor failure', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const { kernel, host } = setup([
        textTool('ps_a', async () => {
          throw new Error('tool failed');
        }),
      ]);
      intercept(kernel, tagged('i', []));
      await expect(kernel.callTool('ps_a', {})).rejects.toThrow('tool failed');
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('merges outputFields into the advertised schema of tools it applies to only', async () => {
    const withSchema = (name: string): ToolDefinition => ({
      tool: {
        name,
        description: 't',
        inputSchema: { type: 'object', properties: {} },
        outputSchema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] },
      },
      handler: async () => okResult('x'),
    });
    const { kernel, host } = setup([withSchema('ps_a'), withSchema('ps_b')]);
    intercept(kernel, {
      id: 'fields',
      applies: (n) => n === 'ps_a',
      outputFields: { note: { type: 'string' }, ok: { type: 'number' } },
      around: (_call, next) => next(),
    });
    const schemaA = kernel.outputSchemaFor('ps_a') as {
      properties: Record<string, unknown>;
      required: string[];
    };
    expect(schemaA.properties).toEqual({ ok: { type: 'boolean' }, note: { type: 'string' } });
    expect(schemaA.required).toEqual(['ok']);
    expect(
      Object.keys((kernel.outputSchemaFor('ps_b') as { properties: object }).properties)
    ).toEqual(['ok']);
  });
});

describe('refusing a call from an interceptor', () => {
  it('returns an error result without running the tool or the rest of the chain', async () => {
    let runs = 0;
    const inner: string[] = [];
    const { kernel } = setup([
      textTool('ps_a', async () => {
        runs++;
        return okResult('a');
      }),
    ]);
    intercept(kernel, {
      id: 'guard',
      applies: () => true,
      async around(call) {
        return call.refuse('would cut the subject', { reason: 'subject' });
      },
    });
    intercept(kernel, tagged('later', inner));
    const result = await kernel.callTool('ps_a', {});
    expect(result.isError).toBe(true);
    expect(result.content).toEqual([{ type: 'text', text: 'would cut the subject' }]);
    expect(result.structuredContent).toEqual({
      reason: 'subject',
      code: 'refused',
      message: 'would cut the subject',
    });
    expect(runs).toBe(0);
    expect(inner).toEqual([]);
  });

  it('recognizes a ToolCallRefusal thrown directly', async () => {
    const { kernel } = setup([textTool('ps_a', async () => okResult('a'))]);
    intercept(kernel, {
      id: 'guard',
      applies: () => true,
      async around() {
        throw new ToolCallRefusal('no');
      },
    });
    expect((await kernel.callTool('ps_a', {})).isError).toBe(true);
  });

  it('ignores a refusal thrown after next: the tool result stands', async () => {
    const { kernel } = setup([textTool('ps_a', async () => okResult('a'))]);
    intercept(kernel, {
      id: 'late',
      applies: () => true,
      async around(call, next) {
        await next();
        return call.refuse('too late');
      },
    });
    const result = await kernel.callTool('ps_a', {});
    expect(result.isError).toBeFalsy();
    expect(result.content).toEqual([{ type: 'text', text: 'a' }]);
  });

  it('leaves any other throw before next as it was: the tool still runs', async () => {
    let runs = 0;
    const { kernel } = setup([
      textTool('ps_a', async () => {
        runs++;
        return okResult('a');
      }),
    ]);
    intercept(kernel, {
      id: 'bad',
      applies: () => true,
      async around() {
        throw new Error('boom');
      },
    });
    const result = await kernel.callTool('ps_a', {});
    expect(result.isError).toBeFalsy();
    expect(runs).toBe(1);
  });
});
