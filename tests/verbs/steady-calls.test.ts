/**
 * Each verb call stays on the document it names, whatever a person or another program makes active in Photoshop between
 * two of its scripts.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { steadily, wasSwitchedBack } from '@editmamei/core/steady-document.ts';
import { VerbEngine } from '@editmamei/verbs/engine.ts';
import { photoshopAdapter } from '@editmamei/verbs/adapters/photoshop.ts';
import { focusDocument, resetPhotoshopHistory } from '@editmamei/verbs/families/core/ps-history.ts';
import { photoshop, scriptingOver } from '../fixtures/scripted-photoshop.ts';
import { useSessionLogSandbox } from '../fixtures/session-log-sandbox.ts';
import type { BindContext } from '@editmamei/verbs/types.ts';
import { verbNamed, type Args } from './probe.ts';

useSessionLogSandbox();
afterEach(() => resetPhotoshopHistory());

const EDIT = `var d=app.activeDocument;d.edits++;var s={name:'Edit '+d.edits,snapshot:false};
d.historyStates.push(s);d.activeHistoryState=s;return {};`;
const stepBack = (n: number) => `var d=app.activeDocument;var at=0;
for(var i=0;i<d.historyStates.length;i++)if(d.historyStates[i]===d.activeHistoryState)at=i;
d.edits-=${n};d.activeHistoryState=d.historyStates[at-${n}];return {};`;
const close = (id: number) => `for(var i=0;i<app.documents.length;i++)
if(app.documents[i].id===${id}){app.documents.splice(i,1);app.activeDocument=app.documents[0];}return {closed:true};`;
const LIST = `var out=[];for(var i=0;i<app.documents.length;i++)out.push({id:app.documents[i].id,name:'photo',
active:app.documents[i]===app.activeDocument});return {documents:out};`;

/** Photos 1 and 2 are open. `between` is what someone else does before each script. */
async function working(between: (ps: ReturnType<typeof photoshop>) => void = () => undefined) {
  const ps = photoshop([1, 2]);
  const scripts = await scriptingOver((script) => {
    between(ps);
    return ps.run(script);
  });
  const answer = (r: unknown): ToolResult => ({
    content: [{ type: 'text', text: 'ok' }],
    structuredContent: r as Args,
  });
  const engine = new VerbEngine({
    adapters: [photoshopAdapter],
    has: () => true,
    previewsAllowed: () => false,
    invoke: async (tool, a) => {
      if (tool === 'ps_add_adjustment_layer') return answer(await scripts.executeScript(EDIT));
      if (tool === 'ps_undo')
        return answer(await scripts.executeScript(stepBack(Number((a as Args).steps))));
      if (tool === 'ps_document') return answer(await scripts.executeScript(LIST));
      if (tool === 'ps_close_document')
        return answer(await scripts.executeScript(close(Number((a as Args).id))));
      throw new Error(`no ${tool} here`);
    },
    executeScript: (body) => scripts.executeScript(body),
  });
  const edits = () => Object.fromEntries(ps.app.documents.map((d) => [d.id, d.edits]));
  const expose = (document: string) =>
    engine.call(verbNamed('add_adjustment'), { type: 'exposure', exposure: 1, document });
  const undo = (document: string) => engine.call(verbNamed('history'), { op: 'undo', document });
  const shut = (document: string) => engine.call(verbNamed('close_photo'), { document });
  return { ps, scripts, edits, expose, undo, shut };
}

const good = (r: ToolResult) => expect(r.isError, JSON.stringify(r.content)).toBeFalsy();

describe('a verb call while something else uses Photoshop', () => {
  it.each([
    ['another photo is made active', (ps: ReturnType<typeof photoshop>) => ps.makeActive(2)],
    [
      'another photo is opened',
      (ps: ReturnType<typeof photoshop>) => ps.open(ps.app.documents.length + 1),
    ],
  ])('edits and undoes in the photo it names when %s', async (_what, between) => {
    const w = await working(between);
    await steadily(async () => {
      good(await w.expose('ps:1'));
      expect(wasSwitchedBack()).toBe(true);
    });
    good(await w.expose('ps:1'));
    expect(w.edits()).toMatchObject({ 1: 2, 2: 0 });
    await steadily(async () => {
      good(await w.undo('ps:1'));
      expect(wasSwitchedBack()).toBe(true);
    });
    expect(w.edits()).toMatchObject({ 1: 1, 2: 0 });
  });

  it('says nothing of it when it only made its own photo active to begin with', async () => {
    const w = await working();
    await steadily(async () => {
      good(await w.expose('ps:2'));
      good(await w.expose('ps:1'));
      expect(wasSwitchedBack()).toBe(false);
    });
    expect(w.edits()).toEqual({ 1: 1, 2: 1 });
  });

  it('leaves the other photos alone when its own is closed', async () => {
    let scripts = 0;
    const w = await working((ps) => {
      if (++scripts === 2) ps.close(1);
    });
    const r = await w.expose('ps:1').catch((e: Error) => e);
    expect(JSON.stringify(r instanceof Error ? r.message : r.content)).toContain(
      'was closed in Photoshop'
    );
    expect(w.edits()).toEqual({ 2: 0 });
  });

  it('goes on with the next photo of a list after one was closed', async () => {
    const w = await working();
    await steadily(async () => {
      good(await w.expose('ps:1'));
      // By the person here, and by a step of the list below.
      w.ps.close(1);
      good(await w.expose('ps:2'));
      w.ps.open(3);
      good(await w.expose('ps:3'));
      good(await w.shut('ps:3'));
      good(await w.expose('ps:2'));
    });
    expect(w.edits()).toEqual({ 2: 2 });
  });

  it('goes from a photo that was closed to one it names, and stays away from others', async () => {
    const w = await working();
    w.ps.open(3);
    const ctx = { executeScript: (body: string) => w.scripts.executeScript(body) } as BindContext;
    const focus = (id: string) => focusDocument({ editor: 'photoshop', id }, ctx, false);
    await steadily(async () => {
      await focus('1');
      w.ps.close(1);
      await focus('2');
      w.ps.makeActive(3);
      await w.scripts.executeScript(EDIT);
      await expect(focus('1')).rejects.toThrow("isn't open");
      w.ps.makeActive(3);
      await w.scripts.executeScript(EDIT);
    });
    expect(w.edits()).toEqual({ 2: 2, 3: 0 });
  });
});
