/**
 * The calls needs.test.ts tries: each op bare, with each field, with each allowed value of a field
 * and with each pair of fields, in every editor that runs it.
 */
import { TARGET_FIELDS } from '@editmamei/verbs/correct/target.ts';
import type { Schema } from '@editmamei/verbs/schema-check.ts';
import { fieldsOfOp } from '@editmamei/verbs/check-args.ts';
import type { VerbSpec } from '@editmamei/verbs/types.ts';
import { exampleOf, sampleOf, type Args } from './probe.ts';

export interface TriedCall {
  /** What was added to the op's needed fields, for a failure's message. */
  how: string;
  args: Args;
}

const STOPS = [
  { color: '#101820', at: 0 },
  { color: '#f2e9d8', at: 100 },
];
const NO_WEIGHT = { red: 0, green: 0, blue: 0 };

/** A field the engine answers itself, before an editor sees the call (target.test.ts). */
export const isTarget = (field: string): boolean =>
  (TARGET_FIELDS as readonly string[]).includes(field);

/** Calls that only go wrong with three fields or more, or with one part of a value. */
const LONGER: Record<string, readonly Args[]> = {
  'fill gradient_layer': [
    { stops: STOPS, start: [0, 0], end: [90, 0], angle_degrees: 30 },
    { stops: STOPS, start: [0, 0], end: [90, 0], scale_percent: 80 },
    { stops: STOPS, start: [0, 0], end: [90, 0], center: [50, 50], radius_px: 40 },
    { stops: STOPS, center: [50, 50], radius_px: 40, angle_degrees: 30 },
    { stops: STOPS, center: [50, 50], radius_px: 40, offset_percent: [5, 5] },
  ],
  'add_adjustment levels': [
    { in_low: 200, in_high: 20 },
    { in_low: 200, in_high: 20, edit: 1 },
  ],
  'add_adjustment channel_mixer': [
    { monochrome: true, gray: { red: 40, constant: 10 } },
    { monochrome: true, gray: NO_WEIGHT, preserve_luminosity: true },
    { monochrome: true, gray: { red: 40 }, red: { red: 100 } },
    { monochrome: true, gray: { red: 40 }, preserve_luminosity: true, edit: 1 },
  ],
  'add_adjustment black_and_white': [{ edit: 1, layer: 'Photo' }],
  'add_effect distort': [
    { style: 'wave', wavelength_min: 90, wavelength_max: 20 },
    { style: 'wave', wavelength_min: 200 },
    { style: 'wave', amplitude_max: 2 },
  ],
  'layer group': [{ name: 'Set', layers: ['Photo', 'Photo'] }],
  'layer_mask gradient': [
    { from: [10, 10], to: [10, 10] },
    { from: [10, 10], to: [80, 60] },
  ],
  new_canvas: [
    { width: 40, height: 40, fill: '#336699' },
    { width: 40, height: 40, bit_depth: 32, color_mode: 'grayscale' },
  ],
  'text create': [
    {
      text: 'Hi',
      on_object: { label: 'sign' },
      box: { width: 40, height: 20 },
    },
  ],
  find_objects: [
    { kind: 'faces', min_object_confidence: 0.5 },
    { kind: 'objects', min_face_confidence: 0.5 },
  ],
  'relight render': [
    {
      lights: [
        { from_left_pct: 20, height_pct: 80 },
        { from_left_pct: 80, height_pct: 80 },
      ],
    },
    { lights: [{ color: '#ffcc88', color_kelvin: 3200 }] },
    { lights: [{ color: '#ffcc88' }] },
  ],
  'retouch fill': [{ object: { label: 'sign', max_px: 900 } }],
  open_photo: [{ file_path: 'C:/Photos/field.dng', bit_depth: 32 }],
};

export function callsOf(verb: VerbSpec, op: string): TriedCall[] {
  const example = exampleOf(verb, op);
  if (verb.opField) delete example[verb.opField];
  const requires = verb.ops.find((o) => o.name === op)?.requires ?? [];
  const need = Object.fromEntries(requires.map((r) => [r, sampleOf(verb, op, r)]));
  const fields = fieldsOfOp(verb, op).filter((f) => f !== verb.opField && !isTarget(f));
  const free = fields.filter((f) => !(f in need));
  const props = verb.input.properties as Record<string, Schema>;
  const out: TriedCall[] = [
    { how: 'example', args: example },
    { how: 'needed fields only', args: need },
    ...requires.map((r) => ({
      how: `without ${r}`,
      args: Object.fromEntries(Object.entries(need).filter(([k]) => k !== r)),
    })),
  ];
  const key = verb.opField ? `${verb.name} ${op}` : verb.name;
  (LONGER[key] ?? []).forEach((args, i) => out.push({ how: `longer ${i + 1}`, args }));
  for (const f of fields) {
    const value = sampleOf(verb, op, f);
    if (free.includes(f)) out.push({ how: `with ${f}`, args: { ...need, [f]: value } });
    out.push({ how: `example with ${f}`, args: { ...example, [f]: value } });
    const values = props[f]?.type === 'boolean' ? [true, false] : (props[f]?.enum ?? []);
    for (const v of values) {
      out.push({ how: `with ${f} ${String(v)}`, args: { ...need, [f]: v } });
      out.push({ how: `example with ${f} ${String(v)}`, args: { ...example, [f]: v } });
    }
  }
  free.forEach((f, i) => {
    for (const g of free.slice(i + 1)) {
      const pair = { [f]: sampleOf(verb, op, f), [g]: sampleOf(verb, op, g) };
      out.push({ how: `with ${f} and ${g}`, args: { ...need, ...pair } });
    }
  });
  return out;
}

/** The ops LONGER names, so a renamed op can't drop its calls unseen. */
export const LONGER_KEYS = Object.keys(LONGER);
