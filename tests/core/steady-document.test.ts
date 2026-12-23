import { describe, expect, it } from 'vitest';
import { PhotoshopAPIFactory } from '@editmamei/api/photoshop-api.ts';
import { decodeScriptResult } from '@editmamei/platform/script-result.ts';
import { apart, DOCUMENT_GONE, steadily } from '@editmamei/core/steady-document.ts';
import { makeConnection } from '../fixtures/fake-connection.ts';

/** Just enough of Photoshop to run the wrapped scripts: documents, and which one is active. */
function photoshop(ids: number[]) {
  const documents = ids.map((id) => ({ id, edits: 0 }));
  const app = {
    documents,
    active: documents[0] as (typeof documents)[number] | undefined,
    preferences: {},
    get activeDocument() {
      if (!this.active) throw new Error('no document');
      return this.active;
    },
    set activeDocument(d) {
      this.active = d;
    },
  };
  const run = (script: string): unknown => {
    const body = `return (${script.trim().replace(/;$/, '')})`;
    const f = new Function('app', '$', 'Units', 'TypeUnits', 'DialogModes', 'LayerKind', body);
    return decodeScriptResult(String(f(app, {}, {}, {}, {}, {})));
  };
  return { app, run };
}

async function api(run: (script: string) => unknown) {
  const conn = makeConnection({ resultFor: run });
  return new PhotoshopAPIFactory(conn.asConnection()).createAPI();
}

const EDIT = 'app.activeDocument.edits++; return app.activeDocument.id;';

describe('a call that is several scripts', () => {
  it('stays on its document when another one is made active in between', async () => {
    const { app, run } = photoshop([1, 2]);
    const ps = await api(run);
    await steadily(async () => {
      await ps.executeScript('app.activeDocument = app.documents[0]; return 1;');
      app.active = app.documents[1];
      expect(await ps.executeScript(EDIT)).toBe(1);
      app.active = app.documents[1];
      expect(await ps.executeScript(EDIT)).toBe(1);
    });
    expect(app.documents.map((d) => d.edits)).toEqual([2, 0]);
  });

  it('follows its own scripts to another document, a failed one too', async () => {
    const { app, run } = photoshop([1, 2]);
    const ps = await api(run);
    await steadily(async () => {
      await ps.executeScript('return 1;');
      await ps.executeScript('app.activeDocument = app.documents[1]; return 1;');
      expect(await ps.executeScript(EDIT)).toBe(2);
      await expect(
        ps.executeScript('app.activeDocument = app.documents[0]; throw new Error("no");')
      ).rejects.toThrow('no');
      expect(await ps.executeScript(EDIT)).toBe(1);
    });
    expect(app.documents.map((d) => d.edits)).toEqual([1, 1]);
  });

  it('does nothing more once its document is closed', async () => {
    const { app, run } = photoshop([1, 2]);
    const ps = await api(run);
    await steadily(async () => {
      await ps.executeScript('return 1;');
      app.documents.shift();
      app.active = app.documents[0];
      await expect(ps.executeScript(EDIT)).rejects.toThrow(DOCUMENT_GONE);
    });
    expect(app.documents[0].edits).toBe(0);
  });

  it('leaves the other documents alone after that, whatever it still tries', async () => {
    const { app, run } = photoshop([1, 2]);
    const ps = await api(run);
    await steadily(async () => {
      await ps.executeScript('return 1;');
      app.documents.shift();
      app.active = app.documents[0];
      for (let n = 0; n < 3; n++)
        await expect(ps.executeScript(EDIT)).rejects.toThrow(DOCUMENT_GONE);
      // Nor when nothing is open for a while.
      app.documents.length = 0;
      app.active = undefined;
      await expect(ps.executeScript('return 1;')).rejects.toThrow(DOCUMENT_GONE);
    });
    await steadily(() => ps.executeScript('return 1;'));
  });

  it('holds nothing that is started beside it', async () => {
    const { app, run } = photoshop([1, 2]);
    const ps = await api(run);
    await steadily(async () => {
      await ps.executeScript('return 1;');
      app.active = app.documents[1];
      expect(await apart(() => ps.executeScript('return app.activeDocument.id;'))).toBe(2);
      expect(await ps.executeScript(EDIT)).toBe(1);
    });
  });

  it('starts afresh with each call, and with no document open', async () => {
    const { app, run } = photoshop([1, 2]);
    const ps = await api(run);
    await steadily(() => ps.executeScript('return 1;'));
    app.active = app.documents[1];
    await steadily(async () => expect(await ps.executeScript(EDIT)).toBe(2));
    app.documents.length = 0;
    app.active = undefined;
    await steadily(async () => {
      expect(await ps.executeScript('return app.documents.length;')).toBe(0);
      expect(await ps.executeScript('return app.documents.length;')).toBe(0);
    });
  });

  it('changes nothing for the person’s own apps', async () => {
    const { app, run } = photoshop([1, 2]);
    const ps = await api(run);
    await ps.executeScript('return 1;');
    app.active = app.documents[1];
    expect(await ps.executeScript(EDIT)).toBe(2);
  });
});

describe('a Photoshop that turns a script away', () => {
  it('is said to be busy, and that part of an edit may be done', async () => {
    const conn = makeConnection({
      throwOnExecute: new Error('did not answer: the application is busy (0x8001010A)'),
    });
    const ps = await new PhotoshopAPIFactory(conn.asConnection()).createAPI();
    await expect(ps.executeScript('return 1;')).rejects.toThrow(
      /busy: a dialog.*may be done in part/
    );
  });
});
