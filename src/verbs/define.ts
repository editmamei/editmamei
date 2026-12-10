/**
 * Writing a verb once: `defineVerb` turns a verb's parts (what it does, when to use it, each op's
 * one-line summary, fields and example) into the VerbSpec the engine serves. The description the
 * AI reads is assembled from those parts, so an op's line, the example and the field list can't
 * drift apart: lint.ts checks every name in them against the schema.
 */
import { GUIDED_DESCRIPTION_CAP, guidePointer } from './guide-text.js';
import type { OpSpec, VerbSpec } from './types.js';

export interface VerbDef extends Omit<VerbSpec, 'description'> {
  /** What the verb does, one or two sentences. */
  what: string;
  /** When to use it, and what to use instead nearby. */
  when?: string;
}

/**
 * The description the AI reads: what, when, one line per op, then one example. A guided verb ends
 * with the guide pointer instead of the example: its description is for choosing it. When its op
 * lines would pass the guided cap, it lists the op names alone; the guide has each op's line.
 */
export function composeDescription(def: VerbDef): string {
  const head = [def.what.trim(), def.when?.trim()].filter(Boolean).join(' ');
  const listed = def.ops.filter((o) => o.summary);
  let text = head;
  if (def.opField && listed.length) {
    text += `\n${def.opField}:`;
    for (const o of listed)
      text += `\n- ${o.name}${o.tier === 'pro' ? ' (Pro)' : ''}: ${o.summary}`;
  } else if (!def.opField && def.ops[0]?.summary) {
    text += ` ${def.ops[0].summary}`;
  }
  if (def.guide) {
    const pointer = guidePointer(def.name);
    if (def.opField && text.length + pointer.length > GUIDED_DESCRIPTION_CAP) {
      text = `${head}\n${def.opField}: ${def.ops.map((o) => o.name).join(', ')}.`;
    }
    return text + pointer;
  }
  const example = def.ops.find((o) => o.example)?.example;
  if (example) text += `\nExample: ${JSON.stringify(example)}`;
  return text;
}

/** The ops that take `field`, when the verb's ops list their fields. */
export function opsTaking(def: Pick<VerbSpec, 'ops' | 'common'>, field: string): OpSpec[] {
  if (def.common?.includes(field)) return def.ops;
  return def.ops.filter((o) => o.fields?.includes(field));
}

/** Whether the verb's ops list their fields (and so calls are checked field by op). */
export function listsOpFields(def: Pick<VerbSpec, 'ops'>): boolean {
  return def.ops.some((o) => o.fields !== undefined);
}

export function defineVerb(def: VerbDef): VerbSpec {
  const { what: _what, when: _when, ...rest } = def;
  const properties: Record<string, unknown> = { ...(def.input.properties ?? {}) };
  if (def.opField) {
    const own = (properties[def.opField] ?? {}) as Record<string, unknown>;
    properties[def.opField] = {
      ...own,
      type: 'string',
      enum: def.ops.map((o) => o.name),
      description: own.description ?? `One per call. Each value's fields are listed above.`,
    };
  }
  if (listsOpFields(def)) {
    for (const [field, value] of Object.entries(properties)) {
      if (field === def.opField) continue;
      const users = opsTaking(def, field);
      if (users.length === 0 || users.length === def.ops.length) continue;
      const p = value as Record<string, unknown>;
      const prefix = `${users.map((o) => o.name).join(', ')}: `;
      const desc = typeof p.description === 'string' ? p.description : '';
      if (!desc.startsWith(prefix)) properties[field] = { ...p, description: prefix + desc };
    }
  }
  const required = [
    ...new Set([...(def.opField ? [def.opField] : []), ...(def.input.required ?? [])]),
  ];
  return {
    ...rest,
    description: composeDescription(def),
    input: { ...def.input, properties, ...(required.length ? { required } : {}) },
  };
}
