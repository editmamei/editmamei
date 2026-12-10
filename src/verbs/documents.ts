/**
 * Editor-tagged document ids: `ps:1234`, `gimp:3`, `pc:2`. A verb that acts on a document takes
 * one, so a call can never land in the wrong editor. A bare number is accepted only when exactly
 * one editor is loaded, where it can't be ambiguous.
 */
import { EDITORS, EDITOR_PREFIX, VerbError, type DocRef, type EditorId } from './types.js';

const PREFIX_TO_EDITOR = new Map<string, EditorId>(
  EDITORS.map((e) => [EDITOR_PREFIX[e], e] as const)
);

export function formatDoc(doc: DocRef): string {
  return `${EDITOR_PREFIX[doc.editor]}:${doc.id}`;
}

/**
 * Parse a document argument. Returns undefined for an absent value. `loaded` is the editors whose
 * surface is loaded; a bare id is read as belonging to the only one.
 */
export function parseDoc(value: unknown, loaded: readonly EditorId[]): DocRef | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'number' && Number.isFinite(value)) {
    return bareId(String(value), loaded);
  }
  if (typeof value !== 'string') {
    throw new VerbError('document must be an id like "ps:1234" or "gimp:3".', 'bad_input');
  }
  const m = /^([a-z]+):(.+)$/.exec(value.trim());
  if (!m) return bareId(value.trim(), loaded);
  const editor = PREFIX_TO_EDITOR.get(m[1]);
  if (!editor) {
    throw new VerbError(
      `Unknown editor prefix "${m[1]}" in document "${value}". Use ps:, gimp: or pc:.`,
      'bad_input'
    );
  }
  return { editor, id: m[2] };
}

function bareId(id: string, loaded: readonly EditorId[]): DocRef {
  if (loaded.length === 1) return { editor: loaded[0], id };
  throw new VerbError(
    `Document "${id}" doesn't say which editor it is in. Use the id inspect or open_photo returned, like "ps:${id}".`,
    'ambiguous_document'
  );
}

/** The `document` field every document verb takes. */
export const documentField = {
  type: 'string',
  description:
    'Which open document, as open_photo or inspect returned it: "ps:<id>", "gimp:<id>" or "pc:<index>". ' +
    'Left out: the one this session last used in that editor, else its active one.',
} as const;

/** The `editor` field: a preference, honoured when that editor is loaded. */
export const editorField = {
  type: 'string',
  enum: [...EDITORS],
  description:
    'Which editor to use. Default: the one the document is in, then your default editor, then the best one installed.',
} as const;
