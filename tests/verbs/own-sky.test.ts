/** A new sky without the editor's own sky tool, and Photoshop's fallback to our own model. */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { jpegBase64 } from '@editmamei/editors/photocraft/image.ts';
import { gimpAdapter } from '@editmamei/verbs/adapters/gimp.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { photoshopAdapter } from '@editmamei/verbs/adapters/photoshop.ts';
import {
  coverSky,
  edgePixels,
  placeOwnSky,
  type OwnSkyKit,
} from '@editmamei/verbs/families/scene/own-sky.ts';
import { encodePng } from '@editmamei/verbs/reference/image.ts';
import { VerbError, type BindContext } from '@editmamei/verbs/types.ts';

const SKY = { x: 0, y: 0, width: 3000, height: 1000 };

describe('where a new sky goes', () => {
  it('covers the old one without being stretched, centered', () => {
    expect(coverSky({ width: 1500, height: 1000 }, SKY)).toEqual({
      x: 0,
      y: 0,
      width: 3000,
      height: 2000,
    });
    expect(coverSky({ width: 4000, height: 500 }, SKY)).toEqual({
      x: -2500,
      y: 0,
      width: 8000,
      height: 1000,
    });
  });

  it('shows a sky down to its horizon, and any other picture from its top', () => {
    expect(coverSky({ width: 1500, height: 1000 }, SKY, true).y).toBe(-1000);
  });

  it('reads the edge fields as a share of the photo', () => {
    expect(edgePixels({}, 3600)).toEqual({ feather: 0, grow: 0 });
    expect(edgePixels({ fade_edge: 100, shift_edge: -50 }, 3600)).toEqual({
      feather: 12,
      grow: -9,
    });
    expect(edgePixels({ fade_edge: 100 }, 1800).feather).toBe(6);
  });
});

const png = (() => {
  const file = join(mkdtempSync(join(tmpdir(), 'em-sky-')), 'evening.png');
  const data = new Uint8ClampedArray(30 * 20 * 4).fill(200);
  writeFileSync(file, encodePng({ width: 30, height: 20, data }));
  return file.replaceAll('\\', '/');
})();

function stage(o: { fails?: string; kit?: Partial<OwnSkyKit>; box?: typeof SKY | null } = {}) {
  const ran: { call: string; args: Record<string, unknown> }[] = [];
  const box = o.box === undefined ? SKY : o.box;
  const ctx = {
    doc: { editor: 'photoshop', id: '1' },
    has: () => true,
    invoke: async () => ({ content: [] }),
    beside: {
      run: async (verb: string, op: string, args: Record<string, unknown>): Promise<ToolResult> => {
        const call = `${verb} ${op}`;
        ran.push({ call, args });
        if (call === o.fails) return { content: [{ type: 'text', text: 'no' }], isError: true };
        return { content: [], structuredContent: call.startsWith('place') ? { layer: 'Sky' } : {} };
      },
    },
  } as unknown as BindContext;
  const kit: OwnSkyKit = {
    measure: async () => ({ width: 3000, height: 2000, ...(box ? { box } : {}) }),
    pick: async () => void ran.push({ call: 'pick', args: {} }),
    ...o.kit,
  };
  return { ctx, kit, ran, calls: () => ran.map((r) => r.call) };
}

describe('placeOwnSky', () => {
  it('selects the sky, places the picture over it, masks it, and leaves nothing selected', async () => {
    const s = stage();
    const r = await placeOwnSky({ harmonize_pct: 40 }, s.ctx, s.kit, { file: png });
    expect(s.calls()).toEqual(['pick', 'place_image file', 'layer_mask create', 'select none']);
    expect(s.ran[1]!.args).toMatchObject({ file_path: png, at: [0, 0], width_px: 3000 });
    expect(s.ran[2]!.args).toEqual({ layer: 'Sky', source: 'selection' });
    expect(r.structuredContent).toMatchObject({ replaced: true, layer: 'Sky' });
    expect(String((r.structuredContent as { note: string }).note)).toMatch(
      /harmonize_pct did nothing here.*own light/
    );
  });

  it('keeps the selection in a channel where placing drops it, and removes the channel', async () => {
    const s = stage({ kit: { placingDeselects: true } });
    await placeOwnSky({ shift_edge: 50, fade_edge: 100 }, s.ctx, s.kit, { file: png });
    expect(s.calls()).toEqual([
      'pick',
      'modify_selection expand',
      'modify_selection feather',
      'saved_selection save',
      'place_image file',
      'saved_selection load',
      'layer_mask create',
      'saved_selection delete',
      'select none',
    ]);
    const names = s.ran.filter((r) => r.call.startsWith('saved')).map((r) => r.args.name);
    expect(new Set(names).size).toBe(1);
  });

  it('takes the new layer away again when its mask fails', async () => {
    const s = stage({ fails: 'layer_mask create', kit: { placingDeselects: true } });
    await expect(placeOwnSky({}, s.ctx, s.kit, { file: png })).rejects.toThrow('no');
    expect(s.calls().slice(-3)).toEqual(['layer delete', 'saved_selection delete', 'select none']);
  });

  it('places nothing without a sky, and asks for a picture it can read', async () => {
    const none = stage({ box: null });
    await expect(placeOwnSky({}, none.ctx, none.kit, { file: png })).rejects.toThrow(/No sky/);
    expect(none.calls()).toEqual(['pick', 'select none']);
    for (const file of [undefined, 'evening.png', 'C:/no/such/evening.png']) {
      const s = stage();
      const e = await placeOwnSky({}, s.ctx, s.kit, { file }).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(VerbError);
      expect((e as VerbError).extra).toMatchObject({ fields: ['sky_file'] });
      expect(s.calls()).toEqual([]);
    }
  });

  it('GIMP and PhotoCraft refuse what only a relighting model can do', async () => {
    for (const a of [gimpAdapter, photocraftAdapter]) {
      const go = async () =>
        a.bindings.replace_sky!.replace!.run(
          { op: 'replace', sky_file: png, harmonize_pct: 40 },
          stage().ctx
        );
      await expect(go()).rejects.toMatchObject({ code: 'unsupported_field' });
      expect(a.bindings.replace_sky!.list_skies).toBeUndefined();
    }
  });
});

describe('Photoshop without its sky model', () => {
  const MISSING =
    'Error running Select Sky: Select Sky returned no result: this Photoshop install has no sky model. Run Select > Sky once.';
  const HIDDEN = 'Select Sky returned no result: the layer it read, "Copy", is hidden.';

  const BLACK = jpegBase64({
    width: 80,
    height: 40,
    data: new Uint8Array(80 * 40 * 4).map((_, i) => (i % 4 === 3 ? 255 : 0)),
  });

  function ctxOf(said: string, ours: boolean) {
    const calls: string[] = [];
    const ctx: BindContext = {
      doc: { editor: 'photoshop', id: '1' },
      has: () => ours,
      invoke: async (tool) => {
        calls.push(tool);
        if (tool !== 'ps_get_preview') {
          return { content: [{ type: 'text', text: said }], isError: true };
        }
        // A black picture: nothing in it is a sky, so no model has to run.
        return {
          content: [{ type: 'image', data: BLACK, mimeType: 'image/jpeg' }],
          structuredContent: { document_width: 800, document_height: 400 },
        };
      },
      executeScript: async () => ({ selected: false }),
    };
    return { calls, ctx };
  }
  const select = photoshopAdapter.bindings.select!.sky!;

  it('looks for the sky itself where our model is installed', async () => {
    const s = ctxOf(MISSING, true);
    await expect(select.run({ mode: 'sky' }, s.ctx)).rejects.toThrow(/No sky was found/);
    expect(s.calls).toEqual(['ps_select_sky', 'ps_get_preview']);
  });

  it('passes the reason on where it is not, or where a layer is the reason', async () => {
    for (const [said, ours] of [
      [MISSING, false],
      [HIDDEN, true],
    ] as const) {
      const s = ctxOf(said, ours);
      const r = await select.run({ mode: 'sky' }, s.ctx);
      expect(r).toMatchObject({ isError: true, content: [{ text: said }] });
      expect(s.calls).toEqual(['ps_select_sky']);
    }
  });

  it('replace_sky does its own work too, with the file that was asked for', async () => {
    const s = ctxOf('Sky Replacement returned no result. PS does not distinguish', true);
    const beside = stage().ctx.beside;
    const go = photoshopAdapter.bindings.replace_sky!.replace!.run(
      { op: 'replace', sky_file: png },
      { ...s.ctx, beside }
    );
    await expect(go).rejects.toThrow(/No sky was found/);
    expect(s.calls).toEqual(['ps_replace_sky', 'ps_get_preview']);
  });
});
