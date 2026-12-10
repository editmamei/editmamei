/**
 * Old core tool calls as their verb calls (convert.ts). Each returns undefined when the verb would
 * act differently, so the call is kept under its old name.
 */
import { BLEND } from '../../adapters/photoshop-lib.js';
import {
  ltrbRegion,
  keep,
  only,
  pickDefined,
  rest,
  rgbHex,
  to,
  withDocument,
  type Conversion,
} from '../../convert-util.js';
import { GIMP_BLEND } from './gimp.js';

type Args = Record<string, unknown>;

const PS_BLEND: Record<string, string> = Object.fromEntries(
  Object.entries(BLEND).map(([verb, ps]) => [ps, verb])
);
const GIMP_TO_VERB: Record<string, string> = Object.fromEntries(
  Object.entries(GIMP_BLEND).map(([verb, gimp]) => [gimp, verb])
);

/** ps_layer_mask. The fade form (a side and fractions) is the verb's own gradient form. */
function psLayerMask(a: Args) {
  switch (a.op) {
    case 'create':
    case 'delete':
    case 'apply':
      return only(a, ['op']) ? to('layer_mask', { op: a.op }) : undefined;
    case 'gradient':
      return only(a, ['op', 'fade_to', 'start', 'end', 'extent'])
        ? to('layer_mask', {
            op: 'gradient',
            ...pickDefined(a, ['fade_to']),
            ...(a.start !== undefined ? { fade_start: a.start } : {}),
            ...(a.end !== undefined ? { fade_end: a.end } : {}),
            ...(a.extent !== undefined ? { fade_extent: a.extent } : {}),
          })
        : undefined;
  }
  return undefined;
}

function psSelect(a: Args) {
  const combine = a.selection_type !== undefined ? { combine: a.selection_type } : {};
  const feather = a.feather_px !== undefined ? { feather_px: a.feather_px } : {};
  const shaped = ['mode', 'selection_type', 'feather_px'];
  switch (a.mode) {
    case 'all':
    case 'none':
      return only(a, ['mode']) ? to('select', { mode: a.mode }) : undefined;
    case 'inverse':
      return only(a, ['mode']) ? to('select', { mode: 'invert' }) : undefined;
    case 'rectangle': {
      if (!only(a, [...shaped, 'left', 'top', 'right', 'bottom'])) return undefined;
      const region = ltrbRegion(a.left, a.top, a.right, a.bottom);
      return region ? to('select', { mode: a.mode, region, ...combine, ...feather }) : undefined;
    }
    case 'ellipse': {
      if (!only(a, [...shaped, 'left', 'top', 'right', 'bottom', 'anti_alias'])) return undefined;
      const region = ltrbRegion(a.left, a.top, a.right, a.bottom);
      return region
        ? to('select', {
            mode: a.mode,
            region,
            ...pickDefined(a, ['anti_alias']),
            ...combine,
            ...feather,
          })
        : undefined;
    }
    case 'polygon': {
      if (!only(a, [...shaped, 'points', 'anti_alias']) || !Array.isArray(a.points)) {
        return undefined;
      }
      const points = (a.points as { x?: unknown; y?: unknown }[]).map((q) => [q?.x, q?.y]);
      return to('select', {
        mode: 'polygon',
        points,
        ...pickDefined(a, ['anti_alias']),
        ...combine,
        ...feather,
      });
    }
    case 'color_range':
      if (!only(a, [...shaped, 'red', 'green', 'blue', 'fuzziness'])) return undefined;
      return to('select', {
        mode: 'color_range',
        color: rgbHex(a.red, a.green, a.blue),
        ...(a.fuzziness !== undefined ? { fuzziness: a.fuzziness } : {}),
        ...combine,
        ...feather,
      });
    case 'luminance_range':
      if (!only(a, [...shaped, 'luminance', 'lower_limit', 'upper_limit'])) return undefined;
      return to('select', {
        mode: 'luminance_range',
        range: a.luminance,
        ...pickDefined(a, ['lower_limit', 'upper_limit']),
        ...combine,
        ...feather,
      });
    case 'magic_wand':
      if (!only(a, [...shaped, 'x', 'y', 'tolerance', 'anti_alias', 'sample_all_layers'])) {
        return undefined;
      }
      return to('select', {
        mode: 'magic_wand',
        point: [a.x, a.y],
        ...(a.tolerance !== undefined ? { tolerance: a.tolerance } : {}),
        ...pickDefined(a, ['anti_alias', 'sample_all_layers']),
        ...combine,
        ...feather,
      });
    case 'focus_area':
      if (!only(a, [...shaped, 'in_focus_radius', 'soft_mask'])) return undefined;
      return to('select', {
        mode: 'focus_area',
        ...(a.in_focus_radius !== undefined ? { in_focus_px: a.in_focus_radius } : {}),
        ...(a.soft_mask !== undefined ? { soft_edge: a.soft_mask } : {}),
        ...combine,
        ...feather,
      });
  }
  return undefined;
}

function psSetLayer(a: Args) {
  const target = a.layer_name !== undefined ? { layer: a.layer_name } : {};
  switch (a.property) {
    case 'opacity':
      return only(a, ['property', 'layer_name', 'opacity', 'fill_percent']) &&
        (a.opacity !== undefined || a.fill_percent !== undefined)
        ? to('layer', {
            op: 'set',
            ...target,
            ...pickDefined(a, ['opacity']),
            ...(a.fill_percent !== undefined ? { fill_opacity: a.fill_percent } : {}),
          })
        : undefined;
    case 'blend_mode': {
      const mode = PS_BLEND[String(a.blend_mode)];
      return only(a, ['property', 'layer_name', 'blend_mode']) && mode
        ? to('layer', { op: 'set', ...target, blend_mode: mode })
        : undefined;
    }
    case 'visibility':
      return only(a, ['property', 'layer_name', 'visible']) && a.visible !== undefined
        ? to('layer', { op: 'set', ...target, visible: a.visible })
        : undefined;
    case 'locked':
      return only(a, ['property', 'layer_name', 'locked']) && a.locked !== undefined
        ? to('layer', { op: 'set', ...target, locked: a.locked })
        : undefined;
    case 'name':
      return only(a, ['property', 'layer_name', 'name']) && typeof a.name === 'string'
        ? to('layer', { op: 'set', ...target, name: a.name })
        : undefined;
  }
  return undefined;
}

function psGetPreview(a: Args) {
  let region: Record<string, number> | undefined;
  if (a.region !== undefined) {
    const r = a.region as Record<string, unknown>;
    region = ltrbRegion(r.left, r.top, r.right, r.bottom);
    if (!region) return undefined;
  }
  const opts = rest(a, ['max_dimension', 'region', 'quality', 'annotations']);
  return to('preview', {
    ...(a.max_dimension !== undefined ? { max_px: a.max_dimension } : {}),
    ...(region ? { region } : {}),
    // Photoshop's 1-12 JPEG scale onto the verb's 1-100.
    ...(a.quality !== undefined ? { quality: Math.round((Number(a.quality) * 100) / 12) } : {}),
    ...pickDefined(a, ['annotations']),
    ...(opts ? { editor_options: opts } : {}),
  });
}

function gimpExport(a: Args) {
  const isTiff = /\.tiff?$/i.test(String(a.file_path));
  const isPng = /\.png$/i.test(String(a.file_path));
  const used = [
    'image',
    'file_path',
    'overwrite',
    'quality',
    'keep_alpha',
    'tiff_compression',
    'png_compression',
    'lossless',
    'bit_depth',
  ];
  const opts = rest(a, used);
  const base = withDocument('gimp', { image: a.image, file_path: a.file_path });
  return to('export_photo', {
    ...base,
    ...pickDefined(a, ['overwrite', 'quality']),
    // Ignored by the old tool outside .tif, so left off there.
    ...(a.tiff_compression !== undefined && isTiff ? { tiff_compression: a.tiff_compression } : {}),
    // Likewise ignored outside .png.
    ...(a.png_compression !== undefined && isPng ? { png_compression: a.png_compression } : {}),
    ...(a.lossless !== undefined && /.webp$/i.test(String(a.file_path))
      ? { lossless: a.lossless }
      : {}),
    ...(a.bit_depth !== undefined && /.(png|tiff?|psd)$/i.test(String(a.file_path))
      ? { bit_depth: a.bit_depth }
      : {}),
    ...(a.keep_alpha !== undefined ? { transparent: a.keep_alpha } : {}),
    ...(opts ? { editor_options: opts } : {}),
  });
}

function gimpLayer(a: Args) {
  const out = withDocument('gimp', a);
  const allow = (...k: string[]) => only(a, ['image', 'op', ...k]);
  switch (a.op) {
    case 'create': {
      if (!allow('name', 'fill', 'width', 'height')) return undefined;
      const { width, height, ...rest } = out;
      return to('layer', {
        ...rest,
        ...(width !== undefined ? { width_px: width } : {}),
        ...(height !== undefined ? { height_px: height } : {}),
      });
    }
    case 'duplicate':
    case 'delete':
    case 'merge_down':
      return allow('layer') ? to('layer', out) : undefined;
    case 'set': {
      if (!allow('layer', 'name', 'opacity', 'visible', 'mode', 'blend_space')) return undefined;
      if (out.mode !== undefined) {
        const mode = GIMP_TO_VERB[String(out.mode)];
        if (!mode) return undefined;
        out.blend_mode = mode;
        delete out.mode;
      }
      return to('layer', out);
    }
    case 'reorder': {
      // The verb's top is the top of the document, out of any group: old to_top_level. The old
      // default, the top of the layer's own group, needs the group's name, so it stays an old call.
      const { to_top_level: _top, ...rest } = out;
      if (!allow('layer', 'position', 'to_top_level') || (a.position ?? 0) !== 0) return undefined;
      if (a.to_top_level === true) return to('layer', { ...rest, position: 'top' });
      return keep(
        'gimp_layer',
        "position 0 is the top of the layer's own group; the verb's top leaves any group. For a layer in a group, use layer reorder position inside, relative_to that group. It still runs as is"
      );
    }
    case 'flatten':
      // GIMP's own flatten refuses on hidden layers unless told to discard them.
      return allow('discard_hidden')
        ? to('layer', {
            document: out.document,
            op: 'flatten',
            discard_hidden: a.discard_hidden ?? false,
          })
        : undefined;
    case 'create_group':
      return allow('name') ? to('layer', { ...out, op: 'group' }) : undefined;
  }
  return undefined;
}

function psExport(a: Args) {
  const path = String(a.output_path ?? '');
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase();
  const format = ext === 'jpg' || ext === 'jpeg' ? 'jpeg' : ext;
  if (!path || !format || format !== a.format || !['jpeg', 'png', 'pdf'].includes(format)) {
    return undefined;
  }
  const own = ['format', 'output_path', 'overwrite', 'long_edge_px', 'ppi', 'convert_to_srgb'];
  if (format === 'png') own.push('transparent_background', 'compression');
  else own.push('quality');
  const opts = rest(a, own);
  return to('export_photo', {
    file_path: path,
    ...pickDefined(a, ['quality', 'overwrite', 'long_edge_px', 'ppi']),
    ...(a.convert_to_srgb !== undefined
      ? { color_profile: a.convert_to_srgb ? 'srgb' : 'keep' }
      : {}),
    ...(a.transparent_background !== undefined && format === 'png'
      ? { transparent: a.transparent_background }
      : {}),
    ...(a.compression !== undefined && format === 'png' ? { png_compression: a.compression } : {}),
    ...(opts ? { editor_options: opts } : {}),
  });
}

function psSavePsd(a: Args) {
  const path = String(a.output_path ?? '');
  if (!/\.psd$/i.test(path)) return undefined;
  const opts = rest(a, [
    'output_path',
    'overwrite',
    'maximize_compatibility',
    'keep_scene_channels',
  ]);
  return to('export_photo', {
    file_path: path,
    ...pickDefined(a, ['overwrite', 'maximize_compatibility', 'keep_scene_channels']),
    ...(opts ? { editor_options: opts } : {}),
  });
}

function psOpenDocument(a: Args) {
  const opts = rest(a, ['file_path', 'bit_depth', 'suppress_dialogs']);
  return to('open_photo', {
    file_path: a.file_path,
    editor: 'photoshop',
    ...pickDefined(a, ['bit_depth', 'suppress_dialogs']),
    ...(opts ? { editor_options: opts } : {}),
  });
}

function gimpOpenDocument(a: Args) {
  if (!only(a, ['file_path', 'precision'])) return undefined;
  // keep is GIMP's default: the file's own precision.
  const depth = { '16': 16, '32': 32 }[String(a.precision)];
  if (a.precision !== undefined && a.precision !== 'keep' && !depth) return undefined;
  return to('open_photo', {
    file_path: a.file_path,
    editor: 'gimp',
    ...(depth ? { bit_depth: depth } : {}),
  });
}

function psCloseDocument(a: Args) {
  // A document named by name has no id here; the verb takes its id.
  if (!only(a, ['id', 'save', 'overwrite'])) return undefined;
  return to('close_photo', {
    ...(a.id !== undefined ? { document: `ps:${String(a.id)}` } : {}),
    ...pickDefined(a, ['save', 'overwrite']),
  });
}

function psInspect(a: Args) {
  switch (a.what) {
    case 'layer_tree':
      return only(a, ['what']) ? to('inspect', { what: 'layers' }) : undefined;
    case 'history':
      return only(a, ['what']) ? to('inspect', { what: 'history' }) : undefined;
    case 'selection_info':
      return only(a, ['what']) ? to('inspect', { what: 'selection' }) : undefined;
    case 'fonts':
      return only(a, ['what', 'filter']) ? to('inspect', { ...a }) : undefined;
    case 'metadata': {
      if (!only(a, ['what', 'sections'])) return undefined;
      const s = a.sections;
      // The document section alone is the verb's document read.
      if (Array.isArray(s) && s.length === 1 && s[0] === 'document') {
        return to('inspect', { what: 'document' });
      }
      return to('inspect', { what: 'metadata', ...(s !== undefined ? { sections: s } : {}) });
    }
  }
  return undefined;
}

/**
 * gimp_select's shapes. It saved the shape as the channel `name` (default "Selection"), which the
 * verb layer keeps itself, so a call naming one, copying one, or drawing a gradient stays as is.
 * Its tolerance default was 15 where the verb's is 32, and it sampled the composite by default.
 */
function gimpSelect(a: Args) {
  if (a.name !== undefined || a.source !== undefined) return undefined;
  const doc = withDocument('gimp', { image: a.image });
  const shape = pickDefined(a, ['feather_px', 'invert']);
  const combine = a.combine !== undefined ? { combine: a.combine } : {};
  const base = ['image', 'mode', 'name', 'combine', 'feather_px', 'invert'];
  const region = () => {
    const [x, y, width, height] = [a.x, a.y, a.width, a.height].map(Number);
    return [x, y, width, height].every(Number.isFinite) && width > 0 && height > 0
      ? { x, y, width, height }
      : undefined;
  };
  switch (a.mode) {
    case 'all':
      return only(a, base) ? to('select', { ...doc, mode: 'all' }) : undefined;
    case 'rectangle':
    case 'ellipse': {
      const r = region();
      return r && only(a, [...base, 'x', 'y', 'width', 'height'])
        ? to('select', { ...doc, mode: a.mode, region: r, ...combine, ...shape })
        : undefined;
    }
    case 'polygon':
      return only(a, [...base, 'points'])
        ? to('select', { ...doc, mode: 'polygon', points: a.points, ...combine, ...shape })
        : undefined;
    case 'color_range':
      // A sample point instead of a color has no verb form; the 0-255 threshold is the verb's 0-200.
      return typeof a.color === 'string' && only(a, [...base, 'color', 'threshold'])
        ? to('select', {
            ...doc,
            mode: 'color_range',
            color: a.color,
            fuzziness: (Number(a.threshold ?? 15) * 200) / 255,
            ...combine,
            ...shape,
          })
        : undefined;
    case 'magic_wand':
      // With sample_merged false the old tool read the named layer, which the verb cannot name.
      return a.sample_merged !== false &&
        a.layer === undefined &&
        a.layer_id === undefined &&
        only(a, [...base, 'x', 'y', 'threshold', 'sample_merged'])
        ? to('select', {
            ...doc,
            mode: 'magic_wand',
            point: [a.x, a.y],
            tolerance: a.threshold ?? 15,
            sample_all_layers: true,
            ...combine,
            ...shape,
          })
        : undefined;
    case 'alpha':
      return typeof a.layer === 'string' && only(a, [...base, 'layer'])
        ? to('select', { ...doc, mode: 'layer_pixels', layer: a.layer, ...combine, ...shape })
        : undefined;
  }
  return undefined;
}

/** ps_group's create, ungroup and delete; the verb's call is itself the confirmation. */
function psGroup(a: Args) {
  if (a.op === 'create') {
    return only(a, ['op', 'name', 'layers'])
      ? to('layer', { op: 'group', ...pickDefined(a, ['name', 'layers']) })
      : undefined;
  }
  if (a.op === 'ungroup' || a.op === 'delete') {
    return only(a, ['op', 'name', 'confirm']) && a.confirm === true && typeof a.name === 'string'
      ? to('layer', { op: a.op, layer: a.name })
      : undefined;
  }
  return undefined;
}

/** ps_select_subject and ps_select_sky: the same AI selection, the verb's mode. */
const aiSelect = (mode: 'subject' | 'sky') => (a: Args) =>
  only(a, ['selection_type', 'sample_all_layers'])
    ? to('select', {
        mode,
        ...(a.selection_type ? { combine: a.selection_type } : {}),
        ...pickDefined(a, ['sample_all_layers']),
      })
    : undefined;

export const CORE_CONVERSIONS: Record<string, Conversion> = {
  ps_layer_mask: psLayerMask,
  ps_select: psSelect,
  ps_set_layer: psSetLayer,
  ps_get_preview: psGetPreview,
  gimp_export: gimpExport,
  gimp_layer: gimpLayer,
  ps_export: psExport,
  ps_save_psd: psSavePsd,
  ps_open_document: psOpenDocument,
  gimp_open_document: gimpOpenDocument,
  ps_close_document: psCloseDocument,
  ps_inspect: psInspect,
  ps_group: psGroup,
  gimp_select: gimpSelect,
  ps_select_subject: aiSelect('subject'),
  ps_select_sky: aiSelect('sky'),
};
