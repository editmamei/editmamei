import { describe, expect, it } from 'vitest';
import { exportMindsetFile, importDecision, importPlan } from '../src/lib/mindset-file';

describe('importPlan', () => {
  it('turns a spec into op=save arguments', () => {
    const plan = importPlan(
      JSON.stringify({
        slug: 'street-light',
        from: 'documentarian',
        frame: 'retoucher',
        styles: ['a', 'b'],
        creed: 'Keep it honest.',
        is_default: true,
        extra: 'dropped'
      })
    );
    expect(plan).toEqual({
      slug: 'street-light',
      args: {
        op: 'save',
        name: 'street-light',
        from: 'documentarian',
        frame: 'retoucher',
        styles: ['a', 'b'],
        creed: 'Keep it honest.'
      }
    });
  });
  it('builds from scratch when "from" is null, and never carries the default mark', () => {
    const plan = importPlan('{"slug":"mine","from":null,"eye":"retoucher","is_default":true}');
    expect(plan).toEqual({ slug: 'mine', args: { op: 'save', name: 'mine', eye: 'retoucher' } });
  });
  it('refuses what is not a usable spec', () => {
    for (const bad of ['not json', '[]', 'null', '5', '{}', '{"slug":5}', '{"slug":"Bad Name"}', '{"slug":"-x"}']) {
      expect('problem' in importPlan(bad), bad).toBe(true);
    }
  });
});

describe('importDecision', () => {
  const mine = [{ slug: 'a' }, { slug: 'b' }];
  it('asks before replacing a mindset with the same name, even at the limit', () => {
    expect(importDecision('a', mine, 2)).toBe('ask');
  });
  it('refuses a new name at the limit, and saves one under it', () => {
    expect(importDecision('c', mine, 2)).toBe('full');
    expect(importDecision('c', mine, 3)).toBe('save');
    expect(importDecision('c', [], 10)).toBe('save');
  });
});

describe('exportMindsetFile', () => {
  it('says so in a sentence when the engine returned no spec', async () => {
    for (const bad of [undefined, null, 'x', []]) {
      await expect(exportMindsetFile('a', bad)).rejects.toThrow(/did not return that mindset/);
    }
  });
});
