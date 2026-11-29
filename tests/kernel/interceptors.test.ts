import { describe, it, expect } from 'vitest';
import { Kernel } from '@editmamei/kernel/kernel.ts';
import { KERNEL_ABI, type HostApi } from '@editmamei/kernel/host-api.ts';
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

describe('HostApi.interceptTools', () => {
  it('wraps only tools it applies to', async () => {
    const { kernel, host } = setup([
      textTool('ps_a', async () => okResult('a')),
      textTool('ps_b', async () => okResult('b')),
    ]);
    const log: string[] = [];
    host.interceptTools!({ ...tagged('i', log), applies: (n) => n === 'ps_a' });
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
    host.interceptTools!({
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
    host.interceptTools!(tagged('first', log));
    host.interceptTools!(tagged('second', log));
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
    host.interceptTools!({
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
    host.interceptTools!({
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
    host.interceptTools!({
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
    host.interceptTools!({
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
    host.interceptTools!(tagged('i', []));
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
    host.interceptTools!({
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
});
