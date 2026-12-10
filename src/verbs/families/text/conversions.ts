/**
 * Old text and drawing calls as their verb calls, where the verb does exactly the same. A call is
 * kept under its old name when it differs: an old text size in points (the verb's is pixels, and
 * the ppi isn't known here), Photoshop's old text position (the baseline, where the verb's is the
 * layer's top-left corner), and old path strokes and fills (on a copy of the layer, where the verb
 * paints a new layer).
 */
import {
  keep,
  ltrbRegion,
  only,
  rgbHex,
  to,
  withDocument,
  type Conversion,
} from '../../convert-util.js';
import { PAINT_TOOLS } from './spec.js';

type Args = Record<string, unknown>;

const OLD_ALIGN: Record<string, string> = {
  LEFT: 'left',
  CENTER: 'center',
  RIGHT: 'right',
  FULLYJUSTIFIED: 'justify',
};

/** An {r, g, b} or {red, green, blue} color as "#rrggbb", when it is one. */
function hex(c: unknown, keys: [string, string, string]): string | undefined {
  if (!c || typeof c !== 'object') return undefined;
  const o = c as Args;
  const v = keys.map((k) => Number(o[k]));
  return v.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
    ? rgbHex(v[0], v[1], v[2])
    : undefined;
}

const RGB: [string, string, string] = ['r', 'g', 'b'];
const RED_GREEN_BLUE: [string, string, string] = ['red', 'green', 'blue'];

/** The old heal and clone strokes, as retouch heal and clone along the same points. */
function psSampledStroke(a: Args) {
  const own = [
    'tool',
    'path',
    'brush_size',
    'brush_preset',
    'hardness_pct',
    'opacity_pct',
    'flow_pct',
    'source_point',
    'foreground_color',
    'apply_to_active_layer',
  ];
  if (!only(a, own) || !Array.isArray(a.path)) return undefined;
  const anchors = a.path as Args[];
  if (anchors.length === 0 || anchors.some((p) => !p || 'in' in p || 'out' in p)) return undefined;
  const src = a.source_point as Args | undefined;
  // Another layer to sample from has no place on a Photoshop stroke.
  if (!src || typeof src.x !== 'number' || typeof src.y !== 'number' || src.layer_name) {
    return undefined;
  }
  const [x0, y0] = [Number(anchors[0].x), Number(anchors[0].y)];
  return to('retouch', {
    op: a.tool === 'healing_brush' ? 'heal' : 'clone',
    points: anchors.map((p) => [p.x, p.y]),
    offset_px: [src.x - x0, src.y - y0],
    size_px: a.brush_size,
    ...(a.hardness_pct !== undefined ? { hardness_pct: a.hardness_pct } : {}),
    ...(a.opacity_pct !== undefined ? { opacity: a.opacity_pct } : {}),
    ...(a.flow_pct !== undefined ? { flow: a.flow_pct } : {}),
    ...(a.brush_preset !== undefined ? { brush: a.brush_preset } : {}),
    ...(a.apply_to_active_layer !== undefined ? { in_place: a.apply_to_active_layer } : {}),
  });
}

/** The old text-on-object warp styles as the text verb's: warpArcLower is arc_lower. */
const OLD_WARP: Record<string, string> = {
  warpArc: 'arc',
  warpArcUpper: 'arc_upper',
  warpArcLower: 'arc_lower',
  warpArch: 'arch',
  warpFlag: 'flag',
  warpWave: 'wave',
  warpRise: 'rise',
  warpBulge: 'bulge',
  warpInflate: 'inflate',
};

/**
 * The old text-on-object tool: text create on the object by name, sized to a share of its width
 * and warped (warpArc with bend 30 unless it said otherwise).
 */
function psAddTextToObject(a: Args) {
  const finder = ['object_threshold', 'max_dimension'];
  const own = ['text', 'label', 'warp_style', 'bend', 'fill', 'font', 'color', ...finder];
  if (!only(a, own) || typeof a.text !== 'string' || typeof a.label !== 'string') return undefined;
  const style = (a.warp_style as string | undefined) ?? 'warpArc';
  if (style !== 'none' && !OLD_WARP[style]) return undefined;
  const color = a.color === undefined ? undefined : hex(a.color, RED_GREEN_BLUE);
  if (a.color !== undefined && !color) return undefined;
  return to('text', {
    op: 'create',
    text: a.text,
    on_object: {
      label: a.label,
      ...(a.fill !== undefined ? { width_share: a.fill } : {}),
      ...(a.object_threshold !== undefined ? { min_confidence: a.object_threshold } : {}),
      ...(a.max_dimension !== undefined ? { max_px: a.max_dimension } : {}),
    },
    ...(style !== 'none' ? { warp: { style: OLD_WARP[style], bend: a.bend ?? 30 } } : {}),
    ...(a.font !== undefined ? { font: a.font } : {}),
    ...(color ? { color } : {}),
  });
}

export const TEXT_CONVERSIONS: Record<string, Conversion> = {
  ps_add_text_to_object: psAddTextToObject,
  ps_text(a) {
    // Only a color change leaves the layer where it was in both forms.
    if (a.op !== 'set_color' || !only(a, ['op', 'red', 'green', 'blue'])) return undefined;
    const color = hex(a, RED_GREEN_BLUE);
    return color ? to('text', { op: 'set', color }) : undefined;
  },
  gimp_text(a) {
    const out = withDocument('gimp', a);
    const set = (k: string[]) => only(a, ['image', 'op', 'layer', ...k]);
    const base = {
      ...(out.document !== undefined ? { document: out.document } : {}),
      op: 'set',
      ...(a.layer !== undefined ? { layer: a.layer } : {}),
    };
    switch (a.op) {
      case 'set_content':
        return set(['text']) ? to('text', { ...base, text: a.text }) : undefined;
      case 'set_color': {
        const color = set(['red', 'green', 'blue']) ? hex(a, RED_GREEN_BLUE) : undefined;
        return color ? to('text', { ...base, color }) : undefined;
      }
      case 'set_alignment': {
        const align = OLD_ALIGN[String(a.alignment)];
        return set(['alignment']) && align ? to('text', { ...base, align }) : undefined;
      }
      case 'set_box': {
        const box = a.box as { width?: unknown; height?: unknown } | undefined;
        if (!set(['box', 'fit', 'min_size']) || typeof box?.width !== 'number') return undefined;
        return to('text', {
          ...base,
          box: { width: box.width, ...(box.height !== undefined ? { height: box.height } : {}) },
          ...(a.fit !== undefined ? { fit: a.fit } : {}),
          ...(a.min_size !== undefined ? { min_size_px: a.min_size } : {}),
        });
      }
      case 'set_font':
        // A size is in points; without one, the font alone changes.
        return set(['font_name']) && typeof a.font_name === 'string'
          ? to('text', { ...base, font: a.font_name })
          : undefined;
    }
    return undefined;
  },
  ps_shape(a) {
    if (a.placement !== undefined || a.into_active_group === true) return undefined;
    const fill = a.fill_color === undefined ? '#000000' : hex(a.fill_color, RGB);
    if (!fill) return undefined;
    if (a.type === 'line') {
      const own = ['type', 'start_x', 'start_y', 'end_x', 'end_y', 'weight', 'fill_color'];
      if (!only(a, [...own, 'into_active_group'])) return undefined;
      const ends = [a.start_x, a.start_y, a.end_x, a.end_y].map(Number);
      if (!ends.every(Number.isFinite)) return undefined;
      return to('shape', {
        op: 'line',
        points: [
          [ends[0], ends[1]],
          [ends[2], ends[3]],
        ],
        stroke: fill,
        stroke_px: a.weight ?? 4,
      });
    }
    if (a.type !== 'rectangle' && a.type !== 'ellipse') return undefined;
    const own = ['type', 'left', 'top', 'right', 'bottom', 'fill_color', 'into_active_group'];
    const extra = a.type === 'rectangle' ? ['corner_radius'] : [];
    if (!only(a, [...own, ...extra, 'stroke_width', 'stroke_color'])) return undefined;
    const region = ltrbRegion(a.left, a.top, a.right, a.bottom);
    if (!region) return undefined;
    const width = Number(a.stroke_width ?? 0);
    const stroke = a.stroke_color === undefined ? '#000000' : hex(a.stroke_color, RGB);
    if (width > 0 && !stroke) return undefined;
    return to('shape', {
      op: a.type,
      region,
      fill,
      ...(width > 0 ? { stroke, stroke_px: width } : {}),
      ...(a.type === 'rectangle' && a.corner_radius !== undefined
        ? { corner_radius_px: a.corner_radius }
        : {}),
    });
  },
  ps_path(a) {
    const named = typeof a.name === 'string' ? { path: a.name } : {};
    switch (a.op) {
      case 'create_from_selection':
        return only(a, ['op', 'tolerance'])
          ? to('path', {
              op: 'from_selection',
              ...(a.tolerance !== undefined ? { tolerance_px: a.tolerance } : {}),
            })
          : undefined;
      case 'load_as_selection':
        if (!only(a, ['op', 'name', 'operation', 'feather', 'anti_alias'])) return undefined;
        return to('path', {
          op: 'to_selection',
          ...named,
          ...(a.operation !== undefined ? { combine: a.operation } : {}),
          ...(a.feather !== undefined ? { feather_px: a.feather } : {}),
          ...(a.anti_alias !== undefined ? { anti_alias: a.anti_alias } : {}),
        });
      case 'set_clipping':
        return typeof a.name === 'string' && only(a, ['op', 'name', 'flatness'])
          ? to('path', {
              op: 'clip',
              path: a.name,
              ...(a.flatness !== undefined ? { flatness: a.flatness } : {}),
            })
          : undefined;
      case 'stroke':
        // The old stroke painted with the brush as it was set: current_brush for the brush,
        // the tool itself for another.
        if (!only(a, ['op', 'name', 'tool', 'apply_to_active_layer'])) return undefined;
        if (!(PAINT_TOOLS as readonly string[]).includes(String(a.tool ?? 'brush'))) {
          return undefined;
        }
        return to('path', {
          op: 'stroke',
          ...named,
          ...(a.name !== undefined ? { path: a.name } : {}),
          ...(a.tool === undefined || a.tool === 'brush'
            ? { current_brush: true }
            : { tool: a.tool }),
          ...(a.apply_to_active_layer !== undefined ? { in_place: a.apply_to_active_layer } : {}),
        });
      case 'fill': {
        const own = ['op', 'name', 'color', 'opacity', 'mode', 'feather', 'anti_alias'];
        if (!only(a, [...own, 'apply_to_active_layer'])) return undefined;
        let color: string | undefined;
        if (a.color !== undefined) {
          color = hex(a.color, RED_GREEN_BLUE);
          if (!color) return undefined;
        }
        return to('path', {
          op: 'fill',
          ...(a.name !== undefined ? { path: a.name } : {}),
          ...(color ? { color } : {}),
          ...(a.opacity !== undefined ? { opacity: a.opacity } : {}),
          ...(a.mode !== undefined ? { blend_mode: a.mode } : {}),
          ...(a.feather !== undefined ? { feather_px: a.feather } : {}),
          ...(a.anti_alias !== undefined ? { anti_alias: a.anti_alias } : {}),
          ...(a.apply_to_active_layer !== undefined ? { in_place: a.apply_to_active_layer } : {}),
        });
      }
      case 'list':
        return only(a, ['op']) ? to('path', { op: 'list' }) : undefined;
      case 'delete':
        return only(a, ['op', 'name']) ? to('path', { op: 'delete', ...named }) : undefined;
    }
    return undefined;
  },
  ps_guides(a) {
    switch (a.op) {
      case 'add':
        return only(a, ['op', 'orientation', 'position'])
          ? to('guides', { op: 'add', orientation: a.orientation, position_px: a.position })
          : undefined;
      case 'layout':
        return only(a, ['op', 'columns', 'rows'])
          ? to('guides', {
              op: 'layout',
              ...(a.columns !== undefined ? { columns: a.columns } : {}),
              ...(a.rows !== undefined ? { rows: a.rows } : {}),
            })
          : undefined;
      case 'clear':
        return only(a, ['op']) ? to('guides', { op: 'clear' }) : undefined;
    }
    return undefined;
  },
  ps_apply_brush_stroke(a) {
    if (a.tool === 'healing_brush' || a.tool === 'clone_stamp') return psSampledStroke(a);
    if (!(PAINT_TOOLS as readonly string[]).includes(String(a.tool))) return undefined;
    const own = [
      'brush_preset',
      'tool',
      'path',
      'brush_size',
      'foreground_color',
      'hardness_pct',
      'opacity_pct',
      'flow_pct',
      'closed',
      'jitter_px',
      'apply_to_active_layer',
    ];
    if (!only(a, own) || !Array.isArray(a.path)) return undefined;
    // A smooth anchor's in and out go to handles; one alone was a sharp corner, as before.
    const anchors = a.path as Args[];
    const pair = (v: unknown) =>
      Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === 'number');
    if (anchors.some((p) => !p || typeof p !== 'object')) return undefined;
    if (
      anchors.some(
        (p) => (p.in !== undefined && !pair(p.in)) || (p.out !== undefined && !pair(p.out))
      )
    ) {
      return undefined;
    }
    const curved = anchors.some((p) => p.in !== undefined && p.out !== undefined);
    // Color is the brush's and the pencil's; the other tools ignored it.
    let color: string | undefined;
    if (a.foreground_color !== undefined && (a.tool === 'brush' || a.tool === 'pencil')) {
      color = hex(a.foreground_color, RED_GREEN_BLUE);
      if (!color) return undefined;
    }
    return to('paint', {
      tool: a.tool,
      points: anchors.map((p) => [p.x, p.y]),
      ...(curved
        ? {
            handles: anchors.map((p) =>
              p.in !== undefined && p.out !== undefined ? { in: p.in, out: p.out } : {}
            ),
          }
        : {}),
      size_px: a.brush_size,
      ...(color ? { color } : {}),
      ...(a.hardness_pct !== undefined ? { hardness: a.hardness_pct } : {}),
      ...(a.opacity_pct !== undefined ? { opacity: a.opacity_pct } : {}),
      ...(a.flow_pct !== undefined ? { flow: a.flow_pct } : {}),
      ...(a.brush_preset !== undefined ? { brush: a.brush_preset } : {}),
      ...(a.closed !== undefined ? { closed: a.closed } : {}),
      ...(a.jitter_px !== undefined ? { jitter_px: a.jitter_px } : {}),
      ...(a.apply_to_active_layer !== undefined ? { in_place: a.apply_to_active_layer } : {}),
    });
  },
  ps_stroke_face_contour: () =>
    keep(
      'ps_stroke_face_contour',
      'its contours came from the face mesh model, which is removed; paint takes points instead'
    ),
};
