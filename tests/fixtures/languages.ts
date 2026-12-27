/**
 * Text in the languages the sweeps send through the verbs (tests/verbs/languages.test.ts,
 * tests/editors/photocraft-languages.test.ts, tests/spec/languages.test.ts), and how a sweep puts a
 * sample in a call and compares what came out.
 *
 * A sweep expects no particular output. It runs each call twice, once with PLAIN and once with a
 * sample, and the two must match except for the value itself. So a value that arrives garbled, cut
 * short or differently escaped fails, and a new tool is covered without a line of its own.
 */
import type { Schema } from '@editmamei/verbs/schema-check.ts';
import { checkVerbArgs, fieldsOfOp } from '@editmamei/verbs/check-args.ts';
import { resolvePlaces } from '@editmamei/verbs/places.ts';
import { VerbError, type VerbSpec } from '@editmamei/verbs/types.ts';

/** The ASCII value every sample is compared with. */
export const PLAIN = 'Quick zebra 7';

/** A value no document here has, for the check that a field is read at all. */
export const ABSENT = 'Slow otter 4';

/** Composed (NFC) text, but for the last. Each is here for the letters its comment names. */
export const LANGUAGES: Record<string, string> = {
  // Accents, tildes and a cedilla, upper and lower case.
  Portuguese: 'PROMOÇÃO de verão até às três',
  // Right to left, with joined letters, a vowel mark and Arabic digits.
  Arabic: 'تخفيضات الصَّيف ٢٥',
  // Letters combined with vowel signs and a virama.
  Hindi: 'गर्मी की छुट्टियाँ',
  // Umlauts and a sharp s, whose capital is two letters.
  German: 'Größe der Straßenlöwen',
  // Kanji, both kana, a long vowel mark and full-width punctuation.
  Japanese: '夏のセール、東京タワー',
  // Syllables made of several letters.
  Korean: '여름 할인 행사',
  // Ligature, accents and a typographic apostrophe.
  French: 'L’œuvre brûlée à Noël',
  // Dotted and dotless i, whose capitals differ from English.
  Turkish: 'İstanbul ışığı ÇĞŞ',
  // Two marks stacked on one letter.
  Vietnamese: 'Phở đặc biệt mùa hè ướt',
  // Outside the 16-bit range: a joined family, a skin tone and a flag.
  Emoji: 'Beach 🏖️ 👨‍👩‍👧 👋🏽 🇧🇷',
  // Letters and marks stored apart (NFD), as some macOS file names have them.
  Decomposed: 'Cafe\u0301 a\u0300 la cre\u0300me \u1112\u1161\u11ab',
};

/** Every sample in one value, for a path where each call is too slow to repeat per language. */
export const ALL_LANGUAGES = Object.values(LANGUAGES).join(' ');

/**
 * Fields that carry words or a name of the user's own, as `field`, `field[]` for a list's items or
 * `field.inner` for a part. Every other free-text field is in NOT_USER_TEXT, so a new one fails
 * the sweep until it is put in one of the two.
 */
export const USER_TEXT = new Set([
  'action_name',
  'action_set_name',
  'annotations[].label',
  'annotations[].layer',
  'brush',
  'camera_profile',
  'checkpoint_id',
  'edit',
  'filter',
  'font',
  'group',
  'layer',
  'layers[]',
  'name',
  'new_name',
  'path',
  'preset',
  'relative_to',
  'save_as',
  'selection_name',
  'selection_name2',
  'sky',
  'sky_name',
  'source',
  'source2',
  'source_layer',
  'text',
]);

/** Fields that carry a file or folder path. `lut` also takes a name, but a path is what varies. */
export const USER_PATHS = new Set([
  'atn_path',
  'destination_folder',
  'file_path',
  'input_files[]',
  'lut',
  'output_folder',
  'sky_file',
  'source_folder',
]);

/** Free-text fields that never hold the user's own words, and why. */
export const NOT_USER_TEXT: Record<string, string> = {
  from_document: 'a document id',
  'annotations[].color': 'a color',
  aspect: 'a ratio',
  label: "one of the object finder's names",
  'object.label': "one of the object finder's names",
  'object.which': 'a choice',
  'on_object.label': "one of the object finder's names",
  on: "one of the object finder's names",
  not_on: "one of the object finder's names",
  'on_object.which': 'a choice',
  op: "a tool's op",
  query: 'searched in the engine, sent to no editor',
  'steps[].tool': "a tool's name",
  tool: "a tool's name",
  which: 'a choice',
};

/** Every free-text field of a verb: a string with no fixed set of values and no pattern. */
export function freeTextFields(verb: VerbSpec): string[] {
  const found = new Set<string>();
  const walk = (s: Schema | undefined, path: string): void => {
    if (!s || typeof s !== 'object') return;
    if ([s.type ?? []].flat().includes('string') && !s.enum && !('pattern' in s)) found.add(path);
    for (const [k, v] of Object.entries(s.properties ?? {})) walk(v as Schema, `${path}.${k}`);
    if (s.items) walk(s.items as Schema, `${path}[]`);
    const alternatives = s as { oneOf?: Schema[]; anyOf?: Schema[] };
    for (const alt of [...(alternatives.oneOf ?? []), ...(alternatives.anyOf ?? [])]) {
      walk(alt, path);
    }
  };
  for (const [k, s] of Object.entries(verb.input.properties ?? {})) walk(s as Schema, k);
  return [...found];
}

/** The swept fields one op takes. */
export function sweptFields(verb: VerbSpec, op: string): string[] {
  const taken = new Set(fieldsOfOp(verb, op));
  return freeTextFields(verb).filter(
    (f) => (USER_TEXT.has(f) || USER_PATHS.has(f)) && taken.has(f.replace(/[[.].*$/, ''))
  );
}

/** `value` as the field holds it: itself, or a path with it as both a folder and a file name. */
export function valueFor(field: string, value: string, example: unknown): string {
  if (!USER_PATHS.has(field)) return value;
  if (/folder$/.test(field)) return `C:/Photos/${value}`;
  const old = [example].flat()[0];
  const extension =
    field === 'lut'
      ? '.cube'
      : (/\.[a-z0-9]+$/i.exec(typeof old === 'string' ? old : '')?.[0] ?? '.png');
  return `C:/Photos/${value}/${value}${extension}`;
}

/** What a field needs beside it to be read, by `verb field`. `undefined` takes a field out. */
const BESIDE: Record<string, Record<string, unknown>> = {
  'apply_image selection_name': { channel: 'saved' },
  'apply_image selection_name2': { channel2: 'saved' },
  'replace_sky sky': { sky_file: undefined },
  // A file, since the built-in skies are those of the Photoshop installed here.
  'replace_sky sky_name': { sky: undefined, sky_file: 'C:/Skies/Evening.jpg' },
};

/** The call that puts `value` in one field of an op's example, checked as the server checks it. */
export function callWith(
  verb: VerbSpec,
  op: string,
  field: string,
  value: string,
  more: Record<string, unknown> = {}
): Record<string, unknown> {
  const example = resolvePlaces(verb.ops.find((o) => o.name === op)!.example!, {
    places: new Set(['desktop'] as const),
  });
  const args = {
    ...withValue({ ...example, ...more }, field, value),
    ...BESIDE[`${verb.name} ${field}`],
  };
  const given = Object.entries(args).filter(([, v]) => v !== undefined);
  return checkVerbArgs(verb, op, Object.fromEntries(given));
}

/** The example call with `value` in `field`. */
function withValue(
  example: Record<string, unknown>,
  field: string,
  value: string
): Record<string, unknown> {
  if (field === 'annotations[].label') {
    const box = { left: 10, top: 10, right: 60, bottom: 50 };
    return { ...example, annotations: [{ type: 'rectangle', ...box, label: value }] };
  }
  if (field === 'annotations[].layer') {
    return { ...example, annotations: [{ type: 'rectangle', layer: value }] };
  }
  if (field.endsWith('[]')) {
    const key = field.slice(0, -2);
    const rest = Array.isArray(example[key]) ? (example[key] as unknown[]).slice(1) : [];
    return { ...example, [key]: [valueFor(field, value, example[key]), ...rest] };
  }
  return { ...example, [field]: valueFor(field, value, example[field]) };
}

/**
 * A script with its `\uXXXX` escapes as characters, so two spellings of it compare equal. For
 * scripts only: in a tool's arguments or an editor's answer, an escape is the bug to catch.
 */
export function unescaped(script: string): string {
  return script.replace(/\\(?:u([0-9a-fA-F]{4})|[\s\S])/g, (match, hex?: string) =>
    hex ? String.fromCharCode(parseInt(hex, 16)) : match
  );
}

/** Marks where the value was, once taken out. */
export const SLOT = '⟪value⟫';

/** What differs from call to call: temporary folders and files, helper channels and timings. */
const PER_CALL: [RegExp, string][] = [
  [/(?<=[\\/])(editmamei-[a-z-]+|pc-test|out)-[A-Za-z0-9]{6}(?=[\\/])/g, '$1-*'],
  [/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, '*'],
  [/editmamei-(keep|harden)-\d+-\d+/g, 'editmamei-$1-*'],
  [/\b\d+ ms\b/g, '* ms'],
];
const stable = (s: string): string => PER_CALL.reduce((t, [re, to]) => t.replace(re, to), s);

/** Everything in `sent`, object keys included, with each of `values` replaced by SLOT. */
function withoutValues(sent: unknown, values: string[]): unknown {
  if (typeof sent === 'string') {
    return stable(values.reduce((t, value) => t.split(value).join(SLOT), sent));
  }
  if (Array.isArray(sent)) return sent.map((v) => withoutValues(v, values));
  if (sent !== null && typeof sent === 'object') {
    return Object.fromEntries(
      Object.entries(sent).map(([k, v]) => [
        withoutValues(k, values) as string,
        withoutValues(v, values),
      ])
    );
  }
  return sent;
}

/** What one call did, for the sweeps to compare. */
export interface Outcome {
  sent: unknown;
  result?: unknown;
  refusal?: { message: string; code?: string; fields?: unknown };
}

/** Run a call and record its result or refusal, with `values` taken out. */
export async function outcomeOf(
  values: string[],
  sent: () => unknown,
  call: () => Promise<unknown>
): Promise<Outcome> {
  let result: unknown;
  let refusal: Outcome['refusal'];
  try {
    result = await call();
  } catch (e) {
    refusal = {
      message: e instanceof Error ? e.message : String(e),
      ...(e instanceof VerbError ? { code: e.code, fields: e.extra.fields } : {}),
    };
  }
  const all = { sent: sent(), result, refusal };
  return JSON.parse(JSON.stringify(withoutValues(all, values))) as Outcome;
}

/** Whether the value was sent. */
export const carriesValue = (o: Outcome): boolean => JSON.stringify(o.sent).includes(SLOT);

/** Whether the call was refused because the editor lacks this very field. */
export const lacksField = (o: Outcome, field: string): boolean =>
  o.refusal?.code === 'unsupported_field' &&
  [o.refusal.fields ?? []].flat().includes(field.replace(/[[.].*$/, ''));
