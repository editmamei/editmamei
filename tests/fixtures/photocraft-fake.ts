/**
 * A fake PhotoCraft behind the real backend: answers PhotoCraft's MCP tools from a small document
 * state, lists the commands of the saved catalogue (tests/fixtures/photocraft/commands.json), and
 * records every engine command the engine sends, alone or in a batch.
 */
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  PhotoCraftBackend,
  type PhotoCraftConfig,
  type PhotoCraftLink,
} from '@editmamei/backends/photocraft/backend.ts';

export interface Catalogue {
  photocraft: string;
  /** Command id → the parameter names its documentation declares. */
  commands: Record<string, string[]>;
}

export const CATALOGUE: Catalogue = JSON.parse(
  readFileSync(join(import.meta.dirname, 'photocraft', 'commands.json'), 'utf8')
);

export interface FakeOptions {
  /** Command ids this PhotoCraft lacks. */
  missing?: string[];
  /** Dialogs open in the window (bridge). */
  dialogs?: unknown[];
  hasSelection?: boolean;
  /** A batch step that fails (0-based). */
  batchFailsAt?: number;
  /** What PhotoCraft's own subject/sky selection reports. */
  classical?: { selected: boolean; coverage: number };
  mode?: 'bridge' | 'headless';
}

export interface SentCommand {
  id: string;
  params: Record<string, unknown>;
}

export function fakePhotoCraft(opts: FakeOptions = {}) {
  const log: Array<{ tool: string; args: Record<string, unknown> }> = [];
  const sent: SentCommand[] = [];
  const state = {
    active: 0,
    hasSelection: opts.hasSelection ?? false,
    documents: [
      { index: 0, name: 'photo.jpg', width: 100, height: 80, dirty: false, path: null },
      { index: 1, name: 'other.jpg', width: 120, height: 90, dirty: false, path: null },
    ] as Array<{
      index: number;
      name: string;
      width: number;
      height: number;
      dirty: boolean;
      path: string | null;
    }>,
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
  const ids = Object.keys(CATALOGUE.commands).filter((id) => !(opts.missing ?? []).includes(id));
  const session = () => ({ active: state.active, documents: state.documents });

  /** One engine command against the state; its result. */
  function run(id: string, params: Record<string, unknown>): unknown {
    sent.push({ id, params });
    if (id === 'select.deselect') state.hasSelection = false;
    else if (id === 'select.subject' || id === 'select.sky') {
      const r = opts.classical ?? { selected: true, coverage: 0.25 };
      state.hasSelection = r.selected;
      return r;
    } else if (id.startsWith('select.') && id !== 'select.inverse') state.hasSelection = true;
    if (id === 'history.newSnapshot') return { snapshot: 7 };
    if (id === 'file.close') {
      state.documents = state.documents.filter((d) => d.index !== params.document);
    }
    if (id.startsWith('layer.newAdjustmentLayer.')) {
      const layer = {
        id: state.nextId++,
        name: (params.name as string | undefined) ?? id.split('.').pop(),
        kind: 'Adjustment',
        visible: true,
        opacity: 1,
        blend: 'Normal',
        hasMask: state.hasSelection,
        adjustment: { kind: id.split('.').pop(), params },
      };
      state.layers.unshift(layer);
      return { layer: layer.id };
    }
    return null;
  }

  const link: PhotoCraftLink = {
    serverVersion: () => 'photocraft test',
    close: async () => undefined,
    async callTool(tool, args) {
      log.push({ tool, args });
      switch (tool) {
        case 'command_list':
          if (typeof args.id === 'string') {
            return {
              data: ids.includes(args.id) ? [{ id: args.id, label: args.id, params: '{}' }] : [],
              images: [],
            };
          }
          return { data: ids.map((id) => ({ id, label: id, enabled: true })), images: [] };
        case 'control_call':
          return { data: { session: session(), dialogs: opts.dialogs ?? [] }, images: [] };
        case 'session_list':
          return { data: session(), images: [] };
        case 'doc_select':
        case 'ui_menu_invoke': {
          const i =
            typeof args.index === 'number' ? args.index : Number(String(args.id).split('.').pop());
          state.active = i;
          return { data: {}, images: [] };
        }
        case 'doc_open': {
          const index = Math.max(-1, ...state.documents.map((d) => d.index)) + 1;
          state.documents.push({
            index,
            name: String(args.path).split(/[\\/]/).pop() ?? 'opened',
            width: 64,
            height: 48,
            dirty: false,
            path: String(args.path),
          });
          state.active = index;
          return { data: { warnings: [] }, images: [] };
        }
        case 'doc_inspect':
          return {
            data: {
              width: 100,
              height: 80,
              mode: 'RGB',
              depth: 8,
              hasSelection: state.hasSelection,
              selectionBounds: state.hasSelection ? [0, 0, 10, 10] : null,
              history: ['Open'],
              layers: [...state.layers],
            },
            images: [],
          };
        case 'doc_export':
        case 'doc_save':
          return { data: { path: args.path, warnings: [] }, images: [] };
        case 'command_run':
          return {
            data: run(String(args.id), (args.params ?? {}) as Record<string, unknown>),
            images: [],
          };
        case 'command_batch': {
          const steps = args.steps as Array<{ id: string; params: Record<string, unknown> }>;
          const at = opts.batchFailsAt ?? -1;
          const results: Array<{ ok: boolean; error?: string; result?: unknown }> = [];
          for (const [i, s] of steps.entries()) {
            if (i === at) {
              results.push({ ok: false, error: 'boom' });
              break;
            }
            results.push({ ok: true, result: run(s.id, s.params) });
          }
          return {
            data: {
              completed: at < 0 ? steps.length : at,
              failed: at < 0 ? 0 : 1,
              results,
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
    mode: opts.mode ?? 'bridge',
    port: 1,
    writeRoot: mkdtempSync(join(tmpdir(), 'pc-test-')),
    readRoots: [],
  };
  const backend = new PhotoCraftBackend(config, { openLink: async () => link });
  /** The engine commands sent, in order (command_run and batch steps alike). */
  const commands = () => sent.map((s) => s.id);
  return { backend, log, sent, commands, state };
}
