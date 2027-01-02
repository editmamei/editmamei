/**
 * The binding contract: every op's example, run through every editor's binding for it, may only
 * call that editor's tools with fields those tools declare, of the types they declare, with every
 * field they require. The tools' own validator ignores a field it doesn't know, so without this a
 * verb field renamed on one side would silently stop reaching the editor.
 *
 * The specs are the real ones: the server registers Photoshop's and GIMP's tools exactly as it
 * does at runtime. A direct binding (PhotoCraft's) runs no tool: its contract is checked against
 * the editor's own command catalogue instead, in tests/editors/photocraft-contract.test.ts.
 */
import { afterAll, describe, expect, it } from 'vitest';
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { CORE_VERBS } from '@editmamei/verbs/catalog.ts';
import { TOOL_TIERS } from '@editmamei/core/tool-tiers.ts';
import { photoshopAdapter } from '@editmamei/verbs/adapters/photoshop.ts';
import { gimpAdapter, resetGimpSelections } from '@editmamei/verbs/adapters/gimp.ts';
import { photocraftAdapter } from '@editmamei/verbs/adapters/photocraft.ts';
import { schemaProblems, type Schema } from '@editmamei/verbs/schema-check.ts';
import { checkVerbArgs } from '@editmamei/verbs/check-args.ts';
import { listsOpFields } from '@editmamei/verbs/define.ts';
import {
  VerbError,
  isDirect,
  type BindContext,
  type EditorAdapter,
  type VerbSpec,
} from '@editmamei/verbs/types.ts';
import { useSessionLogSandbox } from '../fixtures/session-log-sandbox.ts';
import { withBeside } from '../fixtures/beside.ts';
import { NOT_YET_IN_NEW_FORM } from './pending.ts';
import { realSpecs } from './real-specs.ts';
import { setRawMachine } from '@editmamei/verbs/raw-develop.ts';

// What raw developers this machine has must not change the result.
setRawMachine(() => ({
  discover: { platform: 'linux', env: {}, isFile: () => false, readDir: () => [] },
  libraw: undefined,
}));
afterAll(() => setRawMachine(undefined));

useSessionLogSandbox();

const SPECS = realSpecs();
const ADAPTERS: EditorAdapter[] = [photoshopAdapter, gimpAdapter, photocraftAdapter];

afterAll(() => {
  resetGimpSelections();
});

interface Sent {
  tool: string;
  problems: string[];
}

interface Ran {
  sent: Sent[];
  threw?: string;
  code?: string;
}

/** Run one binding with a broker that checks every tool call against that tool's real schema. */
async function runChecked(
  run: (args: Record<string, unknown>, ctx: BindContext) => Promise<ToolResult>,
  args: Record<string, unknown>,
  editor: string
): Promise<Ran> {
  const sent: Sent[] = [];
  const ctx: BindContext = {
    doc: { editor: editor as never, id: '1' },
    has: (name) => SPECS.has(name),
    invoke: async (tool, a) => {
      const spec = SPECS.get(tool);
      sent.push({
        tool,
        problems: spec
          ? schemaProblems(a, spec.inputSchema as Schema, tool)
          : TOOL_TIERS[tool] === 'pro'
            ? []
            : [`${tool}: no such tool is registered`],
      });
      return { content: [{ type: 'text', text: 'ok' }], structuredContent: {} };
    },
    executeScript: async () => {
      sent.push({ tool: 'script', problems: [] });
      return {};
    },
  };
  try {
    await run(args, withBeside(ctx));
    return { sent };
  } catch (e) {
    return {
      sent,
      threw: e instanceof Error ? e.message : String(e),
      code: e instanceof VerbError ? e.code : undefined,
    };
  }
}

/**
 * Examples an editor refuses or can't finish against this fake broker, which answers every call
 * with an empty result. Each is an editor limit the binding states, or needs a real reply
 * (Photoshop's document size, what a selection found, a verb call to undo). A new throw
 * fails until it is looked at and listed here.
 */
const EXPECTED_THROWS = new Set([
  // No raw developer on this fake machine (raw-develop.test.ts runs one); Camera Raw's document
  // id comes from Photoshop's reply.
  'develop open_raw gimp',
  'develop open_raw photoshop',
  // The new channel's name, from Photoshop's reply, is needed to rename it.
  'apply_image calculations photoshop',
  // A histogram's counts: the stats are worked out from them.
  'compare before_after gimp',
  'compare before_after photoshop',
  'compare regions gimp',
  'compare regions photoshop',
  'get_histogram default gimp',
  'get_histogram default photoshop',
  'history redo photoshop',
  'history undo photoshop',
  // Reading one layer needs the editor's own reply: the layer itself.
  'inspect layer gimp',
  'inspect layer photoshop',
  // What is selected comes from Photoshop's reply.
  'inspect selection photoshop',
  'manage_filters list photoshop',
  // The example sets the edge settings GIMP lacks (layers-family.test.ts runs it without them).
  'modify_selection refine_edge gimp',
  // A GIMP style is a filter found in the editor's own list: with none there, there is nothing to change.
  'layer_style set gimp',
  'layer_style remove gimp',
  'layer group gimp',
  'layer reorder gimp',
  'layer_mask gradient photoshop',
  // Scaling the placed image needs its layer_id from GIMP's reply.
  'place_image file gimp',
  // The new sky's size is read from its file, and there is none.
  'replace_sky replace gimp',
  // A select example before it leaves a selection current; gimp_match_layer can't confine to one.
  'match_layer default gimp',
  // The layer's box and the pictures it is measured from come from Photoshop's reply.
  'match_layer default photoshop',
  // GIMP's retouch can't be confined to a selection, so it refuses while one exists, and the
  // select examples above leave one on this document. retouch-family.test.ts checks the fields.
  'retouch clone gimp',
  'retouch heal gimp',
  'retouch spot_heal gimp',
  'select invert gimp',
  'select layer_pixels photoshop',
  // generative_remove needs a selection there, and this document has none.
  'retouch generative_remove photoshop',
  // Picking one object needs the object finder's real reply.
  'select named_object photoshop',
  'select object photoshop',
  // Fitting into a region needs the layer's size from GIMP's reply.
  'transform_layer fit gimp',
]);

/**
 * Ops whose binding calls a Pro module tool. Its schema isn't registered in this edition, so the
 * call can't be checked here; the binding names the tool, and the op is offered only where Pro
 * registered it. None today.
 */
const CALLS_PRO_TOOL = new Set<string>([]);

/** Ops an editor answers from what the engine already knows, without calling a tool. */
const ANSWERED_LOCALLY = new Set([
  'inspect selection gimp',
  // No tracked selection: nothing to show.
  'selection_preview default gimp',
]);

function newForm(v: VerbSpec): boolean {
  return listsOpFields(v) && v.ops.every((o) => o.example || o.tier === 'pro');
}

describe('binding contract', () => {
  it('keeps the not-yet list honest', () => {
    for (const v of CORE_VERBS) {
      if (NOT_YET_IN_NEW_FORM.has(v.name)) {
        expect(newForm(v), `${v.name} is in the new form: take it off the list`).toBe(false);
      } else {
        expect(newForm(v), `${v.name} isn't in the new form`).toBe(true);
      }
    }
  });

  const cases: [string, string, string][] = [];
  for (const v of CORE_VERBS) {
    if (NOT_YET_IN_NEW_FORM.has(v.name)) continue;
    for (const o of v.ops) {
      for (const a of ADAPTERS) {
        const b = a.bindings[v.name]?.[o.name];
        if (b && (a !== photocraftAdapter || !isDirect(b))) cases.push([v.name, o.name, a.editor]);
      }
    }
  }

  it.each(cases)(
    '%s %s on %s sends only fields the tool declares',
    async (verbName, op, editor) => {
      const verb = CORE_VERBS.find((v) => v.name === verbName)!;
      const example = verb.ops.find((o) => o.name === op)!.example!;
      const binding = ADAPTERS.find((a) => a.editor === editor)!.bindings[verbName]![op]!;
      const args = checkVerbArgs(verb, op, example);
      const { sent, threw, code } = await runChecked(binding.run.bind(binding), args, editor);
      const key = `${verbName} ${op} ${editor}`;
      if (threw) {
        expect(code, `${key} threw a plain error: ${threw}`).toBeDefined();
        expect(EXPECTED_THROWS.has(key), `${key} refused its own example: ${threw}`).toBe(true);
      } else {
        expect(EXPECTED_THROWS.has(key), `${key} no longer throws: take it off the list`).toBe(
          false
        );
        if (!ANSWERED_LOCALLY.has(key)) {
          expect(sent.length, `${key} sent nothing`).toBeGreaterThan(0);
        }
      }
      expect(sent.flatMap((s) => s.problems)).toEqual([]);
      const proCalls = sent.filter((s) => !SPECS.has(s.tool) && s.tool !== 'script');
      expect(proCalls.length > 0, `${key}: CALLS_PRO_TOOL must list exactly the Pro calls`).toBe(
        CALLS_PRO_TOOL.has(key)
      );
    }
  );
});
