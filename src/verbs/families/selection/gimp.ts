/**
 * The selection family in GIMP. The current selection is a saved channel the adapter tracks
 * (adapters/gimp-state.ts). Like core's select, every change writes a fresh channel and makes it
 * current, never the old one in place: GIMP refuses to write into a channel a filter already uses
 * as its mask. Saved selections are channels under the names given.
 */
import { VerbError, type AdapterBindings, type BindContext, type Binding } from '../../types.js';
import { editorLabelFor, must, ok, sc } from '../../adapters/util.js';
import {
  channelUsed,
  freshSelectionChannel,
  gimpSelection,
  setGimpSelection,
} from '../../adapters/gimp-state.js';
import { PX_OPS } from './spec.js';

const M = 'gimp_modify_selection';

const bind = (tool: string, run: Binding['run'], extra: Partial<Binding> = {}): Binding => ({
  tool,
  run,
  ...extra,
});

function image(ctx: BindContext): number {
  if (!ctx.doc) throw new VerbError(`No ${editorLabelFor(ctx, 'GIMP')} document.`, 'no_document');
  return Number(ctx.doc.id);
}

/** The engine's own selection channels, which are not the person's saved selections. */
const OWN = /^editmamei-selection-/;

/** Delete a selection channel nothing depends on any more. Never fails the call. */
async function dropChannel(ctx: BindContext, img: number, channel: string | undefined) {
  if (!channel || channelUsed(String(img), channel)) return;
  await ctx.invoke(M, { image: img, channel, op: 'delete' });
}

function current(img: number): string {
  const channel = gimpSelection(String(img));
  if (!channel) throw new VerbError('Nothing is selected. Call select first.', 'bad_input');
  return channel;
}

/** A changed selection: the current one, rewritten into a fresh channel that becomes current. */
const modify = (op: string, px: 'px' | 'edge_radius_px' = 'px'): Binding =>
  bind(
    M,
    async (a, ctx) => {
      if (a.at_canvas_bounds === true) {
        throw new VerbError(
          `${editorLabelFor(ctx, 'GIMP')} changes a selection the same way at the canvas edge and away from it: leave out at_canvas_bounds, or use Photoshop.`,
          'unsupported_field',
          { editor: 'gimp', fields: ['at_canvas_bounds'] }
        );
      }
      const img = image(ctx);
      const prev = current(img);
      if (a.save_as !== undefined) {
        // The result goes to the named channel; the current selection is not touched.
        if (OWN.test(String(a.save_as))) {
          throw new VerbError('That name is the engine’s own; pick another.', 'bad_input');
        }
        return ctx.invoke(M, {
          image: img,
          channel: prev,
          op,
          ...(op === 'harden' ? {} : { px: a[px] }),
          output: a.save_as,
        });
      }
      const fresh = freshSelectionChannel();
      const r = await ctx.invoke(M, {
        image: img,
        channel: prev,
        op,
        ...(op === 'harden' ? {} : { px: a[px] }),
        output: fresh,
      });
      if (r.isError) {
        await dropChannel(ctx, img, fresh);
        return r;
      }
      setGimpSelection(String(img), fresh);
      await dropChannel(ctx, img, prev);
      return r;
    },
    { unsupportedFields: ['at_canvas_bounds'] }
  );

const SLIDERS = ['smoothness', 'feather_px', 'contrast', 'shift_edge', 'decontaminate'];

/** The edge redrawn along hair or fur. No `tool` here, so it has a tier of its own (op-tiers.ts). */
const refineEdge: Binding = {
  needs: [M],
  unsupportedFields: SLIDERS,
  run: (a, ctx) => {
    const E = editorLabelFor(ctx, 'GIMP');
    const given = SLIDERS.filter((k) => a[k] !== undefined && a[k] !== 0 && a[k] !== false);
    if (given.length) {
      throw new VerbError(
        `${E} redraws the edge along hair and fur and has no other edge settings: leave out ${given.join(', ')}.`,
        'unsupported_field',
        { editor: 'gimp', fields: given }
      );
    }
    if (!(Number(a.edge_radius_px) >= 1)) {
      throw new VerbError(
        `${E} needs edge_radius_px here, 1 or more: how far the hair or fur reaches from the edge.`,
        'bad_input',
        { fields: ['edge_radius_px'] }
      );
    }
    return modify('refine_edge', 'edge_radius_px').run(a, ctx);
  },
};

const savedOps: Record<string, Binding> = {
  save: bind('gimp_select', async (a, ctx) => {
    const img = image(ctx);
    const name = String(a.name);
    if (OWN.test(name)) {
      throw new VerbError('That name is the engine’s own; pick another.', 'bad_input');
    }
    return ctx.invoke('gimp_select', {
      image: img,
      mode: 'channel',
      source: current(img),
      name,
    });
  }),
  load: bind('gimp_select', async (a, ctx) => {
    const img = image(ctx);
    const key = String(img);
    const prev = gimpSelection(key);
    const combine = String(a.combine ?? 'replace');
    const fresh = freshSelectionChannel();
    // The saved selection meets a copy of the current one, never a channel a filter may use.
    if (combine !== 'replace' && prev) {
      await must(ctx, 'gimp_select', { image: img, mode: 'channel', source: prev, name: fresh });
    }
    const r = await ctx.invoke('gimp_select', {
      image: img,
      mode: 'channel',
      source: a.name,
      name: fresh,
      ...(combine !== 'replace' ? { combine } : {}),
    });
    if (r.isError) {
      await dropChannel(ctx, img, fresh);
      return r;
    }
    setGimpSelection(key, fresh);
    await dropChannel(ctx, img, prev);
    return r;
  }),
  duplicate: bind('gimp_select', async (a, ctx) => {
    const name = String(a.name);
    const copy = String(a.new_name ?? `${name} copy`);
    if (OWN.test(name) || OWN.test(copy)) {
      throw new VerbError('That name is the engine’s own; pick another.', 'bad_input');
    }
    // Copying a saved selection to a new channel leaves the current selection alone, as save does.
    return ctx.invoke('gimp_select', {
      image: image(ctx),
      mode: 'channel',
      source: name,
      name: copy,
    });
  }),
  delete: bind(M, async (a, ctx) => {
    const img = image(ctx);
    const name = String(a.name);
    if (OWN.test(name)) {
      throw new VerbError(
        'That is the engine’s own selection; select none clears it.',
        'bad_input'
      );
    }
    return ctx.invoke(M, { image: img, channel: name, op: 'delete' });
  }),
  list: bind('gimp_inspect', async (_a, ctx) => {
    const r = await must(ctx, 'gimp_inspect', { what: 'channels', image: image(ctx) });
    const all = (sc(r).channels as { name?: unknown }[] | undefined) ?? [];
    const list = all.filter((c) => typeof c.name === 'string' && !OWN.test(c.name));
    return ok(
      list.length
        ? `Saved selections: ${list.map((c) => String(c.name)).join(', ')}.`
        : 'No saved selections.',
      { saved_selections: list }
    );
  }),
};

export const gimpSelectionFamily: AdapterBindings = {
  modify_selection: {
    ...Object.fromEntries([...PX_OPS, 'harden'].map((op) => [op, modify(op)])),
    refine_edge: refineEdge,
  },
  saved_selection: savedOps,
};
