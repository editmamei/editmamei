/**
 * The selection family in Photoshop: its live selection, changed by ps_modify_selection, and
 * saved selections as alpha channels (ps_selection_channel). Listing them reads the channels
 * with a small script, since no tool does.
 */
import { VerbError, type AdapterBindings, type Binding } from '../../types.js';
import { HAS_SELECTION, script } from '../../adapters/photoshop-lib.js';
import { must, ok, withFields } from '../../adapters/util.js';
import { PX_OPS } from './spec.js';

type Args = Record<string, unknown>;

const M = 'ps_modify_selection';
const C = 'ps_selection_channel';

const bind = (tool: string, run: Binding['run'], extra: Partial<Binding> = {}): Binding => ({
  tool,
  run,
  ...extra,
});

/** modify_selection onto ps_modify_selection's own fields. */
export function modifyArgs(a: Args): Args {
  const op = String(a.op);
  if (op === 'feather') return { op, radius_px: a.px };
  if ((PX_OPS as readonly string[]).includes(op)) {
    if (Number(a.px) < 1) {
      throw new VerbError(`Photoshop ${op}s by 1 px or more.`, 'bad_input', { fields: ['px'] });
    }
    return {
      op,
      amount: Math.round(Number(a.px)),
      ...(a.at_canvas_bounds !== undefined ? { at_canvas_bounds: a.at_canvas_bounds } : {}),
    };
  }
  if (op === 'grow' || op === 'similar') {
    return {
      op,
      ...(a.tolerance !== undefined ? { tolerance: a.tolerance } : {}),
      ...(a.anti_alias !== undefined ? { anti_alias: a.anti_alias } : {}),
    };
  }
  if (op === 'refine_edge') {
    const out: Args = { op };
    if (a.smoothness !== undefined) out.smooth = a.smoothness;
    if (a.feather_px !== undefined) out.feather = a.feather_px;
    if (a.contrast !== undefined) out.contrast = a.contrast;
    if (a.shift_edge !== undefined) out.shift_edge = a.shift_edge;
    if (a.edge_radius_px !== undefined) out.radius = a.edge_radius_px;
    if (a.decontaminate !== undefined) out.decontaminate = a.decontaminate;
    return out;
  }
  if (op === 'transform') {
    const out: Args = { op };
    if (a.width_percent !== undefined) out.scale_x_percent = a.width_percent;
    if (a.height_percent !== undefined) out.scale_y_percent = a.height_percent;
    if (a.angle_degrees !== undefined) out.rotate_degrees = a.angle_degrees;
    if (a.by !== undefined) {
      const [dx, dy] = a.by as number[];
      out.offset_x = dx;
      out.offset_y = dy;
    }
    return out;
  }
  throw new VerbError(`Photoshop can't ${op} a selection here.`, 'unsupported_op');
}

const KEEP = 'editmamei-modify-keep';

const SET_ASIDE = `var d=app.activeDocument;var kept=false;
if(${HAS_SELECTION}){try{var ch=d.channels.add();ch.name='${KEEP}';d.selection.store(ch);kept=true;}catch(e){}}
d.activeChannels=d.componentChannels;return {kept:kept};`;

const putBack = (kept: boolean) =>
  `var d=app.activeDocument;${
    kept
      ? `var ch=d.channels.getByName('${KEEP}');d.selection.load(ch);ch.remove();`
      : 'd.selection.deselect();'
  }d.activeChannels=d.componentChannels;return {restored:true};`;

/** The change goes to a saved selection; the live selection is put back as it was. */
async function modifyInto(a: Args, ctx: Parameters<Binding['run']>[1]) {
  const args = modifyArgs(a);
  const kept = ((await script(ctx, SET_ASIDE)) as { kept?: boolean } | undefined)?.kept === true;
  try {
    await must(ctx, M, args);
    const r = await must(ctx, C, { op: 'save', channel_name: a.save_as });
    return withFields(r, { saved_selection: a.save_as });
  } finally {
    await script(ctx, putBack(kept));
  }
}

const modify = bind(
  M,
  async (a, ctx) => (a.save_as === undefined ? ctx.invoke(M, modifyArgs(a)) : modifyInto(a, ctx)),
  { needs: [C] }
);

/** The document's saved selections (alpha channels), read without changing anything. */
export const LIST_SAVED = `var d=app.activeDocument;var out=[];
for(var i=0;i<d.channels.length;i++){var ch=d.channels[i];
if(ch.kind!==ChannelType.COMPONENT)out.push({name:ch.name,kind:String(ch.kind).replace('ChannelType.','').toLowerCase()});}
return {saved_selections:out};`;

export const photoshopSelection: AdapterBindings = {
  modify_selection: Object.fromEntries(
    [...PX_OPS, 'grow', 'similar', 'refine_edge', 'transform'].map((op) => [op, modify])
  ),
  saved_selection: {
    save: bind(C, (a, ctx) => ctx.invoke(C, { op: 'save', channel_name: a.name })),
    load: bind(C, (a, ctx) =>
      ctx.invoke(C, {
        op: 'load',
        channel_name: a.name,
        ...(a.combine !== undefined ? { operation: a.combine } : {}),
      })
    ),
    duplicate: bind(C, (a, ctx) =>
      ctx.invoke(C, {
        op: 'duplicate',
        channel_name: a.name,
        ...(a.new_name !== undefined ? { new_channel_name: a.new_name } : {}),
      })
    ),
    delete: bind(C, (a, ctx) => ctx.invoke(C, { op: 'delete', channel_name: a.name })),
    list: bind(C, async (_a, ctx) => {
      const r = (await script(ctx, LIST_SAVED)) as { saved_selections?: { name: string }[] };
      const list = r?.saved_selections ?? [];
      return ok(
        list.length
          ? `Saved selections: ${list.map((s) => s.name).join(', ')}.`
          : 'No saved selections.',
        { saved_selections: list }
      );
    }),
  },
};
