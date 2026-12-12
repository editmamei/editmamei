/**
 * The adjust family in PhotoCraft: fill paints a pixel layer, recolors a color fill in place, or
 * adds an editable color or gradient fill layer. Each binding runs PhotoCraft directly
 * (src/editors/photocraft/fill.ts).
 */
import { photoCraft } from '../../../editors/photocraft/connection.js';
import {
  addFillLayer,
  fillWithColor,
  type FillLayerRequest,
} from '../../../editors/photocraft/fill.js';
import { layer, type GradientStyle, type Step } from '../../../editors/photocraft/steps.js';
import { direct, docIndex, result, str, type Args } from '../../adapters/photocraft-lib.js';
import { VerbError, type AdapterBindings } from '../../types.js';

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
    ...(str(a.blend_mode) !== undefined ? { blend: str(a.blend_mode) } : {}),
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

export const photocraftAdjust: AdapterBindings = {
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
