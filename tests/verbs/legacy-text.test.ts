/**
 * A module's result text written for the tools surface names old tools; on the verbs surface
 * those names are refused, so the verb result names the verb instead.
 */
import { describe, expect, it } from 'vitest';
import { envelope } from '@editmamei/verbs/engine.ts';
import { rewriteLegacyNames } from '@editmamei/verbs/legacy.ts';

describe('old names in result text', () => {
  it('names the verb for every refused old name, and leaves callable names alone', () => {
    expect(rewriteLegacyNames('Then call ps_plan_edit with `image` and `mindset`.')).toBe(
      'Then call plan_edit with `image` and `mindset`.'
    );
    expect(rewriteLegacyNames('ps_my_mindset op=build starts one; gimp_open_document opens.')).toBe(
      'my_mindset op=build starts one; open_photo opens.'
    );
    // An escape hatch stays callable, so it keeps its name; so do look-alike words. A renamed
    // tool's old name becomes the new one.
    expect(
      rewriteLegacyNames(
        'list_folder lists; ps_execute_script runs it; xps_plan_edit_y is not a tool.'
      )
    ).toBe('list_folder lists; execute_script runs it; xps_plan_edit_y is not a tool.');
  });

  it('the verb envelope rewrites text content only', () => {
    const r = envelope(
      {
        content: [
          { type: 'text', text: 'Next: ps_plan_edit.' },
          { type: 'image', data: 'ps_plan_edit', mimeType: 'image/png' },
        ],
        structuredContent: { next_tool: 'ps_plan_edit' },
      },
      'photoshop',
      { editor: 'photoshop', id: '7' },
      'the document is open there'
    );
    expect(r.content?.[1]).toEqual({ type: 'text', text: 'Next: plan_edit.' });
    expect(r.content?.[2]).toMatchObject({ type: 'image', data: 'ps_plan_edit' });
    expect(r.structuredContent).toMatchObject({ next_tool: 'ps_plan_edit' });
  });
});
