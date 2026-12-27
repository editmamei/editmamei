/**
 * The verb layer's check of a call's own fields, before any editor is chosen. A mistake is refused
 * with what to send instead, never passed on to an editor's tool that would silently ignore it:
 *   - a field the verb doesn't have (and the new name when it's an old tool's field);
 *   - a field the chosen op doesn't take, naming the ops that do;
 *   - a field the op can't run without;
 *   - a value of the wrong type, outside its range, or not one of its allowed values.
 */
import { listsOpFields, opsTaking } from './define.js';
import { coerceScalars, schemaProblems, type Schema } from './schema-check.js';
import { VerbError, type VerbSpec } from './types.js';

/** The verb layer's own fields, which every document verb takes. */
export const LAYER_FIELDS: ReadonlySet<string> = new Set(['document', 'editor', 'editor_options']);

/** Old tools' field names and what a verb calls them now. */
const RENAMED_FIELDS: Record<string, string> = {
  image: 'document',
  image_id: 'document',
  document_id: 'document',
  doc_id: 'document',
  layer_name: 'layer',
  layer_id: 'layer',
  path: 'file_path',
  output_path: 'file_path',
};

/**
 * A field an op doesn't take, read as the one it does when the meaning can only be that: `name`
 * on an op that takes only `layer` names the layer; a size in pixels under another name is `px`.
 */
const OP_FIELD_ALIASES: ReadonlyArray<readonly [string, string]> = [
  ['name', 'layer'],
  ['amount_px', 'px'],
  ['pixels', 'px'],
  ['radius', 'radius_px'],
];

function opLabel(verb: VerbSpec, op: string): string {
  return verb.opField ? `${verb.opField}=${op}` : verb.name;
}

/** The fields `op` takes, in schema order (the op field first). */
export function fieldsOfOp(verb: VerbSpec, op: string): string[] {
  const props = Object.keys(verb.input.properties ?? {});
  if (!listsOpFields(verb)) return props;
  const spec = verb.ops.find((o) => o.name === op);
  const allowed = new Set([
    ...(verb.opField ? [verb.opField] : []),
    ...(verb.common ?? []),
    ...(spec?.fields ?? []),
  ]);
  return props.filter((p) => allowed.has(p));
}

/** The fields `op` takes besides the op field, for a refusal's "takes:" list. */
function takes(verb: VerbSpec, op: string): string {
  return (
    fieldsOfOp(verb, op)
      .filter((f) => f !== verb.opField)
      .join(', ') || 'no other fields'
  );
}

/** Formats a `format` field may name, and the file extensions that pick each one. */
const FORMAT_EXTENSIONS: Record<string, string[]> = {
  jpg: ['jpg', 'jpeg'],
  jpeg: ['jpg', 'jpeg'],
  png: ['png'],
  psd: ['psd'],
  tif: ['tif', 'tiff'],
  tiff: ['tif', 'tiff'],
  webp: ['webp'],
  pdf: ['pdf'],
  xcf: ['xcf'],
};

/**
 * A call in the forms an AI sends without reading the guide, read as the verb's own: `op` for a
 * verb whose op field has another name (inspect's what), an object or list sent as a JSON string,
 * and a `format` that agrees with file_path's extension. Anything else is left for the check.
 */
export function normalizeCall(
  verb: VerbSpec,
  raw: Record<string, unknown>
): Record<string, unknown> {
  const out = { ...raw };
  const props = (verb.input.properties ?? {}) as Record<string, Schema>;
  if (
    verb.opField &&
    verb.opField !== 'op' &&
    !('op' in props) &&
    out.op !== undefined &&
    out[verb.opField] === undefined
  ) {
    out[verb.opField] = out.op;
    delete out.op;
  }
  if (verb.opField && out[verb.opField] === undefined) {
    const inferred = inferOp(verb, out, props);
    if (inferred) out[verb.opField] = inferred;
  }
  const op = verb.opField ? out[verb.opField] : 'default';
  if (typeof op === 'string' && (!verb.opField || verb.ops.some((o) => o.name === op))) {
    const taken = new Set(fieldsOfOp(verb, op));
    for (const [from, to] of OP_FIELD_ALIASES) {
      if (out[from] === undefined || out[to] !== undefined) continue;
      if (taken.has(from) || !taken.has(to)) continue;
      out[to] = out[from];
      delete out[from];
    }
  }
  for (const [k, v] of Object.entries(out)) {
    const s = props[k];
    if (typeof v !== 'string' || !s) continue;
    const types = [s.type ?? []].flat();
    const t = v.trim();
    const wantsObject = types.includes('object') && t.startsWith('{');
    const wantsList = types.includes('array') && t.startsWith('[');
    if (!wantsObject && !wantsList) continue;
    try {
      out[k] = JSON.parse(t);
    } catch {
      // Not JSON after all: the check names the field and its type.
    }
  }
  // A {width, height} object sent as [width, height], the way a size is often written.
  for (const [k, v] of Object.entries(out)) {
    const s = props[k];
    const p = s?.properties as Record<string, unknown> | undefined;
    let list = v;
    if (typeof v === 'string' && v.trim().startsWith('[')) {
      try {
        list = JSON.parse(v.trim());
      } catch {
        continue;
      }
    }
    if (
      p &&
      'width' in p &&
      'height' in p &&
      ![s.type ?? []].flat().includes('array') &&
      Array.isArray(list) &&
      (list.length === 1 || list.length === 2) &&
      list.every((n) => typeof n === 'number')
    ) {
      out[k] = list.length === 2 ? { width: list[0], height: list[1] } : { width: list[0] };
    }
  }
  if (
    typeof out.format === 'string' &&
    !('format' in props) &&
    'file_path' in props &&
    typeof out.file_path === 'string'
  ) {
    const format = out.format.toLowerCase().replace(/^\./, '');
    const ext = /\.([a-z0-9]+)$/i.exec(out.file_path)?.[1]?.toLowerCase() ?? '';
    if (!(FORMAT_EXTENSIONS[format] ?? [format]).includes(ext)) {
      throw new VerbError(
        `format ${out.format} doesn't match file_path${ext ? `'s .${ext}` : ', which has no extension'}: ` +
          'the extension picks the format, so end file_path with the one you want.',
        'bad_input',
        { fields: ['format'] }
      );
    }
    delete out.format;
  }
  return out;
}

/**
 * The op a call without one means: the verb's defaultOp when it gives no field of its own, else
 * the one op that takes every field given and has what it requires, unless that op deletes or
 * flattens (or the verb is destructive); with none like that, the defaultOp if it takes them all.
 * Undefined when that's not one.
 */
function inferOp(
  verb: VerbSpec,
  args: Record<string, unknown>,
  props: Record<string, Schema>
): string | undefined {
  const common = new Set(verb.common ?? []);
  const given = Object.keys(args).filter(
    (k) => args[k] !== undefined && k in props && !LAYER_FIELDS.has(k) && !common.has(k)
  );
  if (!given.length) return verb.defaultOp;
  if (!listsOpFields(verb) || verb.destructive) return undefined;
  const fits = verb.ops.filter(
    (o) =>
      !o.namedOnly &&
      given.every((k) => (o.fields ?? []).includes(k)) &&
      (o.requires ?? []).every((r) => args[r] !== undefined)
  );
  if (fits.length) {
    return fits.length === 1 && !DESTRUCTIVE_OP.test(fits[0].name) ? fits[0].name : undefined;
  }
  // The default op, when what it lacks may only have another name.
  const usual = verb.ops.find((o) => o.name === verb.defaultOp);
  return usual && given.every((k) => (usual.fields ?? []).includes(k)) ? usual.name : undefined;
}

/** Ops never guessed from the fields alone: each deletes, merges or replaces something. */
const DESTRUCTIVE_OP =
  /^(remove|delete|clear|flatten|merge|apply|rasterize|bake|discard|replace|reset)(_|$)/;

/** What the op can't run without and the call lacks. A call that re-tunes something lacks nothing. */
function missingOf(verb: VerbSpec, op: string, args: Record<string, unknown>): string[] {
  if (verb.editField !== undefined && args[verb.editField] !== undefined) return [];
  const needed = verb.ops.find((o) => o.name === op)?.requires ?? [];
  return needed.filter((k) => args[k] === undefined || args[k] === null);
}

/** `args` checked for `op`, with numeric and boolean strings coerced. Throws VerbError. */
export function checkVerbArgs(
  verb: VerbSpec,
  op: string,
  args: Record<string, unknown>
): Record<string, unknown> {
  const properties = (verb.input.properties ?? {}) as Record<string, Schema>;
  // The op field was checked already (VerbEngine.opOf).
  const own = Object.keys(args).filter(
    (k) => !LAYER_FIELDS.has(k) && k !== verb.opField && args[k] !== undefined
  );

  const unknown = own.filter((k) => !(k in properties));
  if (unknown.length) {
    const hints = unknown
      .filter(
        (k) =>
          RENAMED_FIELDS[k] && (RENAMED_FIELDS[k] in properties || RENAMED_FIELDS[k] === 'document')
      )
      .map((k) => `${k} is now ${RENAMED_FIELDS[k]}`);
    throw new VerbError(
      `${verb.name} has no field ${unknown.join(', ')}.` +
        (hints.length ? ` ${hints.join('; ')}.` : '') +
        ` ${opLabel(verb, op)} takes: ${takes(verb, op)}.`,
      'unsupported_field',
      { fields: unknown }
    );
  }

  if (listsOpFields(verb)) {
    const allowed = new Set(fieldsOfOp(verb, op));
    const misplaced = own.filter((k) => !allowed.has(k));
    if (misplaced.length) {
      const where = misplaced.map((k) => {
        const users = opsTaking(verb, k).map((o) => o.name);
        return users.length && verb.opField
          ? `${k} is for ${verb.opField}=${users.join(' or ')}`
          : `${k} isn't used here`;
      });
      const lacks = missingOf(verb, op, args);
      throw new VerbError(
        `${opLabel(verb, op)} doesn't take ${misplaced.join(', ')} (${where.join('; ')}). ` +
          `It takes: ${takes(verb, op)}.` +
          (lacks.length ? ` It also needs ${lacks.join(', ')}.` : ''),
        'unsupported_field',
        { fields: misplaced }
      );
    }
    const missing = missingOf(verb, op, args);
    if (missing.length) {
      throw new VerbError(`${opLabel(verb, op)} needs ${missing.join(', ')}.`, 'bad_input', {
        fields: missing,
      });
    }
  }

  const coerced = coerceScalars(args, properties);
  // Types and values are checked only on verbs written in the new form: an older verb's schema is
  // merged from several editors' tools, and its enums can be narrower than what the tool takes
  // (ps_filter's mode lists one filter's modes only), so checking them would refuse valid calls.
  if (!listsOpFields(verb)) return coerced;
  const mine: Record<string, unknown> = {};
  for (const k of own) mine[k] = coerced[k];
  const problems = schemaProblems(mine, { type: 'object', properties }, verb.name);
  if (problems.length) throw new VerbError(problems.join('; '), 'bad_input');
  return coerced;
}
