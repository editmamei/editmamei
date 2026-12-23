/**
 * The adjust family in PhotoCraft: fill paints a pixel layer, recolors a color fill in place, or
 * adds an editable color or gradient fill layer; add_effect runs a filter (a Smart Filter unless
 * smart false), manage_filters and bake look after them. Each binding runs PhotoCraft directly
 * (src/editors/photocraft/fill.ts and effects.ts; the filter table is photocraft-effects.ts).
 */
import { photoCraft } from '../../../editors/photocraft/connection.js';
import { developFilter, developLayer, openDeveloped } from '../../../editors/photocraft/develop.js';
import { developAndOpen } from '../../raw-develop.js';
import { developParams, developRead } from './photocraft-develop.js';
import {
  MATCH_DEFAULT_STRENGTH,
  matchLayer,
  type MatchMode,
  type MatchReference,
} from '../../../editors/photocraft/match.js';
import {
  applyEffect,
  bakeAll,
  bakeInPlace,
  bakeToNewLayer,
  blendEffect,
  canvasSize,
  listEffects,
  removeEffects,
  retuneEffect,
  showEffect,
  verbBlend,
} from '../../../editors/photocraft/effects.js';
import { codecFor, CODECS, paramsOf, readFilter, UNNAMED } from './photocraft-effects.js';
import {
  addFillLayer,
  fillWithColor,
  type FillLayerRequest,
} from '../../../editors/photocraft/fill.js';
import { layer, type GradientStyle, type Step } from '../../../editors/photocraft/steps.js';
import {
  blendName,
  direct,
  docIndex,
  result,
  str,
  type Args,
} from '../../adapters/photocraft-lib.js';
import { VerbError, type AdapterBindings, type Binding } from '../../types.js';

interface Stop {
  color: string;
  at: number;
  opacity?: number;
}

/** Where, how and how strongly the new fill layer sits, from the verb's fields. */
function placement(a: Args, make: Step): FillLayerRequest {
  return {
    make,
    mask: a.mask_from_selection === false ? 'none' : 'selection',
    ...(a.invert_mask === true ? { invertMask: true } : {}),
    ...(str(a.layer) !== undefined ? { above: str(a.layer) } : {}),
    ...(str(a.group) !== undefined ? { group: str(a.group) } : {}),
    ...(str(a.name) !== undefined ? { name: str(a.name) } : {}),
    ...(a.opacity !== undefined ? { opacity: Number(a.opacity) / 100 } : {}),
    ...(a.blend_mode !== undefined ? { blend: blendName(a.blend_mode, 'layer') } : {}),
  };
}

function checkRising(list: Array<{ at: number }>, field: string): void {
  for (let i = 1; i < list.length; i++) {
    if (list[i]!.at < list[i - 1]!.at) {
      throw new VerbError(`${field}: at rises from 0 to 100.`, 'bad_input', { fields: [field] });
    }
  }
}

/** The gradient command for gradient_layer: by angle across the canvas, or between two points. */
export function gradientStep(a: Args): Step {
  const stops = a.stops as Stop[];
  checkRising(stops, 'stops');
  const ops = a.opacity_stops as Array<{ at: number; opacity: number }> | undefined;
  if (ops) {
    checkRising(ops, 'opacity_stops');
    if (stops.some((s) => s.opacity !== undefined)) {
      throw new VerbError('Give opacity on the stops or opacity_stops, not both.', 'bad_input', {
        fields: ['stops', 'opacity_stops'],
      });
    }
  }
  const transparency: Array<[number, number]> | undefined = ops
    ? ops.map((o) => [o.at / 100, o.opacity])
    : stops.some((s) => s.opacity !== undefined)
      ? stops.map((s) => [s.at / 100, s.opacity ?? 100])
      : undefined;
  const common = {
    stops: stops.map((s): [number, string] => [s.at / 100, s.color]),
    ...(transparency ? { transparency } : {}),
    ...(a.style !== undefined ? { style: a.style as GradientStyle } : {}),
    ...(a.reverse !== undefined ? { reverse: a.reverse === true } : {}),
    ...(a.dither !== undefined ? { dither: a.dither === true } : {}),
  };
  const byAngle = ['angle_degrees', 'scale_percent', 'offset_percent'].filter(
    (k) => a[k] !== undefined
  );
  const start = a.start as [number, number] | undefined;
  const end = a.end as [number, number] | undefined;
  const center = a.center as [number, number] | undefined;
  if (start !== undefined || end !== undefined) {
    if (start === undefined || end === undefined) {
      throw new VerbError('start and end go together.', 'bad_input', { fields: ['start', 'end'] });
    }
    if (byAngle.length || center !== undefined || a.radius_px !== undefined) {
      throw new VerbError(
        `start and end place the gradient: leave out ${[...byAngle, ...(center ? ['center'] : []), ...(a.radius_px !== undefined ? ['radius_px'] : [])].join(', ')}.`,
        'bad_input',
        { fields: byAngle }
      );
    }
    return layer.newGradientFillAt({ ...common, from: start, to: end });
  }
  if (center !== undefined || a.radius_px !== undefined) {
    if (center === undefined || a.radius_px === undefined) {
      throw new VerbError(
        'PhotoCraft places a radial gradient by center and radius_px together; without both, give style radial alone and it fills from the middle out.',
        'bad_input',
        { fields: ['center', 'radius_px'] }
      );
    }
    if (byAngle.length) {
      throw new VerbError(
        `center and radius_px place the gradient: leave out ${byAngle.join(', ')}.`,
        'bad_input',
        {
          fields: byAngle,
        }
      );
    }
    const r = Number(a.radius_px);
    return layer.newGradientFillAt({
      ...common,
      style: (a.style as GradientStyle | undefined) ?? 'radial',
      from: center,
      to: [center[0] + r, center[1]],
    });
  }
  const offset = a.offset_percent as [number, number] | undefined;
  return layer.newGradientFill({
    ...common,
    angle: a.angle_degrees !== undefined ? Number(a.angle_degrees) : 90,
    ...(a.scale_percent !== undefined ? { scale: Number(a.scale_percent) } : {}),
    ...(offset ? { offset: [Number(offset[0]), Number(offset[1])] } : {}),
  });
}

function added(r: { name: string; masked: boolean }, what: string, inverted: boolean) {
  const mask = !r.masked
    ? ''
    : inverted
      ? ', masked to all but the selection'
      : ', masked to the selection';
  return result(`Added ${what} "${r.name}"${mask}.`, {
    layer: r.name,
    masked: r.masked,
  });
}

/** A filter_id, from edit or filter_id. */
function filterId(v: unknown, field: string): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) {
    throw new VerbError(
      `${field} is a filter_id from manage_filters list: 1 or more.`,
      'bad_input',
      {
        fields: [field],
      }
    );
  }
  return n;
}

const effect = (type: string): Binding =>
  direct(async (a, ctx) => {
    if (a.center !== undefined && a.center_percent !== undefined) {
      throw new VerbError('Give center or center_percent, not both.', 'bad_input', {
        fields: ['center', 'center_percent'],
      });
    }
    const pc = photoCraft();
    const index = docIndex(ctx);
    const opacity = a.opacity !== undefined ? Number(a.opacity) / 100 : undefined;
    if (
      a.on_copy === true &&
      (a.smart === true || a.opacity !== undefined || a.edit !== undefined)
    ) {
      throw new VerbError(
        'on_copy bakes the effect into a copy: leave out smart true, opacity and edit.',
        'bad_input',
        { fields: ['on_copy'] }
      );
    }
    const size = await canvasSize(pc, index);
    if (a.edit !== undefined) {
      const id = filterId(a.edit, 'edit');
      const r = await retuneEffect(
        pc,
        index,
        str(a.layer),
        id,
        (f) => {
          const was = readFilter(f.command, f.params, size);
          // radial_blur may switch between spin and zoom; any other style is the filter's own.
          const style = type === 'radial_blur' ? undefined : (a.style ?? was?.style);
          const owner = was ? OWNED_BY_VERB[was.type] : undefined;
          if (owner) {
            throw new VerbError(`Filter ${id} on this layer is ${owner}.`, 'bad_input', {
              fields: ['edit'],
            });
          }
          if (!was || was.type !== type || (style !== undefined && style !== was.style)) {
            const is = was ? `${was.type}${was.style ? ` ${was.style}` : ''}` : f.command;
            throw new VerbError(
              `Filter ${id} on this layer is ${is}, not ${type}${a.style && type !== 'radial_blur' ? ` ${String(a.style)}` : ''}: give its own type.`,
              'bad_input',
              { fields: ['edit', 'type'] }
            );
          }
          return paramsOf(codecFor(type, was.style ?? a.style), a, size, f.params);
        },
        opacity
      );
      return result(`Re-tuned filter ${id} on "${r.layer}".`, {
        layer: r.layer,
        filter_id: id,
      });
    }
    const k = codecFor(type, a.style);
    const smart = a.on_copy === true ? false : a.smart !== false;
    const r = await applyEffect(pc, index, str(a.layer), {
      command: k.command,
      params: paramsOf(k, a, size),
      smart,
      ...(a.on_copy === true ? { onCopy: true } : {}),
      ...(opacity !== undefined ? { opacity } : {}),
      ...(k.bakeOnly ? { bakeOnly: true } : {}),
    });
    return result(
      r.smart
        ? `Added ${type} to "${r.layer}" as Smart Filter ${r.filterId} (its filter_id; re-tune with edit).`
        : `Applied ${type} to "${r.layer}", baked into its pixels.`,
      {
        layer: r.layer,
        smart: r.smart,
        ...(r.filterId ? { filter_id: r.filterId } : {}),
        ...(a.name !== undefined ? { note: UNNAMED } : {}),
      }
    );
  });

/** Smart Filters another verb makes and re-tunes, not add_effect. */
const OWNED_BY_VERB: Record<string, string> = {
  develop: 'the develop look (Camera Raw): change it with develop op=adjust_layer',
  relight: 'Relight: change it with relight op=render',
};

const manageFilters: Record<string, Binding> = {
  list: direct(async (a, ctx) => {
    const pc = photoCraft();
    const index = docIndex(ctx);
    const size = await canvasSize(pc, index);
    const got = await listEffects(pc, index, str(a.layer));
    const filters = got.filters
      .map((f, i) => {
        const r = readFilter(f.command, f.params, size);
        return {
          filter_id: i + 1,
          ...(r
            ? { type: r.type, ...(r.style ? { style: r.style } : {}), settings: r.settings }
            : { command: f.command, settings: f.params }),
          visible: f.visible,
          opacity: Math.round(f.opacity * 100),
          blend_mode: verbBlend(f.blend),
        };
      })
      .filter((f) => a.filter_id === undefined || f.filter_id === Number(a.filter_id));
    return result(
      filters.length
        ? `"${got.layer}" Smart Filters, from the bottom: ${filters.map((f) => `${f.filter_id} ${'type' in f ? f.type : f.command}${f.visible ? '' : ' (hidden)'}`).join(', ')}.`
        : `"${got.layer}" has no Smart Filters${a.filter_id !== undefined ? ` with filter_id ${String(a.filter_id)}` : ''}.`,
      { layer: got.layer, filters }
    );
  }),
  show: direct(async (a, ctx) => {
    const id = filterId(a.filter_id, 'filter_id');
    const layer = await showEffect(photoCraft(), docIndex(ctx), str(a.layer), id, true);
    return result(`Showed filter ${id} on "${layer}".`, { layer, filter_id: id, visible: true });
  }),
  hide: direct(async (a, ctx) => {
    const id = filterId(a.filter_id, 'filter_id');
    const layer = await showEffect(photoCraft(), docIndex(ctx), str(a.layer), id, false);
    return result(`Hid filter ${id} on "${layer}".`, { layer, filter_id: id, visible: false });
  }),
  remove: direct(async (a, ctx) => {
    if ((a.filter_id === undefined) === (a.filter_ids === undefined)) {
      throw new VerbError('Give filter_id or filter_ids, one of them.', 'bad_input', {
        fields: ['filter_id', 'filter_ids'],
      });
    }
    const ids = (a.filter_ids as unknown[] | undefined)?.map((v) => filterId(v, 'filter_ids')) ?? [
      filterId(a.filter_id, 'filter_id'),
    ];
    const layer = await removeEffects(photoCraft(), docIndex(ctx), str(a.layer), ids);
    return result(`Removed filter${ids.length > 1 ? 's' : ''} ${ids.join(', ')} from "${layer}".`, {
      layer,
      removed: ids,
    });
  }),
  set_blend: direct(async (a, ctx) => {
    const id = filterId(a.filter_id, 'filter_id');
    if (a.opacity === undefined && a.blend_mode === undefined) {
      throw new VerbError('set_blend needs opacity or blend_mode.', 'bad_input');
    }
    const layer = await blendEffect(
      photoCraft(),
      docIndex(ctx),
      str(a.layer),
      id,
      blendName(a.blend_mode, 'layer'),
      a.opacity !== undefined ? Number(a.opacity) / 100 : undefined
    );
    return result(`Set filter ${id} on "${layer}".`, { layer, filter_id: id });
  }),
};

const matchLayerBinding = direct(async (a, ctx) => {
  const reference = (str(a.reference) ?? 'surround') as MatchReference;
  const r = await matchLayer(photoCraft(), docIndex(ctx), {
    layer: str(a.layer),
    reference,
    match: (str(a.match) ?? 'both') as MatchMode,
    strength: a.strength === undefined ? MATCH_DEFAULT_STRENGTH : Number(a.strength),
    ...(a.surround_px !== undefined ? { surroundPx: Number(a.surround_px) } : {}),
    edgeContractPx: Number(a.edge_contract_px ?? 0),
    edgeFeatherPx: Number(a.edge_feather_px ?? 0),
  });
  const lines = Object.entries(r.channels).map(
    ([c, m]) =>
      `${c}: mean ${m.before.mean} → ${m.after.mean} (reference ${m.reference.mean}), gain ${m.gain}`
  );
  return result(
    `${r.replaced ? 'Replaced the match of' : 'Matched'} "${r.layer}" to ${reference === 'surround' ? `a ${r.surroundPx}-pixel ring around it` : 'what is below it'}: the Curves layer "${r.curves}", clipped to it.\n${lines.join('\n')}`,
    {
      layer: r.layer,
      curves_layer: r.curves,
      replaced: r.replaced,
      reference,
      surround_px: r.surroundPx,
      measured: r.measured,
      channels: r.channels,
      edge: r.edge,
    }
  );
});

const developOps: Record<string, Binding> = {
  adjust_layer: direct(async (a, ctx) => {
    const r = await developLayer(photoCraft(), docIndex(ctx), str(a.layer), (current) =>
      developParams(a, current)
    );
    return result(
      `${r.added ? 'Added a Camera Raw Smart Filter to' : 'Re-tuned the Camera Raw Smart Filter on'} "${r.layer}" (filter_id ${r.filterId}).`,
      { layer: r.layer, filter_id: r.filterId, added: r.added }
    );
  }),
  read_layer: direct(async (a, ctx) => {
    const f = await developFilter(photoCraft(), docIndex(ctx), str(a.layer));
    if (!f.filter) {
      return result(`"${f.layer}" has no Camera Raw filter: develop op=adjust_layer adds one.`, {
        layer: f.layer,
        has_camera_raw: false,
      });
    }
    return result(`The Camera Raw filter on "${f.layer}" (filter_id ${f.filterId}).`, {
      layer: f.layer,
      has_camera_raw: true,
      filter_id: f.filterId,
      settings: developRead(f.filter.params),
    });
  }),
  open_raw: direct(async (a) => {
    if (a.bit_depth === 32) {
      throw new VerbError(
        'A raw file develops at 8 or 16 bits: use bit_depth 8 or 16.',
        'unsupported_field',
        { editor: 'photocraft', fields: ['bit_depth'] }
      );
    }
    return developAndOpen(a, 'photocraft', {
      openTiff: async (tiff) => {
        const d = await openDeveloped(photoCraft(), tiff);
        return result(`Opened ${d.name}.`, {
          document: `pc:${d.index}`,
          name: d.name,
          width: d.width,
          height: d.height,
        });
      },
    });
  }),
};

export const photocraftAdjust: AdapterBindings = {
  develop: developOps,
  match_layer: { default: matchLayerBinding },
  add_effect: Object.fromEntries(
    [...new Set(CODECS.map((k) => k.type))].map((t) => [t, effect(t)])
  ),
  manage_filters: manageFilters,
  bake: {
    in_place: direct(async (a, ctx) => {
      if (a.all === true) {
        if (a.layer !== undefined) {
          throw new VerbError('Give layer or all, not both.', 'bad_input', {
            fields: ['layer', 'all'],
          });
        }
        const layers = await bakeAll(photoCraft(), docIndex(ctx));
        return result(
          layers.length
            ? `Baked the Smart Filters of ${layers.length} layer${layers.length === 1 ? '' : 's'} into their pixels: ${layers.join(', ')}.`
            : 'No layer has a Smart Filter to bake. Nothing was changed.',
          { layers }
        );
      }
      const layer = await bakeInPlace(photoCraft(), docIndex(ctx), str(a.layer));
      return result(`Baked "${layer}": its Smart Filters are now its pixels.`, { layer });
    }),
    new_layer: direct(async (a, ctx) => {
      const layer = await bakeToNewLayer(photoCraft(), docIndex(ctx), str(a.layer));
      return result(`Baked the look onto a new layer, "${layer}".`, { layer });
    }),
  },
  fill: {
    color: direct(async (a, ctx) => {
      const r = await fillWithColor(photoCraft(), docIndex(ctx), String(a.color), str(a.layer));
      return result(
        r.recolored
          ? `Recolored "${r.name}" to ${String(a.color)}.`
          : `Filled "${r.name}" with ${String(a.color)}.`,
        { layer: r.name, recolored: r.recolored }
      );
    }),
    color_layer: direct(async (a, ctx) => {
      const req = placement(a, layer.newSolidFill(String(a.color)));
      return added(
        await addFillLayer(photoCraft(), docIndex(ctx), req),
        'the color fill',
        a.invert_mask === true
      );
    }),
    gradient_layer: direct(async (a, ctx) => {
      const req = placement(a, gradientStep(a));
      return added(
        await addFillLayer(photoCraft(), docIndex(ctx), req),
        'the gradient fill',
        a.invert_mask === true
      );
    }),
  },
};
