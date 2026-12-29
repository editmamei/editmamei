/**
 * A call that changes how the photo looks answers with a small picture of it. Which calls those are
 * is data (verbs/correct/looks.ts), held here against every verb.
 */
import { describe, expect, it, vi } from 'vitest';
import { EditmameiServer } from '@editmamei/core/server.ts';
import type { ToolDefinition, ToolResult } from '@editmamei/core/tool-registry.ts';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import type { HostApi } from '@editmamei/kernel/host-api.ts';
import { CORE_VERBS, GENERATED, HOST_ONLY } from '@editmamei/verbs/catalog.ts';
import {
  repairedAt,
  roomAround,
  SAME_LOOK,
  showsLook,
  SHOWS,
} from '@editmamei/verbs/correct/looks.ts';
import { VerbEngine } from '@editmamei/verbs/engine.ts';
import { buildGenerated } from '@editmamei/verbs/generate.ts';
import { createVerbsModule } from '@editmamei/verbs/module.ts';
import { scopeOf, type BindContext, type EditorAdapter } from '@editmamei/verbs/types.ts';
import { fakePhotoCraft } from '../fixtures/photocraft-fake.ts';
import { useSessionLogSandbox } from '../fixtures/session-log-sandbox.ts';
import { engineCall } from './engine-call.ts';
import { photocraftAdapter as photocraft } from '@editmamei/verbs/adapters/photocraft.ts';
import { gimpAdapter as gimp } from '@editmamei/verbs/adapters/gimp.ts';
import { photoshopAdapter as photoshop } from '@editmamei/verbs/adapters/photoshop.ts';
import { verbNamed, type Args } from './probe.ts';
import { realSpecs } from './real-specs.ts';

useSessionLogSandbox();

const PICTURE = { type: 'image' as const, data: 'AAAA', mimeType: 'image/jpeg' };
const picture: ToolResult = { content: [PICTURE] };
const main = (): ToolResult => ({ content: [{ type: 'text', text: 'ok' }], structuredContent: {} });

describe('which calls show the photo', () => {
  const specs = realSpecs();
  const verbs = [
    ...CORE_VERBS,
    ...GENERATED.flatMap((g) => buildGenerated(g, (t) => specs.get(t))?.verb ?? []),
  ];
  const changing = verbs.flatMap((v) =>
    v.readOnly
      ? []
      : v.ops.filter((o) => scopeOf(v, o.name) !== 'none').map((o) => [v.name, o.name])
  );

  it('has every op that can change a photo choose: shown, or why not', () => {
    const undecided = changing.filter(
      ([v, op]) => Boolean(SHOWS[v!]?.includes(op!)) === Boolean(SAME_LOOK[`${v} ${op}`])
    );
    expect(undecided).toEqual([]);
    for (const [call, why] of Object.entries(SAME_LOOK)) expect(why, call).toBeTruthy();
  });

  it('names only ops the verbs have', () => {
    const declared = new Set(verbs.flatMap((v) => v.ops.map((o) => `${v.name} ${o.name}`)));
    const supplied = new Set(HOST_ONLY.map((h) => h.name));
    const named = [
      ...Object.entries(SHOWS)
        .filter(([v]) => !supplied.has(v))
        .flatMap(([v, ops]) => ops.map((op) => `${v} ${op}`)),
      ...Object.keys(SAME_LOOK),
    ];
    expect(named.filter((n) => !declared.has(n))).toEqual([]);
  });

  it('shows nothing for a change that cannot be seen', () => {
    expect(showsLook('layer', 'set', { layer: 'Logo', name: 'Mark', locked: true })).toBe(false);
    expect(showsLook('layer', 'set', { layer: 'Logo', visible: false })).toBe(true);
    expect(showsLook('layer', 'create', { name: 'Empty' })).toBe(false);
    expect(showsLook('layer', 'create', { fill: 'transparent' })).toBe(false);
    expect(showsLook('layer', 'create', { fill: 'white' })).toBe(true);
    expect(showsLook('layer_mask', 'set', { linked: false })).toBe(false);
    expect(showsLook('layer_mask', 'set', { enabled: false })).toBe(true);
    expect(showsLook('convert_mode', 'default', { bit_depth: 16 })).toBe(false);
    expect(showsLook('convert_mode', 'default', { color_mode: 'grayscale' })).toBe(true);
  });
});

describe('a histogram of a region', () => {
  const region = { x: 10, y: 20, width: 30, height: 40 };

  it('comes with a small picture of that region alone', async () => {
    const r = await engineCall(photoshop, 'get_histogram', { region }, { main, picture });
    expect(r.seen).toEqual([{ max_px: 256, region }]);
    expect(r.kinds.at(-1)).toBe('image');
    expect(r.text).toContain('The picture shows what was measured');
  });

  it.each([
    ['gimp', gimp],
    ['photocraft', photocraft],
  ] as const)('comes with it in %s too', async (_n, editor) => {
    const r = await engineCall(editor, 'get_histogram', { region }, { main, picture });
    expect(r.seen).toEqual([{ max_px: 256, region }]);
    expect(r.kinds.at(-1)).toBe('image');
  });

  it('comes without one when only the selected part of it was measured', async () => {
    const args = { region, selected_only: true };
    const r = await engineCall(photoshop, 'get_histogram', args, { main, picture });
    expect(r.refused).toBe(false);
    expect(r.seen).toEqual([]);
    expect(r.kinds).not.toContain('image');
  });

  it('comes as it was when the picture fails', async () => {
    const failed = { ...picture, isError: true };
    const r = await engineCall(photoshop, 'get_histogram', { region }, { main, picture: failed });
    expect(r.refused).toBe(false);
    expect(r.kinds).not.toContain('image');
  });

  it('comes without one for the whole photo', async () => {
    const r = await engineCall(photoshop, 'get_histogram', {}, { main, picture });
    expect(r.seen).toEqual([]);
    expect(r.kinds).not.toContain('image');
  });
});

describe('a call that changes how the photo looks', () => {
  it.each([
    ['photoshop', photoshop],
    ['gimp', gimp],
    ['photocraft', photocraft],
  ] as const)('answers with a small picture of it in %s', async (_n, editor) => {
    for (const [verb, args] of [
      ['add_adjustment', { type: 'invert' }],
      ['crop', { region: { x: 0, y: 0, width: 600, height: 400 } }],
      ['transform_image', { op: 'flip', direction: 'horizontal' }],
    ] as const) {
      const r = await engineCall(editor, verb, args, { main, picture });
      expect(r.seen, verb).toEqual([{ max_px: 640 }]);
      expect(r.kinds.at(-1), verb).toBe('image');
      expect(r.text, verb).toContain('The picture shows the photo now.');
    }
  });

  it('answers without one when the call failed, or the look did', async () => {
    const args = { type: 'invert' };
    const refused = await engineCall(photoshop, 'add_adjustment', args, {
      main: () => ({ content: [{ type: 'text', text: 'no' }], isError: true }),
      picture,
    });
    expect(refused.seen).toEqual([]);
    const unseen = await engineCall(photoshop, 'add_adjustment', args, {
      main,
      picture: { content: [PICTURE], isError: true },
    });
    expect(unseen.refused).toBe(false);
    expect(unseen.kinds).not.toContain('image');
    expect(unseen.text).not.toContain('The picture');
  });

  it('keeps the picture a call returned itself', async () => {
    const r = await engineCall(
      photoshop,
      'add_adjustment',
      { type: 'invert' },
      {
        main: () => picture,
        picture,
      }
    );
    expect(r.seen).toEqual([]);
    expect(r.kinds.filter((k) => k === 'image')).toHaveLength(1);
  });

  it.each([
    [{ op: 'fill', region: { x: 100, y: 100, width: 40, height: 20 } }, { x: 0, y: 0 }, 400, 400],
    [
      {
        op: 'spot_heal',
        spots: [
          { x: 600, y: 400, radius_px: 10 },
          { x: 900, y: 600, radius_px: 10 },
        ],
      },
      { x: 430, y: 280 },
      640,
      440,
    ],
  ])('shows the place a repair worked in: %o', async (args, corner, width, height) => {
    const r = await engineCall(photoshop, 'retouch', args, { main, picture });
    expect(r.seen).toEqual([{ max_px: 640, region: { ...corner, width, height } }]);
    expect(r.text).toContain('The picture shows the repaired part of the photo, not all of it.');
  });

  it('shows the whole photo for a repair with no place', async () => {
    const r = await engineCall(photoshop, 'retouch', { op: 'fill' }, { main, picture });
    expect(r.seen).toEqual([{ max_px: 640 }]);
  });

  it('counts both ends of a move, a stroke’s width and the boxes of a thing found by name', () => {
    const region = { x: 10, y: 20, width: 30, height: 40 };
    expect(repairedAt('move', { region, offset_px: [100, 0] }, {})).toEqual([
      region,
      { x: 110, y: 20, width: 30, height: 40 },
    ]);
    expect(repairedAt('patch', { region, offset_px: [100, 0] }, {})).toEqual([region]);
    expect(repairedAt('heal', { points: [[50, 60]], size_px: 24 }, {})).toEqual([
      { x: 38, y: 48, width: 24, height: 24 },
    ]);
    expect(repairedAt('fill', {}, { boxes: [region] })).toEqual([region]);
  });

  it('keeps the part inside the photo, and gives none that is all of it', () => {
    const photo = { width: 1200, height: 800 };
    expect(roomAround([{ x: 1180, y: 780, width: 40, height: 40 }], photo)).toEqual({
      x: 800,
      y: 400,
      width: 400,
      height: 400,
    });
    expect(roomAround([{ x: 0, y: 0, width: 700, height: 500 }], photo)).toBeUndefined();
    expect(roomAround([{ x: 0, y: 0, width: 9, height: 9 }], { width: 300, height: 200 })).toBe(
      undefined
    );
  });

  it.each(['undo', 'redo'])('lists the layers after history %s', async (op) => {
    const tree = Array.from({ length: 23 }, (_, i) => ({
      name: `Layer ${i + 1}`,
      kind: 'LayerKind.NORMAL',
      visible: i !== 1,
    }));
    const r = await engineCall(
      photoshop,
      'history',
      { op },
      {
        main,
        picture,
        photo: { 'inspect layers': { tree } },
      }
    );
    expect(r.text).toContain(
      'Layers now, top to bottom: Layer 1 (pixel), Layer 2 (pixel, hidden),'
    );
    expect(r.text).toContain('Layer 20 (pixel), and 3 more.');
    expect(r.text).not.toContain('Layer 21');
    expect(r.kinds.at(-1)).toBe('image');
  });

  it('leaves the layers out when they cannot be read', async () => {
    const r = await engineCall(
      photoshop,
      'history',
      { op: 'undo' },
      {
        main,
        picture,
        fails: ['inspect layers'],
      }
    );
    expect(r.refused).toBe(false);
    expect(r.text).not.toContain('Layers now');
    expect(r.kinds.at(-1)).toBe('image');
  });
});

/** A Photoshop stand-in that notes what was focused and which documents were pictured. */
function watched() {
  const focused: string[] = [];
  const pictured: string[] = [];
  let active = '1';
  const run = (result: ToolResult) => ({ tool: 'stand_in', run: async () => result });
  const adapter: EditorAdapter = {
    editor: 'photoshop',
    presenceTool: 'ps_ping',
    present: () => true,
    listDocuments: async () => [{ id: active, name: 'a', active: true }],
    focus: async (doc) => {
      focused.push(doc.id);
      active = doc.id;
    },
    bindings: {
      open_photo: {
        default: run({ content: [], structuredContent: { document: 'ps:7' } }),
      },
      add_adjustment: { invert: run({ content: [] }) },
      close_photo: { default: run({ content: [] }) },
      preview: {
        default: {
          tool: 'stand_in',
          run: async (_a: Args, ctx: BindContext) => {
            pictured.push(ctx.doc!.id);
            return picture;
          },
        },
      },
    },
  };
  return { adapter, focused, pictured };
}

const engineOver = (adapter: EditorAdapter) =>
  new VerbEngine({ adapters: [adapter], invoke: async () => ({ content: [] }), has: () => true });

describe('a call on another document than the last one', () => {
  it('pictures the photo open_photo opened', async () => {
    const { adapter, focused, pictured } = watched();
    const engine = engineOver(adapter);
    const r = await engine.call(verbNamed('open_photo'), { file_path: 'C:/Photos/a.jpg' });
    expect(pictured).toEqual(['7']);
    expect(focused.at(-1)).toBe('7');
    expect(r.content.at(-1)).toEqual(PICTURE);
    expect(engine.recentDocument).toEqual({ editor: 'photoshop', id: '7' });
  });

  it('ends a list of steps with one picture of the last document changed', async () => {
    const { adapter, pictured } = watched();
    const engine = engineOver(adapter);
    const invert = verbNamed('add_adjustment');
    const r = await engine.withOnePicture(async () => {
      for (const document of ['ps:1', 'ps:2']) {
        const step = await engine.call(invert, { type: 'invert', document });
        expect(step.content.map((c) => c.type)).not.toContain('image');
      }
      return { content: [{ type: 'text', text: 'done' }] };
    });
    expect(pictured).toEqual(['2']);
    expect(r.content.filter((c) => c.type === 'image')).toHaveLength(1);
    expect(r.structuredContent?.document).toBe('ps:2');
  });

  it('pictures nothing for a list whose changed document was closed', async () => {
    const { adapter, pictured } = watched();
    const engine = engineOver(adapter);
    await engine.withOnePicture(async () => {
      await engine.call(verbNamed('add_adjustment'), { type: 'invert', document: 'ps:2' });
      await engine.call(verbNamed('close_photo'), { document: 'ps:2' });
      return { content: [] };
    });
    expect(pictured).toEqual([]);
  });

  it('gives run_steps that one picture', async () => {
    const { adapter, pictured } = watched();
    const registered = new Map<string, ToolDefinition>();
    createVerbsModule({ spec: () => undefined, adapters: [adapter] }).register({
      abi: 2,
      registerTools: (defs: ToolDefinition[]) => {
        for (const d of defs) registered.set(d.tool.name, d);
      },
      invokeTool: async (name: string, args: Args) => registered.get(name)!.handler(args),
      executeScript: async () => undefined,
      hasTool: (n: string) => n === 'stand_in' || registered.has(n),
    } as unknown as HostApi);
    const step = { tool: 'add_adjustment', args: { type: 'invert', document: 'ps:3' } };
    const r = await registered.get('run_steps')!.handler({ steps: [step, step] });
    expect(r.isError, JSON.stringify(r.content)).toBeFalsy();
    expect(pictured).toEqual(['3']);
    expect(r.content.filter((c) => c.type === 'image')).toHaveLength(1);
  });
});

describe('with previews off', () => {
  async function invert(allowed: boolean) {
    vi.stubEnv('EDITMAMEI_PHOTOCRAFT', 'off');
    const server = new EditmameiServer() as unknown as {
      previewsAllowed: () => boolean;
      handleToolCall(name: string, args: Args): Promise<ToolResult>;
    };
    server.previewsAllowed = () => allowed;
    setPhotoCraft(fakePhotoCraft({ mode: 'headless' }).backend);
    try {
      return await server.handleToolCall('add_adjustment', { type: 'invert', document: 'pc:1' });
    } finally {
      setPhotoCraft(undefined);
    }
  }

  it('an edit answers with no picture, and says nothing about one', async () => {
    const shown = await invert(true);
    expect(shown.content.map((c) => c.type)).toContain('image');
    const r = await invert(false);
    expect(r.isError, JSON.stringify(r.content)).toBeFalsy();
    expect(r.content.map((c) => c.type)).not.toContain('image');
    expect(JSON.stringify(r)).not.toMatch(/picture|positions/i);
  });
});
