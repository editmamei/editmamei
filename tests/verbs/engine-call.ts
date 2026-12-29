/**
 * A call through the whole engine, over the editors' real bindings: what it ran, in order, and
 * what it answered. What the engine reads from the photo comes from PHOTO, and the calls it adds
 * around the one it was given are noted, not run.
 */
import type { ToolResult } from '@editmamei/core/tool-registry.ts';
import { setPhotoCraft } from '@editmamei/editors/photocraft/connection.ts';
import { VerbEngine } from '@editmamei/verbs/engine.ts';
import {
  VerbError,
  type BindContext,
  type Binding,
  type EditorAdapter,
} from '@editmamei/verbs/types.ts';
import { resetGimpSelections } from '@editmamei/verbs/adapters/gimp.ts';
import { setStage, verbNamed, type Args } from './probe.ts';

export interface Ran {
  verb: string;
  op: string;
  args: Args;
}

export interface Outcome {
  /** Calls that reached the editor, in order; `main` is the one asked for. */
  ran: Ran[];
  main?: Args;
  /** Its reads of the photo. */
  read: string[];
  /** The looks a call is answered with, at the selection or the photo: the arguments of each. */
  seen: Args[];
  /** The kinds of content in the answer, in order. */
  kinds: string[];
  warning?: string;
  refused: boolean;
  text: string;
  adjusted: string[];
  notDone: string[];
  suggested?: { verb: string; args: Args };
  code?: string;
  /** Every field of the answer. */
  structured: Args;
}

/** What the engine finds when it looks at the photo, by "verb op". */
export const PHOTO: Readonly<Record<string, Args>> = {
  'inspect document': { width: 1200, height: 800 },
  'inspect layers': {
    activeLayer: 'Photo',
    tree: [
      { name: 'Curves 1', kind: 'LayerKind.CURVES', visible: true },
      { name: 'Logo', kind: 'LayerKind.NORMAL', visible: true },
      { name: 'Photo', kind: 'LayerKind.NORMAL', visible: true },
    ],
  },
  'inspect selection': {
    has_selection: true,
    bounds: { left: 100, top: 80, right: 500, bottom: 380 },
  },
  'inspect history': { checkpoints: [{ checkpoint_id: 'cp-1', created_at: '2020-01-01' }] },
  'get_histogram default': {
    channels: {
      red: { mean: 51, median: 51 },
      green: { mean: 102, median: 102 },
      blue: { mean: 153, median: 153 },
      luminance: { mean: 100, median: 100 },
    },
  },
  'saved_selection list': { saved_selections: [{ name: 'Sky' }] },
  'manage_filters list': { filters: [{ filter_id: 1, type: 'gaussian_blur' }] },
  'layer_style list': { styles: [{ style: 'drop_shadow' }] },
  'path list': { paths: ['Outline'] },
  'layer duplicate': { layer: 'Photo copy' },
};

export async function engineCall(
  editor: EditorAdapter,
  verbName: string,
  args: Args,
  opts: {
    photo?: Readonly<Record<string, Args | (() => Args) | undefined>>;
    /** Stands in for the main call's own binding. */
    main?: (args: Args, times: number) => ToolResult | Promise<ToolResult>;
    /** Of the added calls, the ones that fail. */
    fails?: readonly string[];
    /** What a failing one says. */
    because?: string;
    /** Of the added calls, the ones the editor stops answering. */
    silent?: readonly string[];
    /** What the look at the selection finds. */
    selection?: ToolResult;
    /** What the look at the photo renders. */
    picture?: ToolResult;
  } = {}
): Promise<Outcome> {
  const verb = verbNamed(verbName);
  const ran: Ran[] = [];
  const read: string[] = [];
  const seen: Args[] = [];
  const mains: Args[] = [];
  let worked = false;
  const photo = { ...PHOTO, ...opts.photo };
  const ok = (sc: Args = {}): ToolResult => ({
    content: [{ type: 'text', text: 'ok' }],
    structuredContent: sc,
  });
  const wrap = (v: string, op: string, b: Binding): Binding => ({
    ...b,
    run: async (a: Args, ctx: BindContext) => {
      const key = `${v} ${op}`;
      // Only the call itself gets a place for its clean-up steps.
      if (!ctx.defer) {
        if (v === 'selection_preview') {
          seen.push(a);
          return opts.selection ?? ok({ has_selection: true });
        }
        if (v === 'preview') {
          seen.push(a);
          return opts.picture ?? ok();
        }
        if (/^(inspect|get_histogram)|list$/.test(key)) {
          // What is read once the call has worked is for its answer, and puts nothing right.
          if (!worked) read.push(key);
        } else ran.push({ verb: v, op, args: a });
        if (opts.silent?.includes(key)) {
          const text = `The editor did not answer ${key} within 60 s.`;
          return { content: [{ type: 'text', text }], isError: true };
        }
        if (opts.fails?.includes(key) || (key in photo && !photo[key])) {
          const text = opts.because ?? 'ok';
          return { content: [{ type: 'text', text }], isError: true };
        }
        const says = photo[key];
        return ok(typeof says === 'function' ? says() : says);
      }
      ran.push({ verb: v, op, args: a });
      mains.push(a);
      try {
        if (opts.main) {
          const r = await opts.main(a, mains.length);
          worked = !r.isError;
          return r;
        }
        await setStage(editor, v, op, ctx);
        const r = await b.run(a, ctx);
        worked = !r.isError;
        return r;
      } catch (e) {
        if (e instanceof VerbError) throw e;
        // The stand-ins reach no file or program: a call that got that far is past every check.
        return { ...ok({ code: 'fault' }), isError: true };
      }
    },
  });
  const { focus: _f, history: _h, documentNames: _d, ...rest } = editor;
  const adapter = {
    ...rest,
    bindings: Object.fromEntries(
      Object.entries(editor.bindings).map(([v, ops]) => [
        v,
        Object.fromEntries(Object.entries(ops ?? {}).map(([op, b]) => [op, wrap(v, op, b!)])),
      ])
    ),
  } as EditorAdapter;
  const engine = new VerbEngine({
    adapters: [adapter],
    invoke: async () => ok(),
    has: () => editor.editor !== 'photocraft',
    executeScript: async () => ({}),
  });
  engine.remember({ editor: editor.editor, id: editor.editor === 'photocraft' ? '0' : '1' });
  resetGimpSelections();
  // PhotoCraft counts as there only while something stands in for it.
  await setStage(editor, '', '', {} as BindContext);
  let r: ToolResult;
  try {
    r = await engine.call(verb, args);
  } finally {
    setPhotoCraft(undefined);
  }
  const sc = (r.structuredContent ?? {}) as Args;
  return {
    structured: sc,
    ran,
    read,
    seen,
    kinds: r.content.map((c) => c.type),
    ...(typeof sc.warning === 'string' ? { warning: sc.warning } : {}),
    refused: r.isError === true,
    text: r.content.map((c) => ('text' in c ? String(c.text) : '')).join('\n'),
    adjusted: (sc.adjusted as string[] | undefined) ?? [],
    notDone: (sc.not_done as string[] | undefined) ?? [],
    ...(mains.length ? { main: mains.at(-1) } : {}),
    ...(sc.suggested_call ? { suggested: sc.suggested_call as Outcome['suggested'] } : {}),
    ...(sc.code ? { code: String(sc.code) } : {}),
  };
}
