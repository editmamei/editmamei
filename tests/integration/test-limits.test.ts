/**
 * The time limits in vitest.config.ts. A shared runner can stall for several seconds, in a hook as
 * well as in a test, so on CI both get the longer limit.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

/** The limits vitest.config.ts sets with CI in the environment, or without it. */
async function limits(ci: string) {
  vi.resetModules();
  vi.stubEnv('CI', ci);
  const { default: config } = await import('../../vitest.config.ts');
  return { test: config.test?.testTimeout, hook: config.test?.hookTimeout };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('time limits of tests and hooks', () => {
  it('gives a hook on CI as long as a test', async () => {
    expect(await limits('true')).toEqual({ test: 30_000, hook: 30_000 });
  });

  it('keeps the shorter limit for both on a PC', async () => {
    expect(await limits('')).toEqual({ test: 10_000, hook: 10_000 });
  });
});
