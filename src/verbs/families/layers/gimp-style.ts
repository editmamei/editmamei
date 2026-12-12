/**
 * layer_style in GIMP, through the live filters the bridge already makes: a drop shadow, an
 * outline (stroke) and an outer glow are gegl:dropshadow filters, not layer styles, so each is an
 * editable filter on the layer that renders onto it. Photoshop's scale carries over: the distance
 * and the light angle become the offset, size_px the blur, spread_percent a share of the size.
 * What the filter can't do (a shadow color, an inner style, a stroke inside the edge) is refused.
 */
import { VerbError, type BindContext, type Binding } from '../../types.js';
import { editorLabelFor, must, ok, sc } from '../../adapters/util.js';
import { describeGimpFilter, GIMP_STYLE_SIZE_PER_RADIUS as PER } from '../core/gimp-read.js';
import { checkStyleFields } from './photoshop.js';

const E = 'gimp' as const;

type Args = Record<string, unknown>;

/** The bridge's type for each style GIMP has. */
const FILTER_TYPE: Record<string, string> = {
  drop_shadow: 'drop_shadow',
  stroke: 'outline',
  outer_glow: 'outer_glow',
};
const STYLE_OF: Record<string, string> = Object.fromEntries(
  Object.entries(FILTER_TYPE).map(([style, type]) => [type, style])
);

const image = (ctx: BindContext): number => {
  if (!ctx.doc) throw new VerbError(`No ${editorLabelFor(ctx, 'GIMP')} document.`, 'no_document');
  return Number(ctx.doc.id);
};

const unavailable = (what: string, fields: string[], label: string) =>
  new VerbError(`${what} isn’t available through Editmamei yet in ${label}.`, 'unsupported_field', {
    editor: E,
    fields,
  });

const round = (v: number, places = 2) => Math.round(v * 10 ** places) / 10 ** places;

function check(style: string, a: Args, label: string): void {
  if (!FILTER_TYPE[style]) {
    throw unavailable(`A ${style.replace('_', ' ')} layer style`, ['style'], label);
  }
  checkStyleFields(style, a);
}

function within(
  field: string,
  v: number,
  lo: number,
  hi: number,
  what: string,
  label: string
): void {
  if (!(v >= lo && v <= hi)) {
    throw new VerbError(`${label} takes ${field} from ${lo} to ${hi} for ${what}.`, 'bad_input', {
      editor: E,
      fields: [field],
    });
  }
}

/**
 * gimp_add_effect's fields for one call. `current` is the filter's own settings when it is being
 * re-tuned: only the fields the call gives (or that depend on them) are sent, and the bridge keeps
 * the rest.
 */
export function gimpStyleArgs(style: string, a: Args, current?: Args, label = 'GIMP'): Args {
  check(style, a, label);
  const creating = current === undefined;
  const cur = current ?? {};
  const opacity = (dflt: number) =>
    a.opacity !== undefined || creating
      ? { opacity: Number(a.opacity ?? dflt) / 100 }
      : ({} as Args);
  if (style === 'drop_shadow') {
    if (a.color !== undefined && String(a.color).toLowerCase() !== '#000000') {
      throw unavailable('A shadow color other than black', ['color'], label);
    }
    if (a.spread_percent !== undefined && Number(a.spread_percent) > 0) {
      throw unavailable('A shadow spread', ['spread_percent'], label);
    }
    const out: Args = { type: 'drop_shadow' };
    if (creating || a.distance_px !== undefined || a.angle_degrees !== undefined) {
      const x = Number(cur.offset_x ?? 0);
      const y = Number(cur.offset_y ?? 0);
      const was = Math.hypot(x, y);
      const distance = Number(a.distance_px ?? (creating ? 8 : was));
      const angle = Number(
        a.angle_degrees ?? (creating || !was ? 90 : (Math.atan2(y, -x) * 180) / Math.PI)
      );
      const rad = (angle * Math.PI) / 180;
      // + 0 turns a negative zero into zero.
      const dx = round(-distance * Math.cos(rad)) + 0;
      const dy = round(distance * Math.sin(rad));
      within('distance_px', Math.max(Math.abs(dx), Math.abs(dy)), 0, 500, 'drop_shadow', label);
      Object.assign(out, { offset_x: dx, offset_y: dy });
    }
    if (a.size_px !== undefined || creating) {
      const size = Number(a.size_px ?? 12);
      within('size_px', size, 0, 1500, 'drop_shadow', label);
      out.radius = size / PER;
    }
    return { ...out, ...opacity(50) };
  }
  if (style === 'stroke') {
    if (a.position !== undefined && a.position !== 'outside') {
      throw unavailable('A stroke inside or centered on the edge', ['position'], label);
    }
    if (a.opacity !== undefined && Number(a.opacity) !== 100) {
      throw unavailable('A stroke at less than full opacity', ['opacity'], label);
    }
    const out: Args = { type: 'outline' };
    if (a.size_px !== undefined || creating) {
      const size = Number(a.size_px ?? 3);
      within('size_px', size, 1, 50, 'stroke', label);
      out.width = size;
    }
    if (a.color !== undefined || creating) out.color = a.color ?? '#000000';
    return out;
  }
  // outer_glow: the spread is a share of the size, as in Photoshop.
  const out: Args = { type: 'outer_glow' };
  const curSize = Number(cur.radius) * PER;
  const radius = Number(a.size_px ?? (creating ? 12 : curSize));
  if (a.size_px !== undefined || creating) {
    within('size_px', radius, 1, 250, 'outer_glow', label);
    out.radius = radius / PER;
  }
  if (a.size_px !== undefined || a.spread_percent !== undefined || creating) {
    const was = curSize > 0 ? (Number(cur.spread ?? 0) / curSize) * 100 : 0;
    const share = Number(a.spread_percent ?? (creating ? 0 : was));
    const spread = round((radius * share) / 100);
    within('spread_percent', spread, 0, 50, 'outer_glow (spread in pixels)', label);
    out.spread = spread;
  }
  if (a.color !== undefined || creating) out.color = a.color ?? '#ffffff';
  return { ...out, ...opacity(50) };
}

/** The layer's style filters the bridge made, by bridge type. */
async function layerFilters(ctx: BindContext, a: Args): Promise<Args[]> {
  if (typeof a.layer !== 'string') {
    throw new VerbError(
      `${editorLabelFor(ctx, 'GIMP')} doesn’t say which layer is selected: name layer.`,
      'unsupported_field',
      { editor: E, fields: ['layer'] }
    );
  }
  const listed = sc(await must(ctx, 'gimp_filter', { image: image(ctx), op: 'list' }));
  return ((listed.filters ?? []) as Args[])
    .filter((f) => f.source === 'editmamei' && STYLE_OF[String(f.type)] && f.layer === a.layer)
    .map((f) => ({ ...f, filter_id: f.filter_id ?? f.id }));
}

const filterNote = (ctx: BindContext) =>
  `${editorLabelFor(ctx, 'GIMP')} applies it as an editable filter that renders onto the layer, not as a layer style; layer_style op=set re-tunes it.`;

const remove = (ctx: BindContext, f: Args) =>
  must(ctx, 'gimp_filter', { image: image(ctx), op: 'delete', filter_id: f.filter_id });

export const gimpLayerStyle: Record<string, Binding> = {
  add: {
    tool: 'gimp_add_effect',
    needs: ['gimp_filter'],
    async run(a, ctx) {
      const style = String(a.style);
      const args = gimpStyleArgs(style, a, undefined, editorLabelFor(ctx, 'GIMP'));
      const same = (await layerFilters(ctx, a)).filter((f) => f.type === FILTER_TYPE[style]);
      // A layer has one of each style: adding one replaces it.
      for (const f of same) await remove(ctx, f);
      const r = sc(
        await must(ctx, 'gimp_add_effect', { image: image(ctx), layer: a.layer, ...args })
      );
      return ok(`Added ${style} to "${String(a.layer)}". ${filterNote(ctx)}`, {
        style,
        layer: a.layer,
        ...(r.filter_id !== undefined ? { filter_id: r.filter_id } : {}),
        applied_as: 'filter',
        ...(same.length ? { replaced: true } : {}),
      });
    },
  },
  set: {
    tool: 'gimp_add_effect',
    needs: ['gimp_filter'],
    async run(a, ctx) {
      const style = String(a.style);
      check(style, a, editorLabelFor(ctx, 'GIMP'));
      const given = [
        'color',
        'opacity',
        'size_px',
        'spread_percent',
        'angle_degrees',
        'distance_px',
        'position',
      ];
      if (!given.some((k) => a[k] !== undefined)) {
        throw new VerbError(`Nothing to change: give a setting of ${style}.`, 'bad_input');
      }
      const found = (await layerFilters(ctx, a)).find((f) => f.type === FILTER_TYPE[style]);
      if (!found) {
        throw new VerbError(
          `"${String(a.layer)}" has no ${style}: add one with op=add.`,
          'bad_input',
          { fields: ['style'] }
        );
      }
      const args = gimpStyleArgs(
        style,
        a,
        (found.params ?? {}) as Args,
        editorLabelFor(ctx, 'GIMP')
      );
      await must(ctx, 'gimp_add_effect', {
        image: image(ctx),
        filter_id: found.filter_id,
        ...args,
      });
      return ok(`Changed ${style} on "${String(a.layer)}". ${filterNote(ctx)}`, {
        style,
        layer: a.layer,
        filter_id: found.filter_id,
        applied_as: 'filter',
      });
    },
  },
  remove: {
    tool: 'gimp_filter',
    async run(a, ctx) {
      const style = String(a.style);
      check(style, a, editorLabelFor(ctx, 'GIMP'));
      const found = (await layerFilters(ctx, a)).filter((f) => f.type === FILTER_TYPE[style]);
      if (!found.length) {
        throw new VerbError(`"${String(a.layer)}" has no ${style}.`, 'bad_input', {
          fields: ['style'],
        });
      }
      for (const f of found) await remove(ctx, f);
      return ok(`Removed ${style}.`, { removed: style, layer: a.layer });
    },
  },
  clear: {
    tool: 'gimp_filter',
    async run(a, ctx) {
      const found = await layerFilters(ctx, a);
      for (const f of found) await remove(ctx, f);
      return ok(found.length ? 'Removed every style.' : 'No styles on the layer.', {
        cleared: true,
        layer: a.layer,
      });
    },
  },
  list: {
    tool: 'gimp_filter',
    async run(a, ctx) {
      const styles = (await layerFilters(ctx, a)).map((f) => {
        const d = describeGimpFilter(f);
        return (d.settings ?? { style: STYLE_OF[String(f.type)] }) as Args;
      });
      return ok(
        styles.length
          ? `${styles.length} style${styles.length === 1 ? '' : 's'}: ${styles.map((s) => String(s.style)).join(', ')}. ${filterNote(ctx)}`
          : 'No styles on the layer.',
        { layer: a.layer, styles, applied_as: 'filter' }
      );
    },
  },
};
