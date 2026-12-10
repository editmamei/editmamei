/** Restored retouch settings: what Photoshop's content-aware commands now take, and old calls. */
import { describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { photoshopRetouch } from '@editmamei/verbs/families/retouch/photoshop.ts';
import { retouch } from '@editmamei/verbs/families/retouch/spec.ts';
import { checkVerbArgs } from '@editmamei/verbs/check-args.ts';
import { convertCall } from '@editmamei/verbs/convert.ts';
import { OLD_FIELDS } from '@editmamei/verbs/old-values.ts';
import type { AdapterBindings, BindContext, Binding } from '@editmamei/verbs/types.ts';

type Args = Record<string, unknown>;

const ops = (b: AdapterBindings, verb: string) => b[verb] as Record<string, Binding>;
const conv = (tool: string, a: Args) =>
  convertCall(tool, a) as unknown as { exact: boolean; verb?: string; args: Args };

function harness() {
  const calls: { tool: string; args: Args }[] = [];
  const ctx: BindContext = {
    doc: { editor: 'photoshop', id: '1' },
    invoke: async (tool, args): Promise<ToolResult> => {
      calls.push({ tool, args });
      return { content: [] };
    },
    has: () => true,
    executeScript: async () => ({ selected: true, has_selection: false }),
  };
  return { calls, ctx };
}

const sent = async (op: string, a: Args) => {
  const h = harness();
  await ops(photoshopRetouch, 'retouch')[op].run({ op, ...a }, h.ctx);
  return h.calls.find((c) => c.tool === 'ps_retouch')!.args;
};

describe('retouch restored settings', () => {
  it('fill takes opacity and a blend mode', async () => {
    expect(await sent('fill', { opacity: 60, blend_mode: 'multiply' })).toMatchObject({
      method: 'content_aware_fill',
      opacity: 60,
      blend_mode: 'multiply',
    });
    expect(() => checkVerbArgs(retouch, 'patch', { op: 'patch', opacity: 5 })).toThrow(/opacity/);
  });

  it('patch and move take smoothing, sample_all_layers and respect_transparency', async () => {
    const tuning = { smoothing: 8, sample_all_layers: true, respect_transparency: true };
    for (const op of ['patch', 'move']) {
      expect(await sent(op, { offset_px: [10, -4], ...tuning })).toMatchObject({
        offset_x: 10,
        offset_y: -4,
        heal_smooth_factor: 8,
        sample_all_layers: true,
        transparent: true,
      });
    }
  });

  it('use_source goes with patch only, reshuffle with move only', async () => {
    expect(await sent('patch', { offset_px: [1, 1], use_source: false })).toMatchObject({
      use_source: false,
    });
    expect(await sent('move', { offset_px: [1, 1], reshuffle: false })).toMatchObject({
      reshuffle: false,
    });
    expect(() =>
      checkVerbArgs(retouch, 'move', { op: 'move', offset_px: [1, 1], use_source: false })
    ).toThrow(/use_source/);
    expect(() =>
      checkVerbArgs(retouch, 'patch', { op: 'patch', offset_px: [1, 1], reshuffle: false })
    ).toThrow(/reshuffle/);
  });

  it('a call that names none of them sends none of them', async () => {
    const a = await sent('patch', { offset_px: [1, 1] });
    for (const k of ['heal_smooth_factor', 'sample_all_layers', 'transparent', 'use_source']) {
      expect(a).not.toHaveProperty(k);
    }
  });
});

describe('old ps_retouch calls carry the settings', () => {
  it('fill with opacity and blend_mode', () => {
    expect(
      conv('ps_retouch', { method: 'content_aware_fill', opacity: 50, blend_mode: 'darken' })
    ).toMatchObject({ exact: true, args: { op: 'fill', opacity: 50, blend_mode: 'darken' } });
  });

  it('patch and move with every tuning field', () => {
    expect(
      conv('ps_retouch', {
        method: 'patch',
        offset_x: 5,
        offset_y: -6,
        patch_color: 3,
        heal_smooth_factor: 2,
        sample_all_layers: true,
        transparent: true,
        use_source: false,
      })
    ).toMatchObject({
      exact: true,
      args: {
        op: 'patch',
        offset_px: [5, -6],
        color_amount: 3,
        smoothing: 2,
        sample_all_layers: true,
        respect_transparency: true,
        use_source: false,
      },
    });
    expect(
      conv('ps_retouch', {
        method: 'content_aware_move',
        offset_x: 40,
        offset_y: 0,
        reshuffle: false,
      })
    ).toMatchObject({ exact: true, args: { op: 'move', offset_px: [40, 0], reshuffle: false } });
  });

  it('renamed fields are in the ledger', () => {
    expect(OLD_FIELDS['ps_retouch.offset_x']).toMatchObject({ field: 'offset_px' });
    expect(OLD_FIELDS['ps_retouch.offset_y']).toMatchObject({ field: 'offset_px' });
    expect(OLD_FIELDS['ps_retouch.patch_color']).toMatchObject({ field: 'color_amount' });
    expect(OLD_FIELDS['ps_retouch.heal_smooth_factor']).toMatchObject({ field: 'smoothing' });
    expect(OLD_FIELDS['ps_retouch.transparent']).toMatchObject({ field: 'respect_transparency' });
  });
});
