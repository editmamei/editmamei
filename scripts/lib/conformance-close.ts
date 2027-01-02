/**
 * How the conformance kit (scripts/conformance.ts) closes what it opened. A document that stays
 * open is a failure of its case: the next cases then run in an editor that fills up, and the
 * person running the kit finds the charts in it afterwards. It also says when a run proved nothing.
 */

export interface CallResult {
  isError?: boolean;
  content?: { type: string; text?: string }[];
  structuredContent?: Record<string, unknown>;
}

export type Call = (name: string, args: Record<string, unknown>) => Promise<CallResult>;

export function textOf(r: CallResult): string {
  return (r.content ?? [])
    .filter((c) => c.type === 'text')
    .map((c) => c.text)
    .join(' ')
    .slice(0, 400);
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Close a case's document without saving. A close that fails fails the row, after its own error. */
export async function closeCase(
  call: Call,
  document: string,
  row: { verdict: string; error?: string }
): Promise<void> {
  const why = await call('close_photo', { document, save: false }).then(
    (r) => (r.isError ? textOf(r) : undefined),
    messageOf
  );
  if (why === undefined) return;
  row.verdict = 'failed';
  row.error = `${row.error ? `${row.error}; then ` : ''}close_photo: ${why}`;
}

/** What is wrong with a run that measured nothing: it must not pass for a clean one. */
export function nothingCompared(
  rows: readonly { error?: string; diff?: unknown }[]
): string | undefined {
  if (rows.some((r) => r.diff)) return undefined;
  if (!rows.length) return 'no case was run (does --only name one?)';
  const first = rows.find((r) => r.error)?.error ?? 'no reason given';
  return `none of the ${rows.length} cases could be compared; the first: ${first}`;
}

/** What is wrong at the end of a run: documents of its own still open, or no answer about them. */
export async function leftOpen(
  call: Call,
  opened: ReadonlySet<string>
): Promise<string | undefined> {
  if (opened.size === 0) return undefined;
  try {
    const r = await call('inspect', { what: 'documents' });
    if (r.isError) return `could not list the open documents: ${textOf(r)}`;
    const { documents = [], unreachable = [] } = (r.structuredContent ?? {}) as {
      documents?: { document: string }[];
      unreachable?: string[];
    };
    const left = documents.map((d) => d.document).filter((id) => opened.has(id));
    if (left.length) return `still open: ${left.join(', ')}`;
    return unreachable.length
      ? `could not list the open documents: ${unreachable.join('; ')}`
      : undefined;
  } catch (e) {
    return `could not list the open documents: ${messageOf(e)}`;
  }
}
