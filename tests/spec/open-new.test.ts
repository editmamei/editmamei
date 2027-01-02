/**
 * Photoshop can open or make a document and throw from the same call, leaving no document active.
 * The scripts that open and make documents, run against a stand-in that does that.
 */
import { describe, expect, it } from 'vitest';
import { openRawScript } from '@editmamei/verbs/families/core/photoshop.ts';
import { newCanvasScript } from '@editmamei/verbs/families/document/photoshop.ts';
import { goBuild, goCoreBinaryAvailable } from './_helpers.ts';

interface Doc {
  id: number;
  name: string;
}

const NOT_AVAILABLE = 'General Photoshop error occurred. The command "Get" is not available.';
const px = (n: number) => ({ as: () => n });

/** Runs `script` with documents 1 open; each open or add does the next of `tries` (the last one again). */
function run(script: string, tries: { made: number; fails: boolean }[]) {
  let active: Doc | undefined;
  let opens = 0;
  const document = (id: number) => ({
    id,
    name: `doc ${id}`,
    width: px(40),
    height: px(30),
    resolution: 72,
    layers: [],
    activeLayer: { name: 'Background' },
  });
  const documents = Object.assign([document(1)], { add: () => open() });
  const open = () => {
    const now = tries[Math.min(opens, tries.length - 1)]!;
    opens++;
    for (let i = 0; i < now.made; i++) documents.push(document(documents.length + 1));
    if (now.fails) throw Object.assign(new Error(NOT_AVAILABLE), { number: 8800 });
    active = documents.at(-1);
    return active;
  };
  const app = {
    documents,
    open,
    displayDialogs: 'ALL',
    get activeDocument() {
      if (!active) throw new Error(NOT_AVAILABLE);
      return active;
    },
    set activeDocument(d: Doc) {
      active = d;
    },
  };
  const given: Record<string, unknown> = {
    app,
    UnitValue: () => undefined,
    NewDocumentMode: {},
    DocumentFill: {},
    BitsPerChannelType: {},
    DialogModes: { NO: 'NO' },
    LayerKind: {},
    LayerSet: class {},
    CameraRAWOpenOptions: class {},
    __kindOf: () => 'NORMAL',
    File: class {
      exists = true;
    },
  };
  let result: Record<string, unknown> | undefined;
  let error: (Error & { number?: number }) | undefined;
  try {
    result = new Function(...Object.keys(given), script)(...Object.values(given));
  } catch (e) {
    error = e as Error;
  }
  return { result, error, active: active?.id, opens, dialogs: app.displayDialogs };
}

const pipeline = (file: string, rawBits = 0) =>
  goBuild('openDocumentPipeline', { filePath: file, suppressDialogs: true, rawBits });

const scripts: [string, () => string | Promise<string>][] = [
  ['a new canvas', () => newCanvasScript({ width: 40, height: 30 })],
  ['a raw file', () => openRawScript('C:/p/a.nef', 16)],
  ['an image file', () => pipeline('C:/p/a.jpg')],
  ['the create tool', () => goBuild('newDocument', { width: 40, height: 30 })],
];

describe.skipIf(!goCoreBinaryAvailable)('a document Photoshop makes and then throws', () => {
  it.each(scripts)('%s: the new document is made active and kept', async (_name, script) => {
    const r = run(await script(), [{ made: 1, fails: true }]);
    expect(r.error).toBeUndefined();
    expect(r.result?.name ?? r.result?.document_name).toBe('doc 2');
    expect(r.active).toBe(2);
    expect(r.opens).toBe(1);
  });

  it.each(scripts)('%s: with no new document the error goes on as it came', async (_n, script) => {
    const r = run(await script(), [{ made: 0, fails: true }]);
    expect(r.error?.message).toBe(NOT_AVAILABLE);
    expect(r.error?.number).toBe(8800);
    expect(r.active).toBeUndefined();
  });

  it.each(scripts)('%s: with two new documents none is taken for it', async (_n, script) => {
    const r = run(await script(), [{ made: 2, fails: true }]);
    expect(r.error?.message).toBe(NOT_AVAILABLE);
    expect(r.active).toBeUndefined();
  });

  it('does not open a raw file a second time when the first open left it there', async () => {
    const script = await pipeline('C:/p/a.nef', 16);
    expect(run(script, [{ made: 1, fails: true }]).opens).toBe(1);
    // One that the options keep from opening is still opened without them.
    const plain = run(script, [
      { made: 0, fails: true },
      { made: 1, fails: false },
    ]);
    expect([plain.opens, plain.active, plain.error]).toEqual([2, 2, undefined]);
  });
});
