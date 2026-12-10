/**
 * A strict JSON Schema check for the subset the engine's schemas use: type (or a list of types),
 * enum, minimum/maximum, pattern, items, minItems/maxItems, properties/required and oneOf.
 *
 * Strict where the tool validator (utils/validate.ts) is lenient on purpose: an object key the
 * schema doesn't declare is an error at every depth, never dropped. That is how a renamed field
 * is caught: the verb layer refuses a field no op takes, and the contract test refuses a binding
 * that sends an editor's tool a field the tool doesn't declare.
 */

export interface Schema {
  type?: string | readonly string[];
  enum?: readonly unknown[];
  minimum?: number;
  maximum?: number;
  pattern?: string;
  items?: Schema;
  minItems?: number;
  maxItems?: number;
  properties?: Record<string, Schema>;
  required?: readonly string[];
  oneOf?: readonly Schema[];
  [k: string]: unknown;
}

function typeOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value;
}

function typeMatches(value: unknown, type: string): boolean {
  const t = typeOf(value);
  if (type === 'number') return t === 'number' || t === 'integer';
  return t === type;
}

/**
 * Every problem with `value` against `schema`, as "path: what's wrong". Empty when it conforms.
 * `strictObjects` (default true) refuses keys a schema with `properties` doesn't declare.
 */
export function schemaProblems(
  value: unknown,
  schema: Schema | undefined,
  path = 'args',
  strictObjects = true
): string[] {
  if (!schema) return [];
  if (schema.oneOf) {
    const fits = schema.oneOf.filter(
      (s) => schemaProblems(value, s, path, strictObjects).length === 0
    );
    if (fits.length === 0) return [`${path}: matches none of the allowed shapes`];
  }
  const types = schema.type === undefined ? [] : [schema.type].flat();
  if (types.length && !types.some((t) => typeMatches(value, t))) {
    return [`${path}: expected ${types.join(' or ')}, got ${typeOf(value)}`];
  }
  const out: string[] = [];
  if (schema.enum && !schema.enum.includes(value as never)) {
    out.push(`${path}: ${JSON.stringify(value)} is not one of ${schema.enum.join(', ')}`);
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) {
      out.push(`${path}: ${value} is below the minimum ${schema.minimum}`);
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      out.push(`${path}: ${value} is above the maximum ${schema.maximum}`);
    }
  }
  if (typeof value === 'string' && schema.pattern && !new RegExp(schema.pattern).test(value)) {
    out.push(`${path}: ${JSON.stringify(value)} doesn't match ${schema.pattern}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      out.push(`${path}: needs at least ${schema.minItems} items`);
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      out.push(`${path}: takes at most ${schema.maxItems} items`);
    }
    if (schema.items) {
      value.forEach((v, i) => out.push(...schemaProblems(v, schema.items, `${path}[${i}]`)));
    }
  }
  if (typeOf(value) === 'object' && schema.properties) {
    const obj = value as Record<string, unknown>;
    for (const r of schema.required ?? []) {
      if (obj[r] === undefined) out.push(`${path}.${r}: required`);
    }
    for (const [k, v] of Object.entries(obj)) {
      const sub = schema.properties[k];
      if (!sub) {
        if (strictObjects) {
          out.push(
            `${path}.${k}: not a field here (${path} takes ${Object.keys(schema.properties).join(', ')})`
          );
        }
        continue;
      }
      if (v === undefined) continue;
      out.push(...schemaProblems(v, sub, `${path}.${k}`, strictObjects));
    }
  }
  return out;
}

/**
 * A copy of `args` with top-level numeric and boolean strings turned into what the schema asks
 * for ("12" for a number field, "true" for a boolean). Some clients send every value as a string.
 */
export function coerceScalars(
  args: Record<string, unknown>,
  properties: Record<string, Schema>
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...args };
  for (const [k, v] of Object.entries(args)) {
    const types = [properties[k]?.type ?? []].flat();
    // A number where only a string fits (an id given as 12 for "12").
    if (
      typeof v === 'number' &&
      Number.isFinite(v) &&
      types.length === 1 &&
      types[0] === 'string'
    ) {
      out[k] = String(v);
      continue;
    }
    if (typeof v !== 'string') continue;
    if (types.includes('string')) continue;
    if ((types.includes('number') || types.includes('integer')) && v.trim() !== '') {
      const n = Number(v);
      if (Number.isFinite(n)) out[k] = n;
    } else if (types.includes('boolean') && (v === 'true' || v === 'false')) {
      out[k] = v === 'true';
    }
  }
  return out;
}
