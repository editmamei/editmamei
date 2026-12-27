/**
 * select mode=named_object: the AI selections folded into select. The object
 * finder gives a box, Photoshop's Object Selection cuts inside it. A Pro op: the engine holds the
 * code, a module supplies the op.
 */
import { describe, expect, it } from 'vitest';
import type { ToolDefinition, ToolResult, ToolSpec } from '@editmamei/core/tool-registry.ts';
import type { HostApi } from '@editmamei/kernel/host-api.ts';
import { KERNEL_ABI } from '@editmamei/kernel/host-api.ts';
import { CORE_VERBS } from '@editmamei/verbs/catalog.ts';
import { convertCall } from '@editmamei/verbs/convert.ts';
import { legacyToVerb } from '@editmamei/verbs/legacy.ts';
import { createVerbsModule } from '@editmamei/verbs/module.ts';
import { OpRegistry } from '@editmamei/verbs/providers.ts';
import {
  paddedRegion,
  pickObject,
  selectNamedObject,
} from '@editmamei/verbs/families/core/named-object.ts';
import { cutInBox } from '@editmamei/verbs/families/core/photoshop.ts';
import { VerbError, type BindContext } from '@editmamei/verbs/types.ts';

const text = (t: string): ToolResult => ({ content: [{ type: 'text', text: t }] });
const select = CORE_VERBS.find((v) => v.name === 'select')!;
const textOf = (res: ToolResult) =>
  (res.content ?? []).map((c) => (c as { text?: string }).text).join(' ');

const DOGS = [
  { label: 'dog', bbox: [600, 100, 900, 400], confidence: 0.7 },
  { label: 'dog', bbox: [100, 120, 300, 300], confidence: 0.9 },
  { label: 'cat', bbox: [400, 500, 500, 600], confidence: 0.8 },
] as { label: string; bbox: [number, number, number, number]; confidence: number }[];

function fakeCtx(objects: unknown[], selected = true) {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  const scripts: string[] = [];
  const ctx: BindContext = {
    has: () => true,
    invoke: async (name, args) => {
      calls.push({ name, args });
      if (name === 'ps_detect') {
        return { content: [], structuredContent: { objects, image: { width: 1000, height: 800 } } };
      }
      return text('ok');
    },
    executeScript: async (body) => {
      scripts.push(body);
      return selected ? { selected: true, bounds: { x: 1, y: 2, width: 3, height: 4 } } : {};
    },
  };
  return { ctx, calls, scripts };
}

describe('select mode=named_object', () => {
  it('is a Community op of select that needs label, and select_with_ai is gone', () => {
    const op = select.ops.find((o) => o.name === 'named_object')!;
    expect(op.tier).toBeUndefined();
    expect(op.requires).toEqual(['label']);
    expect(CORE_VERBS.some((v) => v.name === 'select_with_ai')).toBe(false);
    for (const t of [
      'ps_select_by_reference',
      'ps_select_object',
      'ps_select_subject_instance',
      'ps_select_face_feature',
    ]) {
      expect(legacyToVerb(t)).toBe('select');
    }
  });

  it('picks by which, and an index counts from the left', () => {
    const dogs = DOGS.filter((d) => d.label === 'dog');
    expect(pickObject(dogs, 'best')!.bbox[0]).toBe(100);
    expect(pickObject(dogs, 'rightmost')!.bbox[0]).toBe(600);
    expect(pickObject(dogs, 'largest')!.bbox[0]).toBe(600);
    expect(pickObject(dogs, 'smallest')!.bbox[0]).toBe(100);
    expect(pickObject(dogs, '1')!.bbox[0]).toBe(600);
    expect(pickObject(dogs, '2')).toBeUndefined();
  });

  it('pads the box and keeps it inside the image', () => {
    expect(paddedRegion([100, 100, 300, 200], { width: 1000, height: 800 })).toEqual({
      x: 92,
      y: 92,
      width: 216,
      height: 116,
    });
    expect(paddedRegion([0, 0, 1000, 800], { width: 1000, height: 800 })).toEqual({
      x: 0,
      y: 0,
      width: 1000,
      height: 800,
    });
  });

  it('finds the box, then runs Object Selection in it, then feathers', async () => {
    const { ctx, calls, scripts } = fakeCtx(DOGS);
    const r = await selectNamedObject(
      { mode: 'named_object', label: 'Dog', which: 'leftmost', combine: 'add', feather_px: 2 },
      ctx
    );
    expect(calls[0]).toEqual({ name: 'ps_detect', args: { target: 'objects' } });
    expect(scripts).toHaveLength(1);
    expect(scripts[0]).toContain("c('AddT')");
    expect(scripts[0]).toMatch(/c\('Left'\),c\('#Pxl'\),92\)/);
    expect(calls[1]).toEqual({
      name: 'ps_modify_selection',
      args: { op: 'feather', radius_px: 2 },
    });
    expect(r.structuredContent).toMatchObject({ selected: true, label: 'dog', found: 2 });
  });

  it('says what the finder saw when the label is not there', async () => {
    const { ctx, scripts } = fakeCtx(DOGS);
    await expect(selectNamedObject({ label: 'horse' }, ctx)).rejects.toThrow(
      /No horse found\. The finder saw: dog, cat\..*mode=object/
    );
    expect(scripts).toEqual([]);
  });

  it('refuses a which it does not know, and an index past the end', async () => {
    const { ctx } = fakeCtx(DOGS);
    await expect(selectNamedObject({ label: 'dog', which: 'middle' }, ctx)).rejects.toThrow(
      VerbError
    );
    await expect(selectNamedObject({ label: 'dog', which: '5' }, ctx)).rejects.toThrow(
      /2 found, numbered from 0/
    );
  });

  it('fails plainly when Object Selection finds no edge', async () => {
    const { ctx } = fakeCtx(DOGS, false);
    await expect(selectNamedObject({ label: 'cat' }, ctx)).rejects.toThrow(/no edge/);
  });

  it('uses our own cut-out only when Photoshop says its model is not loaded', async () => {
    const region = { x: 10, y: 20, width: 100, height: 50 };
    const missing = 'Photoshop’s Object Selection model isn’t loaded on this computer';
    const run = async (error: string, installed = true) => {
      const { ctx, calls } = fakeCtx(DOGS);
      const own = ctx.executeScript!;
      let first = true;
      ctx.executeScript = async (body, ...rest) => {
        if (first) {
          first = false;
          throw new Error(error);
        }
        return own(body, ...rest);
      };
      ctx.has = (n) => installed || n !== 'ps_select_object';
      return { r: await cutInBox(ctx, region, 'add').catch((e: Error) => e), calls };
    };
    const ours = await run(missing);
    expect(ours.r).toMatchObject({ selected: true, ours: true });
    expect(ours.calls).toEqual([
      { name: 'ps_select_object', args: { box: [10, 20, 110, 70], selection_type: 'add' } },
    ]);
    for (const { r, calls } of [await run('Photoshop is busy'), await run(missing, false)]) {
      expect(r).toBeInstanceOf(Error);
      expect(calls).toEqual([]);
    }
  });

  it('matches a label written with a space or underscore to the finder’s run-together one', async () => {
    const table = [{ label: 'diningtable', bbox: [10, 10, 500, 400], confidence: 0.8 }];
    for (const label of ['dining table', 'Dining_Table']) {
      const { ctx } = fakeCtx(table);
      await expect(selectNamedObject({ label }, ctx)).resolves.toBeDefined();
    }
  });
});

describe('named_object in the verbs module', () => {
  const specs = new Map<string, ToolSpec>();

  function host(toolNames: string[]) {
    const registered = new Map<string, ToolDefinition>();
    for (const name of toolNames) {
      registered.set(name, {
        tool: { name, description: '', inputSchema: { type: 'object', properties: {} } },
        handler: async () => text(name),
      } as ToolDefinition);
    }
    const h = {
      abi: KERNEL_ABI,
      registerTools: (defs: ToolDefinition[]) => {
        for (const d of defs) registered.set(d.tool.name, d);
      },
      invokeTool: async (name: string) => text(`${name} ran`),
      executeScript: async () => undefined,
      hasTool: (n: string) => registered.has(n),
    } as unknown as HostApi;
    return { h, registered };
  }

  it('is not offered where the object finder is not registered', async () => {
    const { h, registered } = host(['ps_ping', 'ps_select', 'ps_document']);
    createVerbsModule({ spec: (n) => specs.get(n), ops: new OpRegistry() }).register(h);
    const res = (await registered
      .get('select')!
      .handler({ mode: 'named_object', label: 'dog', document: 'ps:1' })) as ToolResult;
    expect(res.isError).toBe(true);
    expect(res.structuredContent).not.toMatchObject({ code: 'needs_pro' });
  });

  it('runs in Community through the object finder, with no module', async () => {
    const calls: string[] = [];
    const { h, registered } = host(['ps_ping', 'ps_select', 'ps_document', 'ps_detect']);
    (h as unknown as { invokeTool: (n: string) => Promise<ToolResult> }).invokeTool = async (n) => {
      calls.push(n);
      return text(`${n} ran`);
    };
    createVerbsModule({ spec: (n) => specs.get(n), ops: new OpRegistry() }).register(h);
    await registered
      .get('select')!
      .handler({ mode: 'named_object', label: 'dog', document: 'ps:1' });
    expect(calls).toContain('ps_detect');
  });
});

describe('the old AI selections convert where nothing they used is gone', () => {
  it('ps_select_object by label is named_object; by box, object', () => {
    expect(
      convertCall('ps_select_object', { label: 'dog', pick: 'leftmost', selection_type: 'add' })
    ).toEqual({
      verb: 'select',
      exact: true,
      args: { mode: 'named_object', label: 'dog', which: 'leftmost', combine: 'add' },
    });
    expect(convertCall('ps_select_object', { box: [10, 20, 110, 220] })).toEqual({
      verb: 'select',
      exact: true,
      args: { mode: 'object', region: { x: 10, y: 20, width: 100, height: 200 } },
    });
    // Point prompts and confidence-rank picks used the removed mask model.
    expect(convertCall('ps_select_object', { point: [5, 5] }).exact).toBe(false);
    expect(convertCall('ps_select_object', { label: 'dog', instance: 1 }).exact).toBe(false);
  });

  it('ps_select_subject_instance is named_object, person by default', () => {
    expect(convertCall('ps_select_subject_instance', { which: '1' })).toEqual({
      verb: 'select',
      exact: true,
      args: { mode: 'named_object', label: 'person', which: '1' },
    });
    expect(convertCall('ps_select_subject_instance', { save_as: 'channel' }).exact).toBe(false);
  });

  it('ps_select_by_reference converts sky and subject only; face features never', () => {
    expect(convertCall('ps_select_by_reference', { target: 'sky' })).toEqual({
      verb: 'select',
      exact: true,
      args: { mode: 'sky' },
    });
    expect(convertCall('ps_select_by_reference', { target: 'foliage' }).exact).toBe(false);
    expect(convertCall('ps_select_face_feature', { feature: 'eyes' }).exact).toBe(false);
  });
});
