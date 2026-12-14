/**
 * run_steps has no deadline of its own, as ps_sequence has none: a nested call's deadline is
 * capped at the outer call's remaining time, so a finite run_steps budget would become the
 * ceiling on every step. Each step keeps its own budget; runSteps stops starting steps after
 * SEQUENCE_OVERALL_TIMEOUT_MS (tested in steps.test.ts).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createVerbsModule } from '@editmamei/verbs/module.ts';
import type { ToolDefinition } from '@editmamei/core/tool-registry.ts';
import type { HostApi } from '@editmamei/kernel/host-api.ts';
import {
  DEFAULT_SCRIPT_TIMEOUT_MS,
  getToolTimeoutMs,
} from '@editmamei/utils/operation-timeouts.ts';
import { budgetContextFor, runWithToolBudget } from '@editmamei/utils/tool-budget-context.ts';

function registeredRunSteps(): ToolDefinition {
  const registered = new Map<string, ToolDefinition>();
  const h = {
    abi: 3,
    registerTools: (defs: ToolDefinition[]) => {
      for (const d of defs) registered.set(d.tool.name, d);
    },
    invokeTool: async () => ({ content: [] }),
    executeScript: async () => undefined,
    hasTool: () => true,
  } as unknown as HostApi;
  createVerbsModule({ spec: () => undefined }).register(h);
  const def = registered.get('run_steps');
  if (!def) throw new Error('run_steps was not registered');
  return def;
}

describe('run_steps budget', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('declares no deadline of its own, so its dispatch budget is non-finite', () => {
    const def = registeredRunSteps();
    expect(def.budgetMs).toBe(Number.POSITIVE_INFINITY);
    expect(Number.isFinite(getToolTimeoutMs('run_steps', def.budgetMs))).toBe(false);
  });

  it('stays non-finite when the script timeout is scaled', async () => {
    vi.stubEnv('EDITMAMEI_SCRIPT_TIMEOUT_MS', String(DEFAULT_SCRIPT_TIMEOUT_MS * 3));
    vi.resetModules();
    const t = await import('@editmamei/utils/operation-timeouts.ts');
    expect(t.SCRIPT_TIMEOUT_SCALE).toBe(3);
    expect(t.getToolTimeoutMs('run_steps', Number.POSITIVE_INFINITY)).toBe(
      Number.POSITIVE_INFINITY
    );
  });

  it('leaves a late step its own full budget', async () => {
    const def = registeredRunSteps();
    const start = 1_000_000;
    const outer = budgetContextFor('run_steps', getToolTimeoutMs('run_steps', def.budgetMs), start);
    await runWithToolBudget(outer, async () => {
      // 40 s into the list, past the old 30 s default that used to be the whole list's budget.
      const later = start + 40_000;
      const step = budgetContextFor('text', 60_000, later);
      expect(step.deadline).toBe(later + 60_000);
    });
  });
});
