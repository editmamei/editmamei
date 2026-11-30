import { describe, expect, it } from 'vitest';
import { importPlan } from '../src/lib/mindset-file';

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
