import { describe, it, expect } from 'vitest';
import { missingCoreAllowed } from './core-binary-guard-lib.ts';

describe('missingCoreAllowed', () => {
  it('is off by default', () => {
    expect(missingCoreAllowed({})).toBe(false);
  });

  it('honours the opt-out on a contributor machine', () => {
    expect(missingCoreAllowed({ EDITMAMEI_ALLOW_MISSING_CORE: '1' })).toBe(true);
  });

  it('ignores the opt-out under CI, so a runner without the binary fails', () => {
    expect(missingCoreAllowed({ EDITMAMEI_ALLOW_MISSING_CORE: '1', CI: 'true' })).toBe(false);
  });

  it.skip('accepts only the exact value 1', () => {
    expect(missingCoreAllowed({ EDITMAMEI_ALLOW_MISSING_CORE: 'true' })).toBe(false);
  });
});
