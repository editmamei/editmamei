/**
 * The verb envelope names the document once, in `document`, whatever the editor's own tool said.
 */
import { describe, expect, it } from 'vitest';
import { envelope } from '@editmamei/verbs/engine.ts';

const gimpDoc = { editor: 'gimp' as const, id: '12' };

describe('the verb envelope', () => {
  it('drops an editor’s bare id that names the same document', () => {
    const r = envelope(
      { content: [], structuredContent: { image: 12, width: 800, height: 600 } },
      'gimp',
      gimpDoc,
      'you asked for it'
    );
    expect(r.structuredContent).toMatchObject({ document: 'gimp:12', width: 800 });
    expect(r.structuredContent).not.toHaveProperty('image');
  });

  it('keeps an id that names a different image', () => {
    const r = envelope(
      { content: [], structuredContent: { image: 13 } },
      'gimp',
      gimpDoc,
      'the document is open there'
    );
    expect(r.structuredContent).toMatchObject({ image: 13, document: 'gimp:12' });
  });

  it('reports a close as true, as Photoshop does', () => {
    const gimp = envelope(
      { content: [], structuredContent: { closed: 12 } },
      'gimp',
      gimpDoc,
      'the document is open there'
    );
    expect(gimp.structuredContent).toMatchObject({ closed: true, document: 'gimp:12' });
    const ps = envelope(
      { content: [], structuredContent: { closed: true } },
      'photoshop',
      { editor: 'photoshop', id: '7' },
      'the document is open there'
    );
    expect(ps.structuredContent).toMatchObject({ closed: true, document: 'ps:7' });
  });

  it('leaves a result with no document as it was', () => {
    const r = envelope(
      { content: [], structuredContent: { image: 12, closed: 12 } },
      'gimp',
      undefined,
      'your default editor'
    );
    expect(r.structuredContent).toMatchObject({ image: 12, closed: 12 });
  });
});
