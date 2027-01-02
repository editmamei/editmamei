import { describe, expect, it } from 'vitest';
import { PhotoshopAPIFactory } from '@editmamei/api/photoshop-api.ts';
import {
  apart,
  DOCUMENT_GONE,
  holdTo,
  steadily,
  wasSwitchedBack,
} from '@editmamei/core/steady-document.ts';
import { makeConnection } from '../fixtures/fake-connection.ts';
import { photoshop, scriptingOver as api } from '../fixtures/scripted-photoshop.ts';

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

  it('can say that it had to go back to its document, and only then', async () => {
    const { app, run, makeActive } = photoshop([1, 2]);
    const ps = await api(run);
    await steadily(async () => {
      await ps.executeScript('return 1;');
      await ps.executeScript('app.activeDocument = app.documents[1]; return 1;');
      await ps.executeScript(EDIT);
      expect(wasSwitchedBack()).toBe(false);
      makeActive(1);
      await expect(ps.executeScript('throw new Error("no");')).rejects.toThrow('no');
      expect(wasSwitchedBack()).toBe(true);
      expect(app.active?.id).toBe(2);
    });
    expect(wasSwitchedBack()).toBe(false);
  });

  it('can be held to a document that it names, also after the one before was closed', async () => {
    const { app, run, close } = photoshop([1, 2, 3]);
    const ps = await api(run);
    await steadily(async () => {
      await ps.executeScript('return 1;');
      close(1);
      await expect(ps.executeScript(EDIT)).rejects.toThrow(DOCUMENT_GONE);
      holdTo(3);
      expect(await ps.executeScript(EDIT)).toBe(3);
    });
    expect(app.documents.map((d) => d.edits)).toEqual([0, 1]);
  });

  it('lets each step in it start free, and goes on where the step ended', async () => {
    const { app, run, makeActive, open, close } = photoshop([1, 2]);
    const ps = await api(run);
    await steadily(async () => {
      await ps.executeScript('return 1;');
      close(1);
      await steadily(async () => {
        expect(await ps.executeScript(EDIT)).toBe(2);
        makeActive(2);
        open(3);
        expect(await ps.executeScript(EDIT)).toBe(2);
      });
      expect(wasSwitchedBack()).toBe(true);
      makeActive(3);
      expect(await ps.executeScript(EDIT)).toBe(2);
      // A step that ran no script moves nothing.
      await steadily(async () => undefined);
      makeActive(3);
      expect(await ps.executeScript(EDIT)).toBe(2);
      // One whose document is gone leaves nothing to go on with.
      await steadily(async () => {
        await ps.executeScript('return 1;');
        close(2);
        await expect(ps.executeScript(EDIT)).rejects.toThrow(DOCUMENT_GONE);
      });
      await expect(ps.executeScript(EDIT)).rejects.toThrow(DOCUMENT_GONE);
    });
    expect(app.documents.map((d) => [d.id, d.edits])).toEqual([[3, 0]]);
  });

  it('changes nothing outside a call', async () => {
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
