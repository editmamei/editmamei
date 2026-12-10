/**
 * Old selection tool calls as their verb calls (convert.ts). Each returns undefined when the verb
 * would act differently, so the call is kept under its old name.
 */
import { only, to, withDocument, type Conversion } from '../../convert-util.js';
import { PX_OPS } from './spec.js';

type Args = Record<string, unknown>;

const set = (out: Args, key: string, v: unknown) => {
  if (v !== undefined) out[key] = v;
};

function psModifySelection(a: Args) {
  const op = String(a.op);
  const out: Args = { op };
  if (op === 'feather') {
    if (!only(a, ['op', 'radius_px'])) return undefined;
    set(out, 'px', a.radius_px);
  } else if ((PX_OPS as readonly string[]).includes(op)) {
    // border ignored at_canvas_bounds.
    if (!only(a, ['op', 'amount', 'at_canvas_bounds'])) return undefined;
    set(out, 'px', a.amount);
    if (op !== 'border') set(out, 'at_canvas_bounds', a.at_canvas_bounds);
  } else if (op === 'grow' || op === 'similar') {
    if (!only(a, ['op', 'tolerance', 'anti_alias'])) return undefined;
    set(out, 'tolerance', a.tolerance);
    set(out, 'anti_alias', a.anti_alias);
  } else if (op === 'refine_edge') {
    const fields = ['smooth', 'feather', 'contrast', 'shift_edge', 'radius', 'decontaminate'];
    if (!only(a, ['op', ...fields])) return undefined;
    set(out, 'smoothness', a.smooth);
    set(out, 'feather_px', a.feather);
    set(out, 'contrast', a.contrast);
    set(out, 'shift_edge', a.shift_edge);
    set(out, 'edge_radius_px', a.radius);
    set(out, 'decontaminate', a.decontaminate);
  } else if (op === 'transform') {
    const fields = ['scale_x_percent', 'scale_y_percent', 'rotate_degrees', 'offset_x', 'offset_y'];
    if (!only(a, ['op', ...fields])) return undefined;
    set(out, 'width_percent', a.scale_x_percent);
    set(out, 'height_percent', a.scale_y_percent);
    set(out, 'angle_degrees', a.rotate_degrees);
    if (a.offset_x !== undefined || a.offset_y !== undefined)
      out.by = [a.offset_x ?? 0, a.offset_y ?? 0];
  } else return undefined;
  return to('modify_selection', out);
}

/**
 * gimp_modify_selection names its channel; the verb changes the current selection, which the
 * engine tracks itself. Only deleting a named channel means the same thing.
 */
function gimpModifySelection(a: Args) {
  if (a.op !== 'delete' || !only(a, ['image', 'op', 'channel'])) return undefined;
  return to(
    'saved_selection',
    withDocument('gimp', { image: a.image, op: 'delete', name: a.channel })
  );
}

function psSelectionChannel(a: Args) {
  const op = String(a.op);
  if (op === 'save' || op === 'delete') {
    return only(a, ['op', 'channel_name'])
      ? to('saved_selection', { op, name: a.channel_name })
      : undefined;
  }
  if (op === 'duplicate') {
    if (!only(a, ['op', 'channel_name', 'new_channel_name'])) return undefined;
    const out: Args = { op, name: a.channel_name };
    set(out, 'new_name', a.new_channel_name);
    return to('saved_selection', out);
  }
  if (op === 'load') {
    if (!only(a, ['op', 'channel_name', 'operation'])) return undefined;
    const out: Args = { op, name: a.channel_name };
    set(out, 'combine', a.operation);
    return to('saved_selection', out);
  }
  return undefined;
}

export const SELECTION_CONVERSIONS: Record<string, Conversion> = {
  ps_modify_selection: psModifySelection,
  gimp_modify_selection: gimpModifySelection,
  ps_selection_channel: psSelectionChannel,
};
