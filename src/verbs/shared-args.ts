/**
 * Shared fields for generated verbs. A generated verb takes its primary editor's schema; when a
 * secondary editor's tool names the same thing differently (Photoshop crops to right/bottom,
 * GIMP to width/height), the adapter here turns the shared fields into that editor's own, so one
 * call means the same thing everywhere. The editor's own fields still work as before.
 */
import { gimpSelection } from './adapters/gimp-state.js';
import { VerbError, type BindContext, type EditorId } from './types.js';

export interface ArgAdapter {
  /** Shared fields this editor now accepts on top of its own, with their schema. */
  accepts: Record<string, Record<string, unknown>>;
  /** Fields of the editor's own tool that the shared ones stand in for: no longer required. */
  optional?: string[];
  /** Shared op values this editor runs on its own tool, through `run`. */
  ops?: string[];
  run(
    args: Record<string, unknown>,
    ctx: BindContext
  ): Promise<Record<string, unknown>> | Record<string, unknown>;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

async function photoshopSize(ctx: BindContext): Promise<{ w: number; h: number }> {
  if (!ctx.executeScript) {
    throw new VerbError('Photoshop scripting is not available on this host.', 'not_on_this_host');
  }
  const r = (await ctx.executeScript(
    "var d=app.activeDocument;return {w:d.width.as('px'),h:d.height.as('px')};"
  )) as { w?: number; h?: number } | undefined;
  if (!isNum(r?.w) || !isNum(r?.h))
    throw new VerbError('Could not read the document size.', 'edit_failed');
  return { w: r.w, h: r.h };
}

const HEX = /^#?([0-9a-f]{6})$/i;

/** `{x, y}` point fields turned into Photoshop's paired `<name>_x` / `<name>_y` numbers. */
function splitPoints(a: Record<string, unknown>, names: string[]): Record<string, unknown> {
  const out = { ...a };
  for (const n of names) {
    if (out[n] === undefined) continue;
    const p = out[n] as { x?: unknown; y?: unknown };
    if (!p || !isNum(p.x) || !isNum(p.y)) throw new VerbError(`${n} must be {x, y}.`, 'bad_input');
    if (`${n}_x` in a || `${n}_y` in a) {
      throw new VerbError(`Give ${n}, or ${n}_x and ${n}_y, not both.`, 'bad_input');
    }
    delete out[n];
    out[`${n}_x`] = p.x;
    out[`${n}_y`] = p.y;
  }
  return out;
}

const POINT = (what: string) => ({
  type: 'object',
  description: `move: ${what}, as {x, y} in document pixels.`,
  properties: { x: { type: 'number' }, y: { type: 'number' } },
  required: ['x', 'y'],
});

export const SHARED_ARGS: Record<string, Partial<Record<EditorId, ArgAdapter>>> = {
  transform_layer: {
    photoshop: {
      accepts: {
        delta: POINT("offset from the layer's current top-left"),
        absolute: POINT("target for the layer's top-left corner"),
        center_on: POINT("target for the layer's center"),
      },
      run: (a) => splitPoints(a, ['delta', 'absolute', 'center_on']),
    },
  },
  transform_image: {
    gimp: {
      // A rotated image takes the rotated size (90 degrees swaps width and height), as in
      // Photoshop. GIMP's own tool keeps the canvas unless `expand` is set; still nameable.
      accepts: {},
      run: (a) => (a.op === 'rotate' && a.expand === undefined ? { ...a, expand: true } : a),
    },
  },
  modify_selection: {
    gimp: {
      // The selection the last `select` saved, like Photoshop's live selection; still nameable.
      accepts: {},
      optional: ['channel'],
      run(a, ctx) {
        if (a.channel !== undefined) return a;
        const channel = ctx.doc ? gimpSelection(ctx.doc.id) : undefined;
        if (!channel) {
          throw new VerbError(
            'Nothing is selected. Call select first, or name a channel.',
            'bad_input'
          );
        }
        return { ...a, channel };
      },
    },
    photoshop: {
      accepts: { px: { type: 'number', description: 'Radius or width in pixels.' } },
      run(a) {
        if (a.px === undefined) return a;
        const { px, ...rest } = a;
        if (!isNum(px) || px <= 0)
          throw new VerbError('px must be a positive number.', 'bad_input');
        const field = a.op === 'feather' ? 'radius_px' : 'amount';
        if (field in a) throw new VerbError(`Give px or ${field}, not both.`, 'bad_input');
        return { ...rest, [field]: px };
      },
    },
  },
  get_histogram: {
    photoshop: {
      accepts: {
        channels: {
          type: 'array',
          items: { type: 'string', enum: ['luminance', 'red', 'green', 'blue'] },
          description: 'Photoshop reads one channel per call.',
        },
      },
      run(a) {
        if (a.channels === undefined) return a;
        const { channels, ...rest } = a;
        if (!Array.isArray(channels) || channels.length !== 1) {
          throw new VerbError(
            'Photoshop reads one histogram channel per call: give channels with one entry.',
            'bad_input'
          );
        }
        if ('channel' in a) throw new VerbError('Give channels or channel, not both.', 'bad_input');
        const c = String(channels[0]);
        return { ...rest, channel: c === 'luminance' ? 'luminosity' : c };
      },
    },
  },
  fill: {
    photoshop: {
      accepts: { color: { type: 'string', description: 'solid: the color as #rrggbb.' } },
      ops: ['solid'],
      run(a) {
        if (a.fill_type !== undefined || a.op !== 'solid') {
          if ('color' in a) throw new VerbError('color goes with op=solid.', 'bad_input');
          return a;
        }
        const { op: _op, color, ...rest } = a;
        const m = typeof color === 'string' ? HEX.exec(color) : null;
        if (!m) throw new VerbError('fill op=solid needs color as "#rrggbb".', 'bad_input');
        const n = parseInt(m[1], 16);
        return {
          ...rest,
          fill_type: 'solid_color',
          red: (n >> 16) & 255,
          green: (n >> 8) & 255,
          blue: n & 255,
        };
      },
    },
  },
  crop: {
    photoshop: {
      accepts: {
        width: { type: 'number', minimum: 1, description: 'Crop width in pixels, from left.' },
        height: { type: 'number', minimum: 1, description: 'Crop height in pixels, from top.' },
      },
      run(a) {
        const { width, height, ...rest } = a;
        if (width === undefined && height === undefined) return a;
        if (!isNum(width) || !isNum(height) || !isNum(a.left) || !isNum(a.top)) {
          throw new VerbError('crop needs left, top, width and height.', 'bad_input');
        }
        if ('right' in a || 'bottom' in a) {
          throw new VerbError('Give width and height, or right and bottom, not both.', 'bad_input');
        }
        return { ...rest, right: a.left + width, bottom: a.top + height };
      },
    },
  },
  resize: {
    photoshop: {
      accepts: {
        long_edge: {
          type: 'integer',
          minimum: 1,
          description: 'Resize so the longer side is this many pixels, keeping the aspect ratio.',
        },
      },
      optional: ['width', 'height'],
      async run(a, ctx) {
        const { long_edge, ...rest } = a;
        if (long_edge === undefined) return a;
        if (!isNum(long_edge) || long_edge < 1)
          throw new VerbError('long_edge must be a positive number.', 'bad_input');
        if ('width' in a || 'height' in a) {
          throw new VerbError('Give long_edge, or width and height, not both.', 'bad_input');
        }
        const { w, h } = await photoshopSize(ctx);
        const k = long_edge / Math.max(w, h);
        return {
          ...rest,
          width: Math.max(1, Math.round(w * k)),
          height: Math.max(1, Math.round(h * k)),
        };
      },
    },
  },
};
