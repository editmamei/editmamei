/**
 * The verbs of adjust/spec.ts in GIMP. Every effect is a live filter on its layer; the current selection (a
 * saved channel, adapters/gimp-state.ts) becomes its mask, as it does for add_adjustment's
 * adjustments, so a selection confines effects and fills here the way Photoshop's does.
 */
import { VerbError, type AdapterBindings, type BindContext, type Binding } from '../../types.js';
import { editorLabelFor, must, pick, refuseFields, sc, withFields } from '../../adapters/util.js';
import {
  freshSelectionChannel,
  gimpSelection,
  markChannelUsed,
} from '../../adapters/gimp-state.js';
import { GIMP_BLEND, gimpRawOpen } from '../core/gimp.js';
import { RAW_DEVELOP_CALL_BUDGET_MS } from '../../../utils/operation-timeouts.js';
import { checkStops, type Stop } from './photoshop.js';
import {
  clockwise,
  colorKept,
  edgePreservation,
  strengthFor,
  vignetteRadius,
  vignetteShape,
} from './gimp-scales.js';
import { describeGimpFilter, flattenGimpLayers } from '../core/gimp-read.js';

export { clockwise, vignetteRadius };

const E = 'gimp' as const;

type Args = Record<string, unknown>;

const bind = (tool: string, run: Binding['run'], extra: Partial<Binding> = {}): Binding => ({
  tool,
  run,
  ...extra,
});

function image(ctx: BindContext): number {
  if (!ctx.doc) throw new VerbError(`No ${editorLabelFor(ctx, 'GIMP')} document.`, 'no_document');
  return Number(ctx.doc.id);
}

function unsupported(message: string, fields: string[]): VerbError {
  return new VerbError(message, 'unsupported_field', { editor: E, fields });
}

/** Where a new filter or fill goes: the image, the layer, and the current selection as its mask. */
function target(a: Args, ctx: BindContext): Args {
  const img = image(ctx);
  const mask = gimpSelection(String(img));
  if (mask) markChannelUsed(String(img), mask);
  return { image: img, ...pick(a, 'layer'), ...(mask ? { mask } : {}) };
}

const layerOf = (r: { structuredContent?: unknown }): Args => {
  const s = (r.structuredContent ?? {}) as Args;
  for (const k of ['layer_name', 'layer']) {
    if (typeof s[k] === 'string') return { layer: s[k] };
  }
  return {};
};

// ── add_effect ──────────────────────────────────────────────────────────────

/** The GIMP field for each effect field, scaled to GIMP's range. */
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function inRange(
  a: Args,
  field: string,
  lo: number,
  hi: number,
  what: string,
  label: string
): void {
  const v = a[field];
  if (v !== undefined && !(Number(v) >= lo && Number(v) <= hi)) {
    throw new VerbError(`${label} takes ${field} from ${lo} to ${hi} for ${what}.`, 'bad_input', {
      editor: E,
      fields: [field],
    });
  }
}

/** `{[to]: f(value)}` when the call gives `from`, else nothing. */
const opt = (a: Args, from: string, to: string, f: (v: unknown) => unknown = (v) => v): Args =>
  a[from] !== undefined ? { [to]: f(a[from]) } : {};

/**
 * Each effect GIMP has: the tool it runs and its arguments in GIMP's terms. A re-tune (`edit`)
 * sends only the fields the call gives: the bridge keeps the rest at the filter's own values, so a
 * default filled in here would overwrite them.
 */
export function gimpEffectArgs(a: Args, label = 'GIMP'): { tool: string; args: Args } {
  const r = gimpEffectBody(a, label);
  return a.name === undefined ? r : { ...r, args: { ...r.args, name: a.name } };
}

/** Fields of the effect's own that GIMP has no control for. */
function refuseUnavailable(a: Args, type: string, fields: string[], label: string): void {
  const no = fields.filter((k) => a[k] !== undefined);
  if (no.length) {
    throw unsupported(
      `${label}'s ${type} has no ${no.join(' or ')}: it isn't available through Editmamei yet.`,
      no
    );
  }
}

function gimpEffectBody(a: Args, label: string): { tool: string; args: Args } {
  const adj = (args: Args) => ({ tool: 'gimp_add_adjustment', args });
  const eff = (args: Args) => ({ tool: 'gimp_add_effect', args });
  const editing = a.edit !== undefined;
  /** The call's value; a default only for a new filter. */
  const val = (field: string, dflt: number) => a[field] ?? (editing ? undefined : dflt);
  switch (a.type) {
    case 'gaussian_blur':
      return adj({ type: 'gaussian_blur', ...opt(a, 'radius_px', 'radius') });
    case 'sharpen':
      return adj({
        type: 'sharpen',
        ...opt(a, 'amount', 'amount', (v) => Number(v) / 100),
        ...opt(a, 'radius_px', 'radius'),
        ...opt(a, 'threshold', 'threshold', (v) => Number(v) / 255),
      });
    case 'noise_reduction':
      if (
        [
          'preserve_details',
          'color_noise',
          'sharpen_details',
          'remove_jpeg_artifact',
          'per_channel',
        ].some((k) => a[k] !== undefined)
      ) {
        throw unsupported(
          `${label}'s noise_reduction takes strength only.`,
          [
            'preserve_details',
            'color_noise',
            'sharpen_details',
            'remove_jpeg_artifact',
            'per_channel',
          ].filter((k) => a[k] !== undefined)
        );
      }
      return adj({
        type: 'noise_reduction',
        ...(a.strength !== undefined
          ? { strength: Math.max(1, Math.round(Number(a.strength) * 0.8)) }
          : {}),
      });
    case 'shadows_highlights': {
      const no = ['midtone_contrast', 'black_clip_percent', 'white_clip_percent'].filter(
        (k) => a[k] !== undefined
      );
      if (no.length) {
        throw unsupported(
          `${label}'s shadows_highlights has no ${no.join(' or ')}: it isn't available through Editmamei yet.`,
          no
        );
      }
      const v = { shadows: val('shadows', 35), highlights: val('highlights', 0) };
      const one = (fields: string[], what: string): unknown => {
        const given = fields.filter((k) => a[k] !== undefined);
        if (given.length === 2 && a[given[0]] !== a[given[1]]) {
          throw unsupported(
            `${label} has one ${what} for shadows and highlights: give both the same.`,
            given
          );
        }
        return given.length ? a[given[0]] : undefined;
      };
      const width = one(['shadow_width', 'highlight_width'], 'width');
      const radius = one(['shadow_radius_px', 'highlight_radius_px'], 'radius') ?? a.radius_px;
      return adj({
        type: 'shadows_highlights',
        ...opt(v, 'shadows', 'shadows', Number),
        ...opt(v, 'highlights', 'highlights', (h) => -Number(h)),
        ...(radius !== undefined ? { radius } : {}),
        // How far it reaches is the width: GIMP's compress runs the other way.
        ...(width !== undefined ? { compress: 100 - Number(width) } : {}),
        ...opt(a, 'color_correction', 'shadows_ccorrect', (c) => colorKept(Number(c))),
        ...opt(a, 'highlight_color_correction', 'highlights_ccorrect', (c) => colorKept(Number(c))),
        ...opt(a, 'white_point_shift', 'whitepoint'),
      });
    }
    case 'motion_blur':
      return eff({
        type: 'motion_blur',
        ...opt(a, 'length_px', 'length'),
        ...opt(a, 'angle_degrees', 'angle', (d) => clockwise(Number(d))),
      });
    case 'lens_blur':
      refuseUnavailable(
        a,
        'lens_blur',
        [
          'iris_shape',
          'iris_curvature',
          'iris_rotation_degrees',
          'specular_threshold',
          'amount',
          'distribution',
          'monochrome',
          'depth_source',
          'focal_distance',
          'invert_depth',
        ],
        label
      );
      inRange(a, 'radius_px', 0, 150, 'lens_blur', label);
      return eff({
        type: 'lens_blur',
        ...opt(a, 'radius_px', 'radius'),
        ...opt(a, 'specular_brightness', 'highlight_factor', (v) => Number(v) / 255),
      });
    case 'add_noise':
      if (a.distribution !== undefined || a.monochrome !== undefined) {
        throw unsupported(
          `${label}'s add_noise takes amount, alpha_noise and seed only.`,
          ['distribution', 'monochrome'].filter((k) => a[k] !== undefined)
        );
      }
      return eff({
        type: 'add_noise',
        ...opt(a, 'amount', 'noise_amount', (v) => clamp(Number(v) / 100, 0, 1)),
        ...opt(a, 'alpha_noise', 'alpha', (v) => Number(v) / 100),
        ...opt(a, 'seed', 'seed'),
      });
    case 'surface_blur':
      inRange(a, 'radius_px', 1, 6, 'surface_blur', label);
      return eff({
        type: 'surface_blur',
        ...(a.radius_px !== undefined ? { radius: a.radius_px } : {}),
        ...opt(a, 'threshold', 'edge_preservation', (v) => edgePreservation(Number(v))),
      });
    case 'vignette': {
      const c = a.center_percent as number[] | undefined;
      const amount = val('amount', 25);
      // A re-tune that names neither keeps the shape; vignetteNow fills in the other of the two.
      const reshape = !editing || a.feather !== undefined || a.midpoint !== undefined;
      return eff({
        type: 'vignette',
        ...(amount !== undefined ? { strength: strengthFor(Number(amount)) } : {}),
        ...(reshape ? vignetteShape(Number(a.feather ?? 50), Number(a.midpoint ?? 50)) : {}),
        ...(c ? { center_x: c[0] / 100, center_y: c[1] / 100 } : {}),
      });
    }
  }
  throw new VerbError(`${label} can't add ${String(a.type)} here.`, 'unsupported_op', {
    editor: E,
  });
}

export const GIMP_EFFECTS = [
  'gaussian_blur',
  'sharpen',
  'noise_reduction',
  'shadows_highlights',
  'motion_blur',
  'lens_blur',
  'add_noise',
  'surface_blur',
  'vignette',
] as const;

/**
 * A vignette re-tune that names only one of feather and midpoint: both set the shape, so the
 * other is read from the filter as it is.
 */
async function vignetteNow(a: Args, ctx: BindContext): Promise<Args> {
  if (a.type !== 'vignette' || a.edit === undefined) return a;
  if ((a.feather === undefined) === (a.midpoint === undefined)) return a;
  const listed = await must(ctx, 'gimp_filter', { image: image(ctx), op: 'list' });
  const found = ((sc(listed).filters ?? []) as Args[]).find(
    (f) => Number(f.filter_id ?? f.id) === Number(a.edit)
  );
  const now = (
    found ? describeGimpFilter({ ...found, filter_id: Number(a.edit) }).settings : {}
  ) as Args | undefined;
  return { feather: now?.feather, midpoint: now?.midpoint, ...stripUndefined(a) };
}

const stripUndefined = (a: Args) =>
  Object.fromEntries(Object.entries(a).filter(([, v]) => v !== undefined));

const effect = (tool: string): Binding =>
  bind(tool, async (a, ctx) => {
    const label = editorLabelFor(ctx, 'GIMP');
    if (a.smart === false) {
      throw unsupported(
        `${label} effects are always live filters; bake op=in_place turns them into pixels.`,
        ['smart']
      );
    }
    if (a.opacity !== undefined) {
      throw unsupported(`${label}'s effects have no opacity of their own.`, ['opacity']);
    }
    if (a.on_copy === true) {
      throw unsupported(
        `${label}'s effects are live filters on the layer; layer op=duplicate first to keep the original.`,
        ['on_copy']
      );
    }
    const { tool: t, args } = gimpEffectArgs(await vignetteNow(a, ctx), label);
    const r =
      a.edit !== undefined
        ? await editEffect(t, args, a, ctx)
        : await ctx.invoke(t, { ...target(a, ctx), ...args });
    if (r.isError) return r;
    return a.edit !== undefined ? r : withFields(r, { ...layerOf(r), smart: true });
  });

/**
 * Re-tune filter `edit` in place through the bridge's merging re-edit: the fields left out keep
 * their values and its mask stays as it is. The bridge refuses a filter of another type. A layer
 * given must be the one the filter is on.
 */
async function editEffect(tool: string, args: Args, a: Args, ctx: BindContext) {
  const label = editorLabelFor(ctx, 'GIMP');
  const id = Number(a.edit);
  if (!Number.isInteger(id) || id < 1) {
    throw new VerbError(
      `In ${label}, edit is the filter's filter_id, as manage_filters list gives it.`,
      'bad_input'
    );
  }
  const img = image(ctx);
  if (a.layer !== undefined) {
    const listed = await must(ctx, 'gimp_filter', { image: img, op: 'list' });
    const found = ((sc(listed).filters ?? []) as Args[]).find(
      (f) => Number(f.filter_id ?? f.id) === id
    );
    if (found && found.layer !== a.layer) {
      throw new VerbError(
        `Filter ${id} is on "${String(found.layer)}", not "${String(a.layer)}".`,
        'bad_input',
        { fields: ['layer'] }
      );
    }
  }
  const r = await ctx.invoke(tool, { image: img, filter_id: id, ...args });
  return r.isError ? r : withFields(r, { ...layerOf(r), smart: true, edited: true });
}

// ── manage_filters ──────────────────────────────────────────────────────────

const manageOps: Record<string, Binding> = {
  list: bind('gimp_filter', async (a, ctx) => {
    const r = await ctx.invoke('gimp_filter', { image: image(ctx), op: 'list' });
    const s = sc(r);
    if (r.isError || !Array.isArray(s.filters)) return r;
    // Each filter in the verbs' terms: the verb and type that make it, its settings in the
    // fields edit takes.
    const filters = (s.filters as Args[])
      .filter((f) => a.layer === undefined || f.layer === a.layer)
      .filter(
        (f) => a.filter_id === undefined || Number(f.filter_id ?? f.id) === Number(a.filter_id)
      )
      .map((f) => ({
        layer: f.layer,
        ...describeGimpFilter(
          { ...f, filter_id: f.filter_id ?? f.id },
          editorLabelFor(ctx, 'GIMP')
        ),
        ...(f.mask ? { mask: f.mask } : {}),
      }));
    if (a.filter_id !== undefined && !filters.length) {
      throw new VerbError(
        `No filter ${String(a.filter_id)}. manage_filters list shows them.`,
        'bad_input',
        { fields: ['filter_id'] }
      );
    }
    return withFields(r, { filters, count: filters.length });
  }),
  show: bind('gimp_filter', async (a, ctx) => {
    refuseFields([E, editorLabelFor(ctx, 'GIMP')], 'manage_filters show', a, ['op', 'filter_id']);
    return ctx.invoke('gimp_filter', {
      image: image(ctx),
      op: 'set_visibility',
      filter_id: a.filter_id,
      visible: true,
    });
  }),
  hide: bind('gimp_filter', async (a, ctx) => {
    refuseFields([E, editorLabelFor(ctx, 'GIMP')], 'manage_filters hide', a, ['op', 'filter_id']);
    return ctx.invoke('gimp_filter', {
      image: image(ctx),
      op: 'set_visibility',
      filter_id: a.filter_id,
      visible: false,
    });
  }),
  remove: bind('gimp_filter', async (a, ctx) => {
    refuseFields([E, editorLabelFor(ctx, 'GIMP')], 'manage_filters remove', a, [
      'op',
      'filter_id',
      'filter_ids',
    ]);
    if ((a.filter_id === undefined) === (a.filter_ids === undefined)) {
      throw new VerbError('Give filter_id or filter_ids, one of them.', 'bad_input', {
        fields: ['filter_id', 'filter_ids'],
      });
    }
    return ctx.invoke('gimp_filter', {
      image: image(ctx),
      op: 'delete',
      ...pick(a, 'filter_id', 'filter_ids'),
    });
  }),
};

// ── fill ────────────────────────────────────────────────────────────────────

function gimpBlend(mode: unknown, ctx: BindContext): string {
  const m = GIMP_BLEND[String(mode)];
  if (!m)
    throw unsupported(`${editorLabelFor(ctx, 'GIMP')} has no ${String(mode)} blend mode here.`, [
      'blend_mode',
    ]);
  return m;
}

const fillLayerFields = (a: Args, ctx: BindContext): Args => ({
  ...pick(a, 'name', 'opacity'),
  ...(a.blend_mode !== undefined ? { mode: gimpBlend(a.blend_mode, ctx) } : {}),
});

const gimpStops = (stops: Stop[], reverse: boolean) => {
  const out = stops.map((s) => ({
    offset: (reverse ? 100 - s.at : s.at) / 100,
    color: s.color,
    ...(s.opacity !== undefined ? { opacity: s.opacity } : {}),
  }));
  return reverse ? out.reverse() : out;
};

/**
 * A linear gradient's ends in GIMP: from the first stop to the last along angle_degrees
 * (counterclockwise from left to right), spanning the image the way Photoshop's does.
 */
export function linearEnds(
  angle: number,
  width: number,
  height: number,
  scalePercent = 100,
  offsetPercent: number[] = [0, 0]
): { start: { x: number; y: number }; end: { x: number; y: number } } {
  const rad = (angle * Math.PI) / 180;
  const dx = Math.cos(rad);
  const dy = -Math.sin(rad);
  const half = ((Math.abs(width * dx) + Math.abs(height * dy)) / 2) * (scalePercent / 100);
  const cx = width / 2 + (offsetPercent[0] * width) / 100;
  const cy = height / 2 + (offsetPercent[1] * height) / 100;
  const r = (v: number) => Math.round(v * 100) / 100;
  return {
    start: { x: r(cx - dx * half), y: r(cy - dy * half) },
    end: { x: r(cx + dx * half), y: r(cy + dy * half) },
  };
}

async function gradientArgs(a: Args, ctx: BindContext): Promise<Args> {
  const label = editorLabelFor(ctx, 'GIMP');
  const lacking = ['dither', 'opacity_stops'].filter((k) => a[k] !== undefined);
  if (lacking.length) {
    throw unsupported(`${label}'s gradient has no ${lacking.join(', ')}.`, lacking);
  }
  const given = checkStops(a.stops);
  // Reversed, the ramp mirrors: the last stop comes first, at the opposite end.
  const stops = a.reverse === true ? given.map((s) => ({ ...s, at: 100 - s.at })).reverse() : given;
  const style = String(a.style ?? 'linear');
  if (style !== 'radial' && style !== 'linear') {
    throw unsupported(`${label} draws linear and radial gradients, not ${style}.`, ['style']);
  }
  const radial = style === 'radial';
  // Absolute geometry, in image pixels, replaces the percent-based placement.
  const absolute = (radial ? ['center', 'radius_px'] : ['start', 'end']).filter(
    (k) => a[k] !== undefined
  );
  const wrong = (radial ? ['start', 'end'] : ['center', 'radius_px']).filter(
    (k) => a[k] !== undefined
  );
  if (wrong.length) {
    throw new VerbError(
      `${wrong.join(' and ')} go with a ${radial ? 'linear' : 'radial'} gradient: leave ${wrong.length > 1 ? 'them' : 'it'} out.`,
      'bad_input',
      { fields: wrong }
    );
  }
  if (absolute.length) {
    const placed = ['angle_degrees', 'scale_percent', 'offset_percent'].filter(
      (k) => a[k] !== undefined
    );
    if (placed.length) {
      throw new VerbError(
        `Give ${absolute.join(' and ')} or ${placed.join(', ')}, not both.`,
        'bad_input',
        { fields: placed }
      );
    }
    if (!radial && (a.start === undefined) !== (a.end === undefined)) {
      throw new VerbError('A linear gradient’s start and end go together.', 'bad_input', {
        fields: ['start', 'end'],
      });
    }
    const pt = (v: unknown) => ({ x: (v as number[])[0], y: (v as number[])[1] });
    return radial
      ? {
          op: 'radial_gradient',
          stops: gimpStops(stops, false),
          ...(a.center !== undefined ? { center: pt(a.center) } : {}),
          ...(a.radius_px !== undefined ? { radius: a.radius_px } : {}),
        }
      : {
          op: 'linear_gradient',
          stops: gimpStops(stops, false),
          start: pt(a.start),
          end: pt(a.end),
        };
  }
  if (radial && a.angle_degrees !== undefined) {
    throw unsupported(`A radial gradient in ${label} has no angle_degrees.`, ['angle_degrees']);
  }
  const angle = Number(a.angle_degrees ?? 90);
  const moved = a.scale_percent !== undefined || a.offset_percent !== undefined;
  if (!radial && !moved) {
    // GIMP's own default runs top to bottom: -90 as it is, 90 with the stops turned round.
    if (angle === -90) return { op: 'linear_gradient', stops: gimpStops(stops, false) };
    if (angle === 90) return { op: 'linear_gradient', stops: gimpStops(stops, true) };
  }
  if (radial && !moved) return { op: 'radial_gradient', stops: gimpStops(stops, false) };
  const doc = sc(await must(ctx, 'gimp_inspect', { what: 'document', image: image(ctx) }));
  const width = Number(doc.width);
  const height = Number(doc.height);
  if (!(width > 0 && height > 0)) {
    throw new VerbError("Couldn't read the image size for the gradient.", 'edit_failed');
  }
  const scale = Number(a.scale_percent ?? 100);
  const offset = (a.offset_percent as number[] | undefined) ?? [0, 0];
  if (radial) {
    return {
      op: 'radial_gradient',
      stops: gimpStops(stops, false),
      center: {
        x: width / 2 + (offset[0] * width) / 100,
        y: height / 2 + (offset[1] * height) / 100,
      },
      radius: Math.max(1, (Math.hypot(width, height) / 2) * (scale / 100)),
    };
  }
  return {
    op: 'linear_gradient',
    stops: gimpStops(stops, false),
    ...linearEnds(angle, width, height, scale, offset),
  };
}

/** The layer_id of the group named `name`, checked before anything is made. */
async function groupId(ctx: BindContext, name: unknown): Promise<number | undefined> {
  if (name === undefined) return undefined;
  const tree = sc(await must(ctx, 'gimp_inspect', { what: 'layers', image: image(ctx) }));
  const hits = flattenGimpLayers(tree.layers).filter((l) => l.is_group && l.name === name);
  if (hits.length !== 1) {
    throw new VerbError(
      hits.length
        ? `${hits.length} groups are named "${String(name)}": rename one first.`
        : `No group is named "${String(name)}". inspect what=layers lists them.`,
      'bad_input',
      { fields: ['group'] }
    );
  }
  return Number(hits[0].layer_id);
}

/** Move the layer the fill made to the top of group `id`. */
async function moveIntoGroup(ctx: BindContext, r: { structuredContent?: unknown }, id: number) {
  const s = (r.structuredContent ?? {}) as Args;
  const which = s.layer_id !== undefined ? { layer_id: s.layer_id } : { layer: s.layer_name };
  await must(ctx, 'gimp_layer', {
    image: image(ctx),
    op: 'reorder',
    ...which,
    parent_group: id,
    position: 0,
  });
}

/**
 * Where a new fill goes and what masks it: the current selection (mask_from_selection false
 * leaves it off; invert_mask masks the rest instead, through a temporary inverted copy).
 */
async function fillMask(
  a: Args,
  ctx: BindContext
): Promise<{ t: Args; done: () => Promise<void> }> {
  const none = async () => {};
  if (a.invert_mask === true && a.mask_from_selection === false) {
    throw new VerbError(
      'invert_mask works on the selection mask: leave out mask_from_selection false.',
      'bad_input'
    );
  }
  if (a.mask_from_selection === false)
    return { t: { image: image(ctx), ...pick(a, 'layer') }, done: none };
  const t = target(a, ctx);
  if (a.invert_mask !== true) return { t, done: none };
  if (!t.mask) {
    throw new VerbError('invert_mask needs a selection.', 'bad_input', { fields: ['invert_mask'] });
  }
  const fresh = freshSelectionChannel();
  await must(ctx, 'gimp_modify_selection', {
    image: t.image,
    channel: t.mask,
    op: 'invert',
    output: fresh,
  });
  return {
    t: { ...t, mask: fresh },
    done: async () => {
      await ctx.invoke('gimp_modify_selection', { image: t.image, channel: fresh, op: 'delete' });
    },
  };
}

const fillOps: Record<string, Binding> = {
  // GIMP's color fills are pixel layers, so painting one whole recolors it in place.
  color: bind('gimp_fill', async (a, ctx) => {
    const r = await ctx.invoke('gimp_fill', { ...target(a, ctx), op: 'paint', color: a.color });
    if (r.isError) return r;
    return withFields(r, { ...layerOf(r), color: a.color });
  }),
  color_layer: bind(
    'gimp_fill',
    async (a, ctx) => {
      const set = fillLayerFields(a, ctx);
      const group = await groupId(ctx, a.group);
      const m = await fillMask(a, ctx);
      let r;
      try {
        r = await ctx.invoke('gimp_fill', { ...m.t, op: 'solid', color: a.color, ...set });
      } finally {
        await m.done();
      }
      if (r.isError) return r;
      if (group !== undefined) await moveIntoGroup(ctx, r, group);
      return withFields(r, layerOf(r));
    },
    { needs: ['gimp_inspect', 'gimp_modify_selection'] }
  ),
  gradient_layer: bind(
    'gimp_fill',
    async (a, ctx) => {
      const set = fillLayerFields(a, ctx);
      const g = await gradientArgs(a, ctx);
      const group = await groupId(ctx, a.group);
      const m = await fillMask(a, ctx);
      let r;
      try {
        r = await ctx.invoke('gimp_fill', { ...m.t, ...g, ...set });
      } finally {
        await m.done();
      }
      if (r.isError) return r;
      if (group !== undefined) await moveIntoGroup(ctx, r, group);
      return withFields(r, layerOf(r));
    },
    { needs: ['gimp_inspect', 'gimp_modify_selection'] }
  ),
};

export const gimpAdjust: AdapterBindings = {
  add_effect: Object.fromEntries(
    GIMP_EFFECTS.map((t) => [
      t,
      effect(
        ['gaussian_blur', 'sharpen', 'noise_reduction', 'shadows_highlights'].includes(t)
          ? 'gimp_add_adjustment'
          : 'gimp_add_effect'
      ),
    ])
  ),
  manage_filters: manageOps,
  bake: {
    in_place: bind('gimp_bake', async (a, ctx) => {
      if (a.all === true && a.layer !== undefined) {
        throw new VerbError('Give layer or all, not both.', 'bad_input', {
          fields: ['layer', 'all'],
        });
      }
      return ctx.invoke('gimp_bake', { image: image(ctx), ...pick(a, 'layer', 'all') });
    }),
  },
  fill: fillOps,
  match_layer: {
    default: bind('gimp_match_layer', async (a, ctx) => {
      const img = image(ctx);
      // gimp_match_layer has no mask: its curves would change the whole layer, not the selection.
      if (gimpSelection(String(img))) {
        throw new VerbError(
          'match_layer changes the whole layer and a selection is current: select op=none first.',
          'unsupported_field',
          { editor: E }
        );
      }
      return ctx.invoke('gimp_match_layer', {
        image: img,
        ...pick(
          a,
          'layer',
          'reference',
          'match',
          'strength',
          'surround_px',
          'edge_contract_px',
          'edge_feather_px'
        ),
      });
    }),
  },
  develop: {
    open_raw: bind('gimp_open_document', (a, ctx) => gimpRawOpen(a, ctx), {
      budgetMs: RAW_DEVELOP_CALL_BUDGET_MS,
    }),
  },
};
