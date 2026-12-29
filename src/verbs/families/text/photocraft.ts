/**
 * The text and drawing family in PhotoCraft: type layers, shape layers, saved paths and guides.
 * Each binding runs PhotoCraft directly (src/editors/photocraft/drawing.ts).
 */
import { photoCraft } from '../../../editors/photocraft/connection.js';
import {
  clipPath,
  createPath,
  createShape,
  createText,
  deletePath,
  listPaths,
  paintPath,
  pathFromSelection,
  pathToSelection,
  resolveFont,
  setText,
  type Knot,
  type TextStyle,
  type Warp,
} from '../../../editors/photocraft/drawing.js';
import { fitText } from '../../../editors/photocraft/fit-text.js';
import { layerState } from '../../../editors/photocraft/layers.js';
import type { Point } from '../../../editors/photocraft/steps.js';
import { guides } from '../../../editors/photocraft/steps.js';
import { changeGuides } from '../../../editors/photocraft/transform.js';
import {
  inWords,
  namedBox,
  direct,
  docIndex,
  refuseUnsupported,
  result,
  str,
  type Args,
} from '../../adapters/photocraft-lib.js';
import {
  paintStroke,
  strokePoints,
  type Handle,
  type PaintTool,
  type Pt,
} from '../../../editors/photocraft/paint.js';
import { VerbError, type AdapterBindings, type Binding } from '../../types.js';
import { PAINT_TOOLS } from './spec.js';

/** Brush presets load only into the brush, the pencil and the eraser here. */
const PRESET_TOOLS = ['brush', 'pencil', 'eraser'];

const paintTool = (tool: PaintTool): Binding =>
  direct(async (a, ctx) => {
    if (tool === 'pencil') {
      refuseUnsupported(a, ['hardness', 'flow'], 'draws the pencil hard-edged, at full flow');
    }
    if (!PRESET_TOOLS.includes(tool)) {
      refuseUnsupported(a, ['brush'], `loads brush presets only into the brush, pencil and eraser`);
    }
    const handles = a.handles as Handle[] | undefined;
    const points = a.points as Pt[];
    if (handles !== undefined && handles.length !== points.length) {
      throw new VerbError(
        `handles needs one entry per point: ${points.length} points, ${handles.length} handles. Use {} for a sharp corner.`,
        'bad_input',
        { fields: ['handles'] }
      );
    }
    for (const [i, h] of (handles ?? []).entries()) {
      if ((h.in === undefined) !== (h.out === undefined)) {
        throw new VerbError(
          `handles[${i}] needs both in and out for a curve, or neither for a sharp corner.`,
          'bad_input',
          { fields: ['handles'] }
        );
      }
    }
    const p = await paintStroke(photoCraft(), docIndex(ctx), str(a.layer), tool, {
      points: strokePoints(points, handles, a.closed === true, Number(a.jitter_px ?? 0)),
      size: Number(a.size_px),
      ...(a.hardness !== undefined ? { hardness: Number(a.hardness) } : {}),
      ...(a.opacity !== undefined ? { opacity: Number(a.opacity) } : {}),
      ...(a.flow !== undefined ? { flow: Number(a.flow) } : {}),
      ...(str(a.color) !== undefined ? { color: str(a.color) } : {}),
      ...(str(a.brush) !== undefined ? { preset: str(a.brush) } : {}),
      inPlace: a.in_place === true,
    });
    return result(
      `Painted a ${tool} stroke ${p.copy ? `on a copy, "${p.layer}"` : `on "${p.layer}"`}.`,
      { layer: p.layer }
    );
  });

async function styleOf(a: Args): Promise<TextStyle> {
  return {
    ...(a.font !== undefined ? { font: await resolveFont(photoCraft(), String(a.font)) } : {}),
    ...(a.size_px !== undefined ? { sizePx: Number(a.size_px) } : {}),
    ...(a.color !== undefined ? { color: String(a.color) } : {}),
    ...(a.align !== undefined ? { align: a.align as TextStyle['align'] } : {}),
  };
}

const boxOf = (a: Args) => a.box as { width: number; height?: number } | undefined;
/** Refuse fit or min_size_px without what they need, before anything changes. */
function checkFit(a: Args): void {
  if (a.fit !== true && a.min_size_px !== undefined) {
    throw new VerbError('min_size_px goes with fit true.', 'bad_input', {
      fields: ['min_size_px'],
    });
  }
  if (a.fit === true && boxOf(a)?.height === undefined) {
    throw new VerbError('fit needs a box with width and height.', 'bad_input', {
      fields: ['box'],
    });
  }
}

/** The result for a text layer, shrunk to its box first when `fit` asks for it. */
async function fittedResult(
  a: Args,
  index: number,
  did: string,
  r: {
    id: number;
    name: string;
    bounds: number[] | null;
    align?: string;
    grew?: string;
    cutOff?: string;
  }
) {
  const align = r.align ? { align: r.align } : {};
  if (a.fit !== true) {
    return result([did, r.grew, r.cutOff].filter(Boolean).join(' '), {
      layer: r.name,
      bounds: namedBox(r.bounds),
      ...align,
      ...(r.grew ? { grew: r.grew } : {}),
      ...(r.cutOff ? { warning: r.cutOff } : {}),
    });
  }
  const pc = photoCraft();
  const f = await fitText(pc, index, r.id, {
    ...(a.size_px !== undefined ? { maxPx: Number(a.size_px) } : {}),
    ...(a.min_size_px !== undefined ? { minPx: Number(a.min_size_px) } : {}),
  });
  const bounds = (await layerState(pc)).all.find((l) => l.id === r.id)?.bounds ?? null;
  const size = Math.round(f.sizePx * 100) / 100;
  return result(
    `${did} ` +
      (!f.fitted
        ? `It does NOT fit: even at ${size} px the text overflows the box and is cut off.`
        : `Fitted to the box at ${size} px.` +
          (f.splitsWord ? ' A word is split across lines: a wider box would keep it whole.' : '')),
    {
      layer: r.name,
      ...align,
      bounds: namedBox(bounds),
      size_px: size,
      fitted: f.fitted,
      word_split: f.splitsWord,
    }
  );
}

const warpOf = (a: Args) => a.warp as Warp | undefined;

/** An outline from stroke and stroke_px: 2 px when only a color is given, none when neither. */
function outline(a: Args): Record<string, unknown> | undefined {
  if (a.stroke === undefined && a.stroke_px === undefined) return undefined;
  const width = a.stroke_px !== undefined ? Number(a.stroke_px) : 2;
  if (width === 0) return undefined;
  return { width, color: str(a.stroke) ?? '#000000' };
}

function regionRect(a: Args): number[] {
  const r = a.region as { x: number; y: number; width: number; height: number };
  return [r.x, r.y, r.width, r.height];
}

const shaped = (r: { name: string; bounds: number[] | null }) =>
  result(`Added the shape layer "${r.name}". Its box: ${inWords(r.bounds)}.`, {
    layer: r.name,
    bounds: namedBox(r.bounds),
  });

const COMBINE: Record<string, string> = {
  replace: 'replace',
  add: 'add',
  subtract: 'subtract',
  intersect: 'intersect',
};

export const photocraftText: AdapterBindings = {
  paint: Object.fromEntries(PAINT_TOOLS.map((t) => [t, paintTool(t as PaintTool)])),
  text: {
    create: direct(async (a, ctx) => {
      refuseUnsupported(a, ['on_object'], 'places text by at');
      checkFit(a);
      if (a.at === undefined)
        throw new VerbError('create needs at.', 'bad_input', { fields: ['at'] });
      const at = a.at as number[];
      const r = await createText(
        photoCraft(),
        docIndex(ctx),
        String(a.text),
        [at[0]!, at[1]!],
        await styleOf(a),
        boxOf(a),
        warpOf(a),
        a.fit === true
      );
      const where = a.fit === true ? '' : ` Its box: ${inWords(r.bounds)}.`;
      return fittedResult(a, docIndex(ctx), `Added the text layer "${r.name}".${where}`, r);
    }),
    set: direct(async (a, ctx) => {
      checkFit(a);
      const r = await setText(photoCraft(), docIndex(ctx), str(a.layer), {
        ...(a.text !== undefined ? { text: String(a.text) } : {}),
        style: await styleOf(a),
        ...(boxOf(a) ? { box: boxOf(a) } : {}),
        ...(warpOf(a) ? { warp: warpOf(a) } : {}),
        fit: a.fit === true,
      });
      return fittedResult(a, docIndex(ctx), `Changed the text layer "${r.name}".`, r);
    }),
  },
  shape: {
    rectangle: direct(async (a, ctx) => {
      const radius = Number(a.corner_radius_px ?? 0);
      const r = await createShape(
        photoCraft(),
        docIndex(ctx),
        {
          kind: radius > 0 ? 'roundedRect' : 'rect',
          rect: regionRect(a),
          ...(radius > 0 ? { radii: radius } : {}),
          fill: str(a.fill) ?? '#000000',
          ...(outline(a) ? { stroke: outline(a) } : {}),
        },
        str(a.group)
      );
      return shaped(r);
    }),
    ellipse: direct(async (a, ctx) => {
      const r = await createShape(
        photoCraft(),
        docIndex(ctx),
        {
          kind: 'ellipse',
          rect: regionRect(a),
          fill: str(a.fill) ?? '#000000',
          ...(outline(a) ? { stroke: outline(a) } : {}),
        },
        str(a.group)
      );
      return shaped(r);
    }),
    line: direct(async (a, ctx) => {
      const p = a.points as number[][];
      if (!Array.isArray(p) || p.length !== 2) {
        throw new VerbError('A line is two points: [[x, y], [x, y]].', 'bad_input', {
          fields: ['points'],
        });
      }
      const r = await createShape(
        photoCraft(),
        docIndex(ctx),
        {
          kind: 'line',
          from: p[0],
          to: p[1],
          weight: a.stroke_px !== undefined ? Number(a.stroke_px) : 4,
          fill: str(a.stroke) ?? '#000000',
        },
        str(a.group)
      );
      return shaped(r);
    }),
  },
  path: {
    create: direct(async (a, ctx) => {
      const points = a.points as number[][];
      const handles = a.handles as Array<{ in?: number[]; out?: number[] }> | undefined;
      if (handles && handles.length !== points.length) {
        throw new VerbError('handles has one entry per point.', 'bad_input', {
          fields: ['handles'],
        });
      }
      const knots: Knot[] = points.map((pt, i) => {
        const h = handles?.[i] ?? {};
        return {
          anchor: [pt[0]!, pt[1]!] as Point,
          ...(h.in ? { in: [h.in[0]!, h.in[1]!] as Point } : {}),
          ...(h.out ? { out: [h.out[0]!, h.out[1]!] as Point } : {}),
        };
      });
      await createPath(photoCraft(), docIndex(ctx), String(a.name), knots, a.closed === true);
      return result(`Saved the path "${String(a.name)}" (${knots.length} points).`, {
        path: String(a.name),
      });
    }),
    from_selection: direct(async (a, ctx) => {
      const name = await pathFromSelection(
        photoCraft(),
        docIndex(ctx),
        str(a.name),
        a.tolerance_px !== undefined ? Number(a.tolerance_px) : undefined
      );
      return result(
        name === 'work'
          ? 'Traced the selection as the work path.'
          : `Traced the selection as "${name}".`,
        { path: name }
      );
    }),
    to_selection: direct(async (a, ctx) => {
      await pathToSelection(photoCraft(), docIndex(ctx), str(a.path), {
        ...(a.combine !== undefined ? { mode: COMBINE[String(a.combine)] } : {}),
        ...(a.feather_px !== undefined ? { feather: Number(a.feather_px) } : {}),
        ...(a.anti_alias !== undefined ? { antiAlias: a.anti_alias === true } : {}),
      });
      return result(`Selected the path ${str(a.path) ? `"${str(a.path)}"` : '(the work path)'}.`, {
        path: str(a.path) ?? 'work',
      });
    }),
    stroke: direct(async (a, ctx) => {
      if (a.current_brush === true) {
        refuseUnsupported(
          a,
          ['size_px', 'color'],
          'uses the brush as it is set with current_brush'
        );
      }
      const layer = await paintPath(
        photoCraft(),
        docIndex(ctx),
        'stroke',
        str(a.path),
        str(a.layer),
        a.in_place === true,
        {
          ...(a.tool !== undefined ? { tool: a.tool } : {}),
          ...(a.current_brush === true
            ? {}
            : {
                size: a.size_px !== undefined ? Number(a.size_px) : 4,
                hardness: 1,
                color: str(a.color) ?? '#000000',
              }),
        }
      );
      return result(`Stroked the path on "${layer}".`, { layer });
    }),
    fill: direct(async (a, ctx) => {
      const layer = await paintPath(
        photoCraft(),
        docIndex(ctx),
        'fill',
        str(a.path),
        str(a.layer),
        a.in_place === true,
        {
          color: str(a.color) ?? '#000000',
          ...(a.opacity !== undefined ? { opacity: Number(a.opacity) } : {}),
          ...(a.blend_mode !== undefined ? { mode: String(a.blend_mode) } : {}),
          ...(a.feather_px !== undefined ? { feather: Number(a.feather_px) } : {}),
          ...(a.anti_alias !== undefined ? { antiAlias: a.anti_alias === true } : {}),
        }
      );
      return result(`Filled the path on "${layer}".`, { layer });
    }),
    clip: direct(async (a, ctx) => {
      await clipPath(
        photoCraft(),
        docIndex(ctx),
        String(a.path),
        a.flatness !== undefined ? Number(a.flatness) : undefined
      );
      return result(`"${String(a.path)}" is the clipping path.`, { clipping_path: String(a.path) });
    }),
    list: direct(async (_a, ctx) => {
      const l = await listPaths(photoCraft(), docIndex(ctx));
      return result(`Paths: ${l.names.join(', ') || 'none'}${l.work ? '; and a work path' : ''}.`, {
        paths: l.names.map((name) => ({ name, clipping: name === l.clipping })),
        work_path: l.work,
      });
    }),
    delete: direct(async (a, ctx) => {
      const name = await deletePath(photoCraft(), docIndex(ctx), str(a.path));
      return result(`Deleted the ${name === 'work' ? 'work path' : `path "${name}"`}.`, {
        deleted: name,
      });
    }),
  },
  guides: {
    add: direct(async (a, ctx) => {
      const orientation = a.orientation === 'horizontal' ? 'horizontal' : 'vertical';
      await changeGuides(
        photoCraft(),
        docIndex(ctx),
        guides.add(orientation, Number(a.position_px))
      );
      return result(`Added a ${orientation} guide at ${Number(a.position_px)} px.`, {
        orientation,
        position_px: Number(a.position_px),
      });
    }),
    layout: direct(async (a, ctx) => {
      const columns = Number(a.columns ?? 0);
      const rows = Number(a.rows ?? 0);
      if (!(columns > 0) && !(rows > 0)) {
        throw new VerbError('guides layout needs columns or rows of 1 or more.', 'bad_input');
      }
      await changeGuides(photoCraft(), docIndex(ctx), guides.layout(columns, rows));
      return result(`Laid out ${columns} column(s) and ${rows} row(s) of guides.`, {
        columns,
        rows,
      });
    }),
    clear: direct(async (_a, ctx) => {
      await changeGuides(photoCraft(), docIndex(ctx), guides.clear());
      return result('Cleared every guide.', { cleared: true });
    }),
  },
};
