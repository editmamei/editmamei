/** Where each old op value of the tools the text and drawing verbs replace went; see ../../old-values.ts. */
import type { OldValueHome } from '../../old-values.js';

const TEXT_SET: OldValueHome = { verb: 'text', op: 'set' };

export const TEXT_OLD_VALUES: Record<string, OldValueHome> = {
  // ── text ──
  'ps_text.op=set_content': TEXT_SET,
  'ps_text.op=set_font': TEXT_SET,
  'ps_text.op=set_color': TEXT_SET,
  'ps_text.op=set_alignment': TEXT_SET,
  'gimp_text.op=set_content': TEXT_SET,
  'gimp_text.op=set_font': TEXT_SET,
  'gimp_text.op=set_color': TEXT_SET,
  'gimp_text.op=set_alignment': TEXT_SET,
  'gimp_text.op=set_box': TEXT_SET,

  // ── path ──
  'ps_path.op=create_from_selection': { verb: 'path', op: 'from_selection' },
  'ps_path.op=load_as_selection': { verb: 'path', op: 'to_selection' },
  'ps_path.op=create_from_placement': {
    retired:
      'placement went with the removed local models; path create takes points read from a preview or a find_objects box.',
  },
  'ps_path.op=save': {
    retired:
      'A path the verb makes is saved under its name as it is made, and stroke, fill and to_selection use the unsaved work path when no path is named, so nothing needs saving first.',
  },
  'ps_path.op=set_clipping': { verb: 'path', op: 'clip' },

  // ── paint ──
  'ps_apply_brush_stroke.tool=healing_brush': { verb: 'retouch', op: 'heal' },
  'ps_apply_brush_stroke.tool=clone_stamp': { verb: 'retouch', op: 'clone' },
  'ps_apply_brush_stroke.tool=pattern_stamp': {
    retired:
      'It paints whatever pattern is current in Photoshop, which no verb can choose or see, so its result can’t be predicted.',
  },
  'ps_apply_brush_stroke.tool=history_brush': {
    retired:
      'It paints from a history state the verb calls never name; history restore and checkpoints are the way back.',
  },
  'ps_apply_brush_stroke.tool=art_history_brush': {
    retired:
      'It paints a stylized copy of a history state the verb calls never name, and its strokes can’t be predicted.',
  },
  'ps_apply_brush_stroke.tool=color_replacement': {
    retired:
      'Recoloring by brush bakes the change into the pixels; select by color, then add_adjustment hue_saturation, does it as an editable layer.',
  },
  'ps_apply_brush_stroke.tool=background_eraser': {
    retired:
      'Erasing by sampled color destroys pixels; select by color, then a layer_mask, hides the same area and can be undone.',
  },
};
