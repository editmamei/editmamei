import { describe, it, expect } from 'vitest';
import { createPreviewTools } from '@editmamei/tools/preview-tools.ts';
import { makeConnection } from '../fixtures/fake-connection.ts';
import { makeSnippetClient } from '../fixtures/fake-snippet-client.ts';
import { callTool } from '../fixtures/tool-helpers.ts';
import {
  decodeScriptResult,
  type PhotoshopScriptError,
} from '@editmamei/platform/script-result.ts';

type Step = 'copy' | 'crop' | 'resize' | 'save';

/** Run the real preview script against a stand-in Photoshop whose `step` throws `error`. */
async function failAt(
  step: Step,
  error: unknown
): Promise<PhotoshopScriptError & { closed: boolean; active: unknown }> {
  const conn = makeConnection({ result: { ok: true, width_px: 10, height_px: 10 } });
  const tools = createPreviewTools(conn.asConnection(), makeSnippetClient());
  await callTool(tools, 'ps_get_preview', {
    region: { left: 0, top: 0, right: 3000, bottom: 3000 },
  });
  const script = conn.executions.map((e) => e.script).find((s) => s.includes('duplicate('))!;

  const at = (name: Step) => () => {
    if (name === step) throw error;
  };
  let closed = false;
  const px = { as: () => 4000 };
  const copy = {
    width: px,
    height: px,
    flatten() {},
    crop: at('crop'),
    resizeImage: at('resize'),
    saveAs: at('save'),
    close() {
      closed = true;
    },
  };
  const doc = {
    name: 'photo.psd',
    mode: 'DocumentMode.RGB',
    bitsPerChannel: 'BitsPerChannelType.SIXTEEN',
    duplicate() {
      at('copy')();
      app.activeDocument = copy;
      return copy;
    },
  };
  const app: { documents: unknown[]; activeDocument: unknown } = {
    documents: [doc],
    activeDocument: doc,
  };
  const names = {
    app,
    UnitValue: () => px,
    File: class {
      exists = true;
    },
    JPEGSaveOptions: class {},
    FormatOptions: {},
    ResampleMethod: {},
    SaveOptions: {},
    Extension: {},
  };
  // The wrapper catches the error and returns it as text; decode it as the connection does.
  const raw = new Function(...Object.keys(names), `return ${script}`)(...Object.values(names));
  try {
    decodeScriptResult(raw);
  } catch (err) {
    return Object.assign(err as PhotoshopScriptError, {
      closed,
      active: (app.activeDocument as { name?: string }).name,
    });
  }
  throw new Error('the script did not fail');
}

describe('ps_get_preview names the step that hit a generic Photoshop error', () => {
  it.each(['copy', 'crop', 'resize', 'save'] as const)('%s', async (step) => {
    const err = await failAt(
      step,
      Object.assign(new Error('General Photoshop error occurred.'), { number: 8800 })
    );
    expect(err.message).toBe(
      `General Photoshop error occurred. (preview step: ${step}; mode RGB, depth SIXTEEN)`
    );
    expect(err.psErrorNumber).toBe(8800);
    // The copy is gone and the photo is the active document again.
    expect(err.closed).toBe(step !== 'copy');
    expect(err.active).toBe('photo.psd');
  });

  it('goes by the number when Photoshop speaks another language', async () => {
    const err = await failAt(
      'save',
      Object.assign(new Error('Allgemeiner Photoshop-Fehler.'), { number: 8800 })
    );
    expect(err.message).toContain('(preview step: save;');
  });

  it('passes any other error on as it came', async () => {
    const err = await failAt(
      'save',
      Object.assign(new Error('The disk is full.'), { number: 8000 })
    );
    expect(err.message).toBe('The disk is full.');
    expect(err.psErrorNumber).toBe(8000);
  });
});
