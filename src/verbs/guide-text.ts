/**
 * The plain text of guided verbs (decision 97): caps, the pointer a description ends with, and
 * the hint a refused call carries. No imports, so the catalog and define.ts can use it freely.
 */
/** A guided verb's description, as served: when to pick it, ops, and the guide pointer. */
export const GUIDED_DESCRIPTION_CAP = 800;
/** A guided verb's field line, as served. */
export const GUIDED_FIELD_CAP = 200;

/** The line a guided verb's description ends with. */
export function guidePointer(verb: string): string {
  return `\nFields, examples and results: tool_guide tool=${verb}.`;
}

/** The guide call for a refused call to a guided verb. */
export function guideHint(verb: string, op?: string): string {
  return ` How to call it: tool_guide tool=${verb}${op ? ` op=${op}` : ''}.`;
}

/** The actions a field's text starts with (defineVerb): "fill, patch: " of "fill, patch: How far.". */
export function takersIn(text: string, ops: readonly string[]): string[] {
  const names = /^([a-z]\w*(?:, [a-z]\w*)*): /.exec(text)?.[1]!.split(', ') ?? [];
  return names.every((n) => ops.includes(n)) ? names : [];
}

/**
 * The leading whole sentences of `text` that fit in `cap` characters, so a warning in a second
 * sentence ("Photoshop. false bakes it.") still reaches the AI. A first sentence longer than `cap`
 * on its own is cut at a word.
 */
export function leadSentences(text: string, cap = GUIDED_FIELD_CAP): string {
  const t = text.trim();
  const ends = [...t.matchAll(/[.!?](?=\s|$)/g)].map((m) => (m.index ?? 0) + 1);
  if (!ends.length || ends[ends.length - 1] < t.length) ends.push(t.length);
  let s = t.slice(0, ends[0]);
  for (const end of ends.slice(1)) {
    if (end > cap) break;
    s = t.slice(0, end);
  }
  if (s.length > cap) {
    const cut = s.slice(0, cap - 1);
    const space = cut.lastIndexOf(' ');
    s = `${(space > cap / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:(]+$/, '')}…`;
  }
  return s;
}
