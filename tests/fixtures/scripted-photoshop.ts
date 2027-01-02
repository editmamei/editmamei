import { PhotoshopAPIFactory } from '@editmamei/api/photoshop-api.ts';
import { decodeScriptResult } from '@editmamei/platform/script-result.ts';
import { makeConnection } from './fake-connection.ts';

interface State {
  name: string;
  snapshot: boolean;
}

export interface ScriptedDocument {
  id: number;
  edits: number;
  historyStates: State[];
  activeHistoryState: State;
}

/** An Action Manager that finds nothing: no selection, no layer's kind. */
const NONE = {
  charIDToTypeID: () => 0,
  stringIDToTypeID: () => 0,
  ActionReference: class {
    putProperty() {}
    putEnumerated() {}
    putIndex() {}
  },
  executeActionGet: () => ({ hasKey: () => false }),
};

/** Just enough of Photoshop to run the wrapped scripts: documents with a history, and which one is active. */
export function photoshop(ids: number[]) {
  const document = (id: number): ScriptedDocument => {
    const open = { name: 'Open', snapshot: false };
    return { id, edits: 0, historyStates: [open], activeHistoryState: open };
  };
  const documents = ids.map(document);
  const app = {
    documents,
    active: documents[0] as ScriptedDocument | undefined,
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
    const given = { app, $: {}, Units: {}, TypeUnits: {}, DialogModes: {}, LayerKind: {}, ...NONE };
    const f = new Function(...Object.keys(given), body);
    return decodeScriptResult(String(f(...Object.values(given))));
  };
  /** As a person or another program does it, at any time between two scripts. */
  const makeActive = (id: number) => {
    app.active = documents.find((d) => d.id === id);
  };
  const open = (id: number) => {
    documents.push(document(id));
    makeActive(id);
  };
  const close = (id: number) => {
    documents.splice(
      documents.findIndex((d) => d.id === id),
      1
    );
    if (app.active?.id === id) app.active = documents[0];
  };
  return { app, run, makeActive, open, close };
}

/** What the tools run their scripts through, over `run`. */
export async function scriptingOver(run: (script: string) => unknown) {
  const conn = makeConnection({ resultFor: run });
  return new PhotoshopAPIFactory(conn.asConnection()).createAPI();
}
