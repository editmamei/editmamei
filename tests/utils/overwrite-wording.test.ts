import { describe, expect, it } from 'vitest';
import { checkOutputPath, OVERWRITE_HINT } from '@editmamei/utils/local-path.ts';
import { refuseExistingGimpFile } from '@editmamei/utils/tool-helpers.ts';

/**
 * The refusal to replace an existing file tells the model what to do next. Photoshop and GIMP must say the same thing:
 * pick a new name, or overwrite only when the user asked. A message that just says "pass overwrite: true" teaches the
 * model to overwrite without asking.
 */
describe('overwrite refusal wording', () => {
  const exists = () => true;

  function message(fn: () => unknown): string {
    try {
      fn();
    } catch (e) {
      return (e as Error).message;
    }
    throw new Error('expected a refusal');
  }

  it('asks for a new name, or overwrite only when the user asked', () => {
    expect(OVERWRITE_HINT).toBe(
      'Choose a new name, or pass overwrite: true only if the user asked to replace that file.'
    );
  });

  it('ends the same way for Photoshop and GIMP', () => {
    const ps = message(() =>
      checkOutputPath('output_path', '/out/final.jpg', {
        extensions: ['.jpg'],
        platform: 'linux',
        exists,
      })
    );
    const gimp = message(() => refuseExistingGimpFile('/out/final.xcf', undefined, exists));
    expect(ps.endsWith(OVERWRITE_HINT)).toBe(true);
    // GimpError puts its code first.
    expect(gimp).toBe(`invalid_argument: "/out/final.xcf" already exists. ${OVERWRITE_HINT}`);
  });

  it('never tells the model to overwrite on its own', () => {
    const gimp = message(() => refuseExistingGimpFile('/out/final.xcf', false, exists));
    expect(gimp).not.toMatch(/pass overwrite: true to replace it/);
    expect(() => refuseExistingGimpFile('/out/final.xcf', true, exists)).not.toThrow();
  });
});
