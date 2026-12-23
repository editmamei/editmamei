// Small single-purpose tools for a model that fills in only the settings a tool marks as required. A verb packs many
// actions into one tool and requires only its `type` or `op`, so such a model sends half-empty calls and gets stuck.
// Each small tool is one action with every setting required, and becomes one verb call before anything runs, so the
// engine, its checks, approvals, Plan mode and the layers it makes are the same as for the verb.
import type { ToolCall, ToolSpec } from './types';

type Args = Record<string, unknown>;
type Schema = Record<string, unknown>;

export interface SmallTool {
  description: string;
  /** Every setting, all required. */
  settings: Record<string, Schema>;
  /** The verb the call becomes. */
  verb: string;
  /** The verb's arguments, from the small tool's. */
  to: (a: Args) => Args;
  /**
   * Offered only where adjustments are live filters on a layer, with no step-by-step undo (GIMP): true; only where they are layers of their own: false; left out: everywhere.
   */
  liveFilters?: boolean;
}

const num = (description: string, minimum?: number, maximum?: number): Schema => ({
  type: 'number',
  description,
  ...(minimum !== undefined ? { minimum } : {}),
  ...(maximum !== undefined ? { maximum } : {})
});
const str = (description: string, values?: readonly string[]): Schema => ({
  type: 'string',
  description,
  ...(values ? { enum: [...values] } : {})
});
const points = (description: string): Schema => ({
  type: 'array',
  description,
  items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 }
});
const box = {
  x: num('Left edge in pixels.'),
  y: num('Top edge in pixels.'),
  width: num('Width in pixels.'),
  height: num('Height in pixels.')
};
const region = (a: Args) => ({ x: a.x, y: a.y, width: a.width, height: a.height });
const combine = str('replace starts a new selection; add, subtract or intersect changes the current one.', [
  'replace',
  'add',
  'subtract',
  'intersect'
]);
const layerName = str('A short name for it.');
const adjustment = (type: string, more: (a: Args) => Args = (a) => a) => (a: Args) => ({ ...more(a), type });
/** Quarter and half turns, in degrees clockwise. */
const TURNS = new Map([
  ['right', 90],
  ['left', -90],
  ['upside_down', 180]
]);
const BACKGROUNDS = new Map([
  ['white', '#ffffff'],
  ['black', '#000000'],
  ['transparent', 'transparent']
]);

export const SMALL_TOOLS: Readonly<Record<string, SmallTool>> = {
  look: { description: 'See the whole photo as it is now.', settings: {}, verb: 'preview', to: () => ({ max_px: 1024 }) },
  look_closer: {
    description: 'See one part of the photo up close.',
    settings: box,
    verb: 'preview',
    to: (a) => ({ max_px: 1024, region: region(a) })
  },
  brightness_numbers: {
    description: 'Read the histogram: how dark and bright the photo is.',
    settings: {},
    verb: 'get_histogram',
    to: () => ({})
  },
  tone_and_color: {
    description:
      'Adjust the whole photo at once, like the basic sliders of a raw developer. 0 leaves a setting alone. Best first step for exposure, haze, white balance and recovering bright or dark areas. Use it once, early.',
    settings: {
      exposure: num('Stops.', -5, 5),
      contrast: num('Below 0 flattens, above 0 adds contrast.', -100, 100),
      highlights: num('Below 0 recovers bright areas.', -100, 100),
      shadows: num('Above 0 lifts dark areas.', -100, 100),
      whites: num('The brightest tones.', -100, 100),
      blacks: num('Below 0 deepens the darkest tones.', -100, 100),
      temperature_shift: num('Below 0 cools, above 0 warms.', -100, 100),
      tint: num('Below 0 green, above 0 magenta.', -100, 100),
      clarity: num('Local contrast.', -100, 100),
      dehaze: num('Above 0 cuts haze.', -100, 100),
      vibrance: num('Above 0 lifts weak colors most.', -100, 100)
    },
    verb: 'develop',
    to: (a) => ({ ...Object.fromEntries(Object.entries(a).filter(([, v]) => v !== 0)), op: 'adjust_layer' })
  },
  levels: {
    description: 'Set the black point, white point and middle brightness. Inside the selection if there is one.',
    settings: {
      in_low: num('New black point.', 0, 253),
      in_high: num('New white point.', 2, 255),
      gamma: num('1 is no change, above 1 brightens the middle.', 0.1, 9.99),
      name: layerName
    },
    verb: 'add_adjustment',
    to: adjustment('levels')
  },
  curves: {
    description: 'Change contrast with a curve. Inside the selection if there is one.',
    settings: {
      points: points('[input, output] pairs, 0-255, from [0,0] to [255,255]. Gentle contrast: [[0,0],[64,54],[192,204],[255,255]].'),
      name: layerName
    },
    verb: 'add_adjustment',
    to: adjustment('curves')
  },
  exposure: {
    description: 'Brighten or darken. Inside the selection if there is one: this is how to dodge and burn an area.',
    settings: { exposure: num('Stops: 0.3 is gentle, 1 is strong, below 0 darkens.', -5, 5), name: layerName },
    verb: 'add_adjustment',
    to: adjustment('exposure')
  },
  clarity_and_dehaze: {
    description: 'Bring out texture and cut haze. Inside the selection if there is one.',
    settings: { clarity: num('25 subtle, 50 clear.', 0, 100), dehaze: num('Above 0 cuts haze.', -100, 100), name: layerName },
    verb: 'add_adjustment',
    to: adjustment('clarity')
  },
  warm_or_cool: {
    description: 'Warm up or cool down the light. Inside the selection if there is one.',
    settings: {
      to_kelvin: num('7500 is a little warmer, 9000 much warmer, 5500 a little cooler, 4500 much cooler; 6500 is no change.', 1000, 12000),
      name: layerName
    },
    verb: 'add_adjustment',
    to: adjustment('color_temperature', (a) => ({ ...a, from_kelvin: 6500 }))
  },
  color_strength: {
    description: 'Make colors richer or weaker. Inside the selection if there is one.',
    settings: {
      vibrance: num('Gentle: lifts weak colors most.', -100, 100),
      saturation: num('All colors alike.', -100, 100),
      name: layerName
    },
    verb: 'add_adjustment',
    to: adjustment('vibrance')
  },
  shift_color: {
    description: 'Turn colors toward another hue, in the selection if there is one (turquoise water, warmer stone).',
    settings: {
      hue: num('Degrees.', -180, 180),
      saturation: num('Below 0 weaker, above 0 richer.', -100, 100),
      lightness: num('Below 0 darker, above 0 lighter.', -100, 100),
      name: layerName
    },
    verb: 'add_adjustment',
    to: adjustment('hue_saturation')
  },
  color_balance: {
    description: 'Push one tone range toward a color, to correct a color cast. Inside the selection if there is one.',
    settings: {
      range: str('The tones to change.', ['shadows', 'midtones', 'highlights']),
      cyan_red: num('Below 0 cyan, above 0 red.', -100, 100),
      magenta_green: num('Below 0 magenta, above 0 green.', -100, 100),
      yellow_blue: num('Below 0 yellow, above 0 blue.', -100, 100),
      name: layerName
    },
    verb: 'add_adjustment',
    to: adjustment('color_balance')
  },
  black_and_white: {
    description: 'Make the photo black and white, setting how light each color turns.',
    settings: Object.fromEntries(
      ['reds', 'yellows', 'greens', 'cyans', 'blues', 'magentas'].map((k) => [
        k,
        { type: 'integer', minimum: -200, maximum: 300, description: '50 is middling; higher is lighter.' }
      ])
    ),
    verb: 'add_adjustment',
    to: (a) => ({ type: 'black_and_white', weights: a })
  },
  select_area: {
    description: 'Select a soft rectangle or ellipse. The next adjustments and repairs stay inside it.',
    settings: {
      shape: str('The shape.', ['rectangle', 'ellipse']),
      ...box,
      feather_px: num('Softness of the edge: 80-250 for light and tone, 5-15 for a repair.', 0, 1000),
      combine
    },
    verb: 'select',
    to: (a) => ({ mode: a.shape, region: region(a), feather_px: a.feather_px, combine: a.combine })
  },
  select_outline: {
    description: 'Select an area by its corner points. Also for long thin things such as a rope, wire or streak: trace all around it.',
    settings: { points: points('[x, y] pixels around the area, 3 or more.'), feather_px: num('Softness of the edge.', 0, 1000), combine },
    verb: 'select',
    to: (a) => ({ mode: 'polygon', points: a.points, feather_px: a.feather_px, combine: a.combine })
  },
  select_color: {
    description: 'Select everything close to one color.',
    settings: {
      color: str('Like "#3a7bd5".'),
      fuzziness: num('How far from the color still counts; 40 is usual.', 0, 200),
      feather_px: num('Softness of the edge.', 0, 1000),
      combine
    },
    verb: 'select',
    to: (a) => ({ mode: 'color_range', color: a.color, fuzziness: a.fuzziness, feather_px: a.feather_px, combine: a.combine })
  },
  select_automatically: {
    description: 'Let the editor find the sky or the main subject and select it.',
    settings: { what: str('What to find.', ['sky', 'subject']), feather_px: num('Softness of the edge.', 0, 1000), combine },
    verb: 'select',
    to: (a) => ({ mode: a.what, feather_px: a.feather_px, combine: a.combine })
  },
  select_object: {
    description: 'Select the thing inside a rectangle, following its edges.',
    settings: { ...box, feather_px: num('Softness of the edge.', 0, 1000), combine },
    verb: 'select',
    to: (a) => ({ mode: 'object', region: region(a), feather_px: a.feather_px, combine: a.combine })
  },
  invert_selection: {
    description: 'Select everything except what is selected now.',
    settings: {},
    verb: 'select',
    to: () => ({ mode: 'invert' })
  },
  deselect: {
    description: 'Drop the selection, so the next step works on the whole photo.',
    settings: {},
    verb: 'select',
    to: () => ({ mode: 'none' })
  },
  remove_selected: {
    description:
      'Remove what is selected and fill the hole from its surroundings. Select it first, with a little room around it. Do removals before tone and color.',
    settings: {},
    verb: 'retouch',
    to: () => ({ op: 'fill' })
  },
  crop: { description: 'Crop to a rectangle.', settings: box, verb: 'crop', to: (a) => ({ region: region(a) }) },
  crop_to_shape: {
    description: 'Crop to a shape such as 16:9 or 4:5, keeping one box in the frame.',
    settings: {
      aspect: str('Like "16:9".'),
      keep_x: num('Left edge of what must stay.'),
      keep_y: num('Its top edge.'),
      keep_width: num('Its width.'),
      keep_height: num('Its height.')
    },
    verb: 'crop',
    to: (a) => ({ aspect: a.aspect, keep: [{ x: a.keep_x, y: a.keep_y, width: a.keep_width, height: a.keep_height }] })
  },
  straighten: {
    description: 'Turn the photo a little to level it.',
    settings: { angle_degrees: num('Clockwise; below 0 is counterclockwise.', -45, 45) },
    verb: 'transform_image',
    to: (a) => ({ op: 'rotate', angle_degrees: a.angle_degrees })
  },
  turn_photo: {
    description: 'Turn a photo that lies on its side or is upside down.',
    settings: { turn: str('Which way.', [...TURNS.keys()]) },
    verb: 'transform_image',
    to: (a) => ({ op: 'rotate', angle_degrees: TURNS.get(String(a.turn)) })
  },
  mirror_photo: {
    description: 'Mirror the whole photo.',
    settings: { direction: str('horizontal swaps left and right, vertical swaps top and bottom.', ['horizontal', 'vertical']) },
    verb: 'transform_image',
    to: (a) => ({ op: 'flip', direction: a.direction })
  },
  sharpen: {
    description: 'Sharpen the finished photo. Last step, once.',
    settings: { amount: num('40 gentle, 100 strong.', 1, 150), radius_px: num('1 is usual.', 0.5, 3) },
    verb: 'develop',
    to: (a) => ({
      op: 'adjust_layer',
      sharpening: { amount: Math.min(150, Number(a.amount)), radius_px: Math.min(3, Math.max(0.5, Number(a.radius_px))) }
    })
  },
  change_layer: {
    description: 'Change how strongly a layer you made shows.',
    settings: {
      layer: str('Its name.'),
      opacity: num('Percent.', 0, 100),
      blend_mode: str('How it mixes with the layers below.', ['normal', 'luminosity', 'soft_light', 'multiply', 'screen', 'color'])
    },
    verb: 'layer',
    to: (a) => ({ op: 'set', layer: a.layer, opacity: a.opacity, blend_mode: a.blend_mode })
  },
  delete_layer: { description: 'Delete a layer you made.', settings: { layer: str('Its name.') }, verb: 'layer', to: (a) => ({ op: 'delete', layer: a.layer }) },
  undo: {
    description: 'Take back the last steps.',
    settings: { steps: { type: 'integer', minimum: 1, maximum: 10, description: 'How many.' } },
    verb: 'history',
    to: (a) => ({ op: 'undo', steps: a.steps }),
    liveFilters: false
  },
  remove_adjustment: {
    description:
      'Take off an adjustment you added (levels, curves, black and white and the like). Here an adjustment is a live filter on its layer, not a layer of its own, and undo does not take it back.',
    settings: { filter_id: { type: 'integer', minimum: 1, description: 'Its id, from the answer that added it: "(id 123)".' } },
    verb: 'manage_filters',
    to: (a) => ({ op: 'remove', filter_id: a.filter_id }),
    liveFilters: true
  },
  blank_canvas: {
    description: 'Start a new, empty document to design on from nothing. Later steps go to it.',
    settings: {
      width: { type: 'integer', minimum: 1, maximum: 30000, description: 'Width in pixels, like 1080.' },
      height: { type: 'integer', minimum: 1, maximum: 30000, description: 'Height in pixels, like 1350.' },
      background: str('The background color.', [...BACKGROUNDS.keys()])
    },
    verb: 'new_canvas',
    to: (a) => ({ width: a.width, height: a.height, fill: BACKGROUNDS.get(String(a.background)) ?? '#ffffff' })
  }
};

/**
 * Verbs a small tool calls that stay offered too: history for its checkpoints (an editor without step-by-step undo
 * relies on them), and manage_filters to list, hide or show the live filters remove_adjustment takes off.
 */
const KEPT_VERBS = new Set(['history', 'manage_filters']);

/** The verbs the small tools take the place of: the model sees the small tools instead. */
export const REPLACED_VERBS: ReadonlySet<string> = new Set(
  Object.values(SMALL_TOOLS)
    .map((t) => t.verb)
    .filter((v) => !KEPT_VERBS.has(v))
);

const own = (name: string): SmallTool | undefined => (Object.prototype.hasOwnProperty.call(SMALL_TOOLS, name) ? SMALL_TOOLS[name] : undefined);

/** Whether a name is one of the small tools. */
export const isSmallTool = (name: string): boolean => own(name) !== undefined;

export interface SmallToolOptions {
  /** The editor adds adjustments as live filters on a layer and has no step-by-step undo: GIMP. */
  liveFilters?: boolean;
}

/**
 * The tools offered with small tools on: the given ones less the verbs they replace, then every small tool whose verb
 * the chat has and that suits the editor. A chat without the verbs (another tool surface) keeps its tools as they are.
 */
export function withSmallTools(specs: readonly ToolSpec[], { liveFilters = false }: SmallToolOptions = {}): ToolSpec[] {
  const has = new Set(specs.map((s) => s.name));
  const small = Object.entries(SMALL_TOOLS).filter(([, t]) => has.has(t.verb) && (t.liveFilters === undefined || t.liveFilters === liveFilters));
  if (!small.length) return [...specs];
  return [
    ...specs.filter((s) => !REPLACED_VERBS.has(s.name)),
    ...small.map(([name, t]) => ({
      name,
      description: t.description,
      inputSchema: { type: 'object', properties: t.settings, required: Object.keys(t.settings), additionalProperties: false }
    }))
  ];
}

/** The names withSmallTools added, to keep them always loaded. */
export const smallToolNames = (specs: readonly ToolSpec[]): string[] => specs.map((s) => s.name).filter(isSmallTool);

/** A setting's value as the verb takes it: a number sent as text is read as the number. */
const valueFor = (v: unknown, s: Schema): unknown =>
  (s.type === 'number' || s.type === 'integer') && typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : v;

/** What a value must be to fit its setting, or undefined when it fits. Ranges are left to the verb. */
function misfit(v: unknown, s: Schema): string | undefined {
  if (s.type === 'number' || s.type === 'integer') {
    if (typeof v !== 'number' || !Number.isFinite(v)) return 'a number';
    return s.type === 'integer' && !Number.isInteger(v) ? 'a whole number' : undefined;
  }
  if (s.type === 'string') {
    if (typeof v !== 'string') return 'text';
    return Array.isArray(s.enum) && !s.enum.includes(v) ? `one of ${s.enum.join(', ')}` : undefined;
  }
  if (s.type === 'array') return Array.isArray(v) ? undefined : 'a list';
  return undefined;
}

/**
 * The verb call a small tool's call becomes, keeping its id. Only the tool's own settings reach the verb: anything else
 * in the call is dropped, so a call can never choose the verb's action or reach its other settings. A call missing a
 * setting, or with one that does not fit, comes back `invalid`, so it is refused with what it needs and nothing runs.
 * Any other call comes back as it is.
 */
export function toVerbCall(call: ToolCall): ToolCall {
  const tool = own(call.name);
  return tool ? asVerbCall(tool, call) : call;
}

/** The verb call one small tool's call becomes (toVerbCall), for a host that brings small tools of its own. */
export function asVerbCall(tool: SmallTool, call: ToolCall): ToolCall {
  if (call.invalid) return call;
  const args: Args = {};
  const need: string[] = [];
  const wrong: string[] = [];
  for (const [k, s] of Object.entries(tool.settings)) {
    const given = Object.prototype.hasOwnProperty.call(call.args, k) ? call.args[k] : undefined;
    if (given === undefined || given === null) {
      need.push(k);
      continue;
    }
    const v = valueFor(given, s);
    const must = misfit(v, s);
    if (must) wrong.push(`${k} must be ${must}`);
    else Object.defineProperty(args, k, { value: v, enumerable: true, writable: true, configurable: true });
  }
  if (need.length || wrong.length)
    return {
      ...call,
      invalid: `${[need.length ? `${call.name} needs ${need.join(', ')}.` : '', wrong.length ? `In ${call.name}, ${wrong.join('; ')}.` : '']
        .filter(Boolean)
        .join(' ')} Nothing was changed. Send the call again with every setting filled in.`
    };
  return { ...call, name: tool.verb, args: tool.to(args) };
}

/**
 * The tools a chat offers and the names it always loads, with small tools on only for Editmamei AI on the verb surface.
 * Small names join the always-loaded list only then: the verb crop shares its name with the small crop.
 */
export function smallToolsFor(
  specs: readonly ToolSpec[],
  { editmameiAi, verbSurface, liveFilters = false }: { editmameiAi: boolean; verbSurface: boolean } & SmallToolOptions
): { specs: ToolSpec[]; small: boolean; alwaysLoaded: string[] } {
  if (!editmameiAi || !verbSurface) return { specs: [...specs], small: false, alwaysLoaded: [] };
  const offered = withSmallTools(specs, { liveFilters });
  const names = smallToolNames(offered);
  return { specs: offered, small: names.length > 0, alwaysLoaded: names };
}

/** For the system prompt with small tools on: a plan, a guide or a tool's answer speaks in verbs, which these replace. */
export const SMALL_TOOLS_NOTE =
  'Plans, guides and tool answers may name tools you do not have. Use yours: preview is look (or look_closer); get_histogram is brightness_numbers; add_adjustment type=levels, curves, exposure, vibrance, black_and_white or color_balance are your levels, curves, exposure, color_strength, black_and_white and color_balance; type=clarity is clarity_and_dehaze; type=hue_saturation is shift_color; develop is tone_and_color; select mode=... is your select tools; retouch is remove_selected; crop is crop or crop_to_shape; transform_image op=rotate is straighten, or turn_photo for a quarter or half turn, and op=flip is mirror_photo; smart_sharpen is sharpen; layer op=set is change_layer; new_canvas is blank_canvas. Skip steps none of your tools can do.';
