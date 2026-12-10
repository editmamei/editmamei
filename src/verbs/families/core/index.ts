import type { Family } from '../index.js';
import { CORE_CONVERSIONS } from './conversions.js';
import { gimpCore } from './gimp.js';
import { CORE_OLD_VALUES } from './old-values.js';
import { photocraftCore } from './photocraft.js';
import { photoshopCore } from './photoshop.js';
import { CORE_FAMILY_VERBS } from './spec.js';

export const coreFamily: Family = {
  verbs: CORE_FAMILY_VERBS,
  bindings: { photoshop: photoshopCore, gimp: gimpCore, photocraft: photocraftCore },
  oldValues: CORE_OLD_VALUES,
  conversions: CORE_CONVERSIONS,
  oldFields: {
    'pc_add_adjustment_layer.settings': {
      later: 'add_adjustment',
      note: 'Each type’s fields on add_adjustment; PhotoCraft’s own settings wait for a live check (2.x).',
    },
    'pc_add_adjustment_layer.opacity': {
      later: 'add_adjustment',
      note: 'PhotoCraft’s layer opacity waits for a live check (2.x).',
    },
    'pc_add_adjustment_layer.blend_mode': {
      later: 'add_adjustment',
      note: 'PhotoCraft’s blend modes wait for a live check (2.x).',
    },
    'pc_add_adjustment_layer.mask': {
      later: 'add_adjustment',
      note: 'PhotoCraft’s adjustment masks wait for a live check (2.x).',
    },
    'pc_get_preview.view': {
      later: 'preview',
      note: 'PhotoCraft’s preview views wait for a live check (2.x).',
    },
    'pc_get_preview.max_side': {
      later: 'preview',
      note: 'PhotoCraft’s preview size waits for a live check (2.x).',
    },
    'pc_select.exclude_point': {
      later: 'select',
      note: 'PhotoCraft’s selections wait for a live check (2.x).',
    },
    'pc_select.box': {
      later: 'select',
      note: 'PhotoCraft’s box selection waits for a live check (2.x).',
    },
    'pc_select.operation': {
      later: 'select',
      note: 'PhotoCraft’s add and subtract wait for a live check (2.x).',
    },
    'gimp_add_adjustment.filter_id': { verb: 'add_adjustment', field: 'edit' },
    'gimp_add_adjustment.threshold': {
      verb: 'add_effect',
      field: 'threshold',
      note: 'GIMP sharpen moved to add_effect type=sharpen.',
    },
    'ps_add_adjustment_layer.pos_levels': { verb: 'add_adjustment', field: 'levels_count' },
    'ps_add_adjustment_layer.gm_tint_color_hex': {
      verb: 'add_adjustment',
      field: 'stops',
      note: 'The tint gradient is three stops: black at 0, the color at 50, white at 100.',
    },
    'ps_add_adjustment_layer.cl_lut_type': {
      retired:
        'Only 3D LUTs (.cube and .3dl), the old default, load; abstract and device-link profiles are color management outside add_adjustment.',
    },
    'ps_add_adjustment_layer.bw_tint_hue': {
      verb: 'add_adjustment',
      field: 'tint',
      note: 'The tint is one color, "#rrggbb", in place of hue and saturation.',
    },
    'ps_add_adjustment_layer.bw_tint_saturation': {
      verb: 'add_adjustment',
      field: 'tint',
      note: 'The tint is one color, "#rrggbb", in place of hue and saturation.',
    },
    'ps_add_adjustment_layer.curves_preset': {
      verb: 'add_adjustment',
      field: 'preset',
      note: 'sCurveLight, sCurveMedium and sCurveStrong are s_curve_light, s_curve_medium and s_curve_strong.',
    },
    'ps_group.confirm': {
      verb: 'layer',
      field: 'layer',
      note: 'ungroup names the group in layer and is itself the confirmation; there is no flag to leave off.',
    },
    'ps_export.compression': {
      verb: 'export_photo',
      field: 'png_compression',
      note: '.png only, 0-9.',
    },
    'gimp_open_document.precision': {
      verb: 'open_photo',
      field: 'bit_depth',
      note: 'precision "16" and "32" are bit_depth 16 and 32; "keep" is leaving it out.',
    },
    'ps_group.into_active_group': {
      verb: 'layer',
      field: 'group',
      note: 'Nesting in the active group needs its name: group names the group to go inside.',
    },
    'ps_add_adjustment_layer.into_active_group': {
      verb: 'add_adjustment',
      field: 'group',
      note: 'Nesting in the active group needs its name: group names the group to go inside.',
    },
    'ps_document.name': {
      retired:
        'It named the document for ps_document op=activate, which is retired: every verb call names its document.',
    },
    'ps_add_adjustment_layer.cm_gray_from_r': {
      verb: 'add_adjustment',
      field: 'gray',
      note: 'With monochrome true, gray.red is the red share.',
    },
    'ps_add_adjustment_layer.cm_gray_from_g': {
      verb: 'add_adjustment',
      field: 'gray',
      note: 'With monochrome true, gray.green is the green share.',
    },
    'ps_add_adjustment_layer.cm_gray_from_b': {
      verb: 'add_adjustment',
      field: 'gray',
      note: 'With monochrome true, gray.blue is the blue share.',
    },
    'ps_add_adjustment_layer.cm_gray_constant': {
      verb: 'add_adjustment',
      field: 'gray',
      note: 'With monochrome true, gray.constant is the constant.',
    },
    'gimp_add_adjustment.black_level': {
      verb: 'add_adjustment',
      field: 'offset',
      note: 'exposure only: offset is minus the black level times two to the power of the exposure.',
    },
    'gimp_layer.parent_group': {
      verb: 'layer',
      field: 'relative_to',
      note: 'reorder with position inside: relative_to names the group.',
    },
    'gimp_layer.to_top_level': {
      verb: 'layer',
      field: 'position',
      note: 'reorder position top: out of any group, to the top of the document. The top of its own group is position inside, relative_to that group.',
    },
    'gimp_select.name': {
      verb: 'saved_selection',
      field: 'name',
      note: 'select makes the selection; saved_selection op=save keeps it under a name.',
    },
    'gimp_select.source': {
      verb: 'saved_selection',
      field: 'name',
      note: 'mode channel copied a saved selection: saved_selection op=load.',
    },
    'gimp_select.threshold': {
      verb: 'select',
      field: 'tolerance',
      note: 'magic_wand tolerance, 0-255; color_range takes fuzziness, 0-200, the same range rescaled.',
    },
    'gimp_select.sample_merged': {
      verb: 'select',
      field: 'sample_all_layers',
      note: 'magic_wand: the same switch.',
    },
    'gimp_select.x1': {
      verb: 'layer_mask',
      field: 'to',
      note: 'gradient: the fully hidden point.',
    },
    'gimp_select.y1': {
      verb: 'layer_mask',
      field: 'to',
      note: 'gradient: the fully hidden point.',
    },
    'gimp_select.x2': {
      verb: 'layer_mask',
      field: 'from',
      note: 'gradient: the fully shown point.',
    },
    'gimp_select.y2': {
      verb: 'layer_mask',
      field: 'from',
      note: 'gradient: the fully shown point.',
    },
    'gimp_select.cx': {
      verb: 'layer_mask',
      field: 'center',
      note: 'radial gradient: fully shown here.',
    },
    'gimp_select.cy': {
      verb: 'layer_mask',
      field: 'center',
      note: 'radial gradient: fully shown here.',
    },
    'gimp_select.radius': {
      verb: 'layer_mask',
      field: 'radius_px',
      note: 'radial gradient: fully hidden at this distance.',
    },
    'gimp_layer_mask.channel': {
      verb: 'saved_selection',
      field: 'name',
      note: 'saved_selection op=load makes it the selection; layer_mask create source selection masks from it.',
    },
    'pc_select.point': {
      retired: 'Only object selection took it, and it used the removed local mask model.',
    },
    'pc_select.label': {
      retired: 'Only object selection took it, and it used the removed local mask model.',
    },
    'ps_select_by_reference.label': {
      retired:
        'The whole tool is retired (its named regions came from the removed mask recipes); select mode=named_object takes a label.',
    },
  },
  discriminators: { gimp_layer: 'op', ps_select_by_reference: 'target' },
};
