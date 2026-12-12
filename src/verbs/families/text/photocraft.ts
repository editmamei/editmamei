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
import type { Point } from '../../../editors/photocraft/steps.js';
import { guides } from '../../../editors/photocraft/steps.js';
import { changeGuides } from '../../../editors/photocraft/transform.js';
import {
  direct,
  docIndex,
  refuseUnsupported,
  result,
  str,
  type Args,
} from '../../adapters/photocraft-lib.js';
import { VerbError, type AdapterBindings } from '../../types.js';

async function styleOf(a: Args): Promise<TextStyle> {
  return {
    ...(a.font !== undefined ? { font: await resolveFont(photoCraft(), String(a.font)) } : {}),
    ...(a.size_px !== undefined ? { sizePx: Number(a.size_px) } : {}),
    ...(a.color !== undefined ? { color: String(a.color) } : {}),
    ...(a.align !== undefined ? { align: a.align as TextStyle['align'] } : {}),
  };
}

const boxOf = (a: Args) => a.box as { width: number; height?: number } | undefined;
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
  result(`Added the shape layer "${r.name}". Its box is ${JSON.stringify(r.bounds)}.`, {
    layer: r.name,
    bounds: r.bounds,
  });

const COMBINE: Record<string, string> = {
  replace: 'replace',
  add: 'add',
  subtract: 'subtract',
  intersect: 'intersect',
};

export const photocraftText: AdapterBindings = {
  text: {
    create: direct(async (a, ctx) => {
      refuseUnsupported(a, ['on_object'], 'places text by at');
      refuseUnsupported(a, ['fit', 'min_size_px'], 'has no fit-to-box sizing');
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
        warpOf(a)
      );
      return result(`Added the text layer "${r.name}". Its box is ${JSON.stringify(r.bounds)}.`, {
        layer: r.name,
        bounds: r.bounds,
      });
    }),
    set: direct(async (a, ctx) => {
      refuseUnsupported(a, ['fit', 'min_size_px'], 'has no fit-to-box sizing');
      const r = await setText(photoCraft(), docIndex(ctx), str(a.layer), {
        ...(a.text !== undefined ? { text: String(a.text) } : {}),
        style: await styleOf(a),
        ...(boxOf(a) ? { box: boxOf(a) } : {}),
        ...(warpOf(a) ? { warp: warpOf(a) } : {}),
      });
      return result(`Changed the text layer "${r.name}".`, { layer: r.name, bounds: r.bounds });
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
