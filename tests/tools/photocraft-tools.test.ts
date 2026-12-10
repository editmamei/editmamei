import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPhotoCraftTools } from '@editmamei/tools/photocraft-tools.ts';
import {
  PINNED_COMMANDS,
  PhotoCraftBackend,
  photoCraftConfigFromEnv,
  type PhotoCraftConfig,
  type PhotoCraftLink,
} from '@editmamei/backends/photocraft/backend.ts';
import { callTool, assertToolShape, textOf } from '../fixtures/tool-helpers.ts';

/** A fake PhotoCraft MCP link: one document, a recorded command log, configurable failures. */
function fakePhotoCraft(
  opts: {
    missing?: string[];
    dialogs?: unknown[];
    hasSelection?: boolean;
    batchFailsAt?: number;
  } = {}
) {
  const log: Array<{ tool: string; args: Record<string, unknown> }> = [];
  const state = {
    hasSelection: opts.hasSelection ?? false,
    layers: [
      {
        id: 1,
        name: 'Background',
        kind: 'Pixel',
        visible: true,
        opacity: 1,
        blend: 'Normal',
        hasMask: false,
      },
    ] as Array<Record<string, unknown>>,
    nextId: 2,
  };
  const ids = [
    ...PINNED_COMMANDS,
    'layer.newAdjustmentLayer.vibrance',
    'history.stepForward',
    'filter.blur.gaussianBlur',
    'file.saveAs',
  ].filter((id) => !(opts.missing ?? []).includes(id));
  const link: PhotoCraftLink = {
    serverVersion: () => 'photocraft test',
    close: async () => undefined,
    async callTool(tool, args) {
      log.push({ tool, args });
      const session = {
        active: 0,
        documents: [
          { index: 0, name: 'photo.jpg', width: 100, height: 80, dirty: false, path: null },
        ],
      };
      switch (tool) {
        case 'command_list':
          return { data: ids.map((id) => ({ id, label: id, enabled: true })), images: [] };
        case 'control_call':
          return { data: { session, dialogs: opts.dialogs ?? [] }, images: [] };
        case 'session_list':
          return { data: session, images: [] };
        case 'doc_inspect':
          return {
            data: {
              width: 100,
              height: 80,
              hasSelection: state.hasSelection,
              selectionBounds: state.hasSelection ? [0, 0, 10, 10] : null,
              layers: [...state.layers],
            },
            images: [],
          };
        case 'command_run': {
          const id = String(args.id);
          if (id === 'select.deselect') state.hasSelection = false;
          if (id === 'history.newSnapshot') return { data: { snapshot: 7 }, images: [] };
          if (id.startsWith('layer.newAdjustmentLayer.')) {
            const layer = {
              id: state.nextId++,
              name: (args.params as { name?: string })?.name ?? id,
              kind: 'Adjustment',
              visible: true,
              opacity: 1,
              blend: 'Normal',
              hasMask: true,
              adjustment: { kind: id.split('.').pop(), params: args.params },
            };
            state.layers.unshift(layer);
            return { data: { layer: layer.id }, images: [] };
          }
          return { data: null, images: [] };
        }
        case 'command_batch': {
          const steps = args.steps as unknown[];
          const at = opts.batchFailsAt ?? -1;
          const results = steps.map((_, i) =>
            i === at ? { ok: false, error: 'boom' } : { ok: i < at || at < 0 }
          );
          return {
            data: {
              completed: at < 0 ? steps.length : at,
              failed: at < 0 ? 0 : 1,
              results: at < 0 ? results : results.slice(0, at + 1),
            },
            images: [],
          };
        }
        default:
          return { data: {}, images: [] };
      }
    },
  };
  const config: PhotoCraftConfig = {
    cli: 'photocraft-cli',
    mode: 'bridge',
    port: 1,
    writeRoot: mkdtempSync(join(tmpdir(), 'pc-test-')),
    readRoots: [],
  };
  const backend = new PhotoCraftBackend(config, { openLink: async () => link });
  const commands = () => log.filter((l) => l.tool === 'command_run').map((l) => l.args.id);
  return { backend, log, commands, state, tools: createPhotoCraftTools(backend) };
}

describe('photoCraftConfigFromEnv', () => {
  it('is off unless EDITMAMEI_PHOTOCRAFT is set', () => {
    expect(photoCraftConfigFromEnv({})).toBeNull();
    expect(photoCraftConfigFromEnv({ EDITMAMEI_PHOTOCRAFT: 'off' })).toBeNull();
    expect(
      photoCraftConfigFromEnv({
        EDITMAMEI_PHOTOCRAFT: 'headless',
        EDITMAMEI_PHOTOCRAFT_CLI: '/x/pc',
      })
    ).toMatchObject({ mode: 'headless', cli: '/x/pc' });
    expect(
      photoCraftConfigFromEnv({ EDITMAMEI_PHOTOCRAFT: '1', EDITMAMEI_PHOTOCRAFT_PORT: '47811' })
    ).toMatchObject({ mode: 'bridge', port: 47811 });
  });
});

describe('pc_* tools', () => {
  it('are well-formed and all pc_-prefixed', () => {
    const { tools } = fakePhotoCraft();
    assertToolShape(tools);
    expect(tools.every((t) => t.tool.name.startsWith('pc_'))).toBe(true);
  });

  it('pc_ping reports a version drift in the pinned command contract', async () => {
    const { tools } = fakePhotoCraft({ missing: ['layer.newAdjustmentLayer.curves'] });
    const r = await callTool(tools, 'pc_ping');
    expect(r.structuredContent).toMatchObject({
      contract_ok: false,
      missing_commands: ['layer.newAdjustmentLayer.curves'],
    });
  });

  it('refuses an adjustment whose command the running PhotoCraft lacks', async () => {
    const { tools, commands } = fakePhotoCraft({ missing: ['layer.newAdjustmentLayer.curves'] });
    await callTool(tools, 'pc_ping');
    const r = await callTool(tools, 'pc_add_adjustment_layer', { kind: 'curves' });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/no layer\.newAdjustmentLayer\.curves/);
    expect(commands()).not.toContain('layer.newAdjustmentLayer.curves');
  });

  it("refuses mask: 'selection' with no selection instead of masking the whole image", async () => {
    const { tools, commands } = fakePhotoCraft({ hasSelection: false });
    const r = await callTool(tools, 'pc_add_adjustment_layer', {
      kind: 'levels',
      mask: 'selection',
      settings: { gamma: 0.8 },
    });
    expect(r.isError).toBe(true);
    expect(commands()).toEqual([]);
  });

  it("mask: 'none' clears a live selection first so the layer covers the image", async () => {
    const { tools, commands } = fakePhotoCraft({ hasSelection: true });
    const r = await callTool(tools, 'pc_add_adjustment_layer', {
      kind: 'vibrance',
      settings: { vibrance: 20 },
      opacity: 50,
    });
    expect(r.isError).toBeFalsy();
    expect(commands()).toEqual(['select.deselect', 'layer.newAdjustmentLayer.vibrance']);
  });

  it('refuses to act while a dialog is open in the person’s window', async () => {
    const { tools, commands } = fakePhotoCraft({ dialogs: [{ id: '9', key: 'discard' }] });
    const r = await callTool(tools, 'pc_add_adjustment_layer', { kind: 'vibrance' });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/dialog is open/);
    expect(commands()).toEqual([]);
  });

  it('pc_run_steps snapshots first and rolls back when a step fails', async () => {
    const { tools, commands } = fakePhotoCraft({ batchFailsAt: 1 });
    const r = await callTool(tools, 'pc_run_steps', {
      steps: [{ id: 'layer.newAdjustmentLayer.vibrance' }, { id: 'history.stepForward' }],
    });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toMatch(/Rolled back/);
    expect(commands()).toEqual(['history.newSnapshot', 'history.selectSnapshot']);
  });

  it('pc_run_steps refuses unknown and file/app/preference commands before running anything', async () => {
    const { tools, log } = fakePhotoCraft();
    const unknown = await callTool(tools, 'pc_run_steps', { steps: [{ id: 'no.such.command' }] });
    expect(textOf(unknown)).toMatch(/no command no\.such\.command/);
    const denied = await callTool(tools, 'pc_run_steps', {
      steps: [{ id: 'filter.blur.gaussianBlur' }, { id: 'file.saveAs' }],
    });
    expect(textOf(denied)).toMatch(/Not allowed in pc_run_steps: file\.saveAs/);
    expect(log.some((l) => l.tool === 'command_batch')).toBe(false);
  });

  it('pc_export refuses a path outside the output folder', async () => {
    const { tools, log } = fakePhotoCraft();
    const r = await callTool(tools, 'pc_export', { path: '../../outside.jpg' });
    expect(r.isError).toBe(true);
    expect(log.some((l) => l.tool === 'doc_export' || l.tool === 'doc_save')).toBe(false);
  });
});
