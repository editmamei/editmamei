/**
 * Editor-tagged document ids: `ps:1234`, `gimp:3`, `pc:2`, or a host editor's own prefix. A verb
 * that acts on a document takes one, so a call can never land in the wrong editor. A bare number is
 * accepted only when exactly one editor is loaded, where it can't be ambiguous.
 */
import { BUILTIN_EDITORS, type EditorSet } from './editors.js';
import { VerbError, type DocRef, type EditorId } from './types.js';

export function formatDoc(doc: DocRef, editors: EditorSet = BUILTIN_EDITORS): string {
  return `${editors.prefix(doc.editor)}:${doc.id}`;
}

/** How a set's ids look, for a message: `"ps:1234" or "gimp:3"`. */
function idExamples(editors: EditorSet): string {
  if (editors.builtinOnly) return '"ps:1234" or "gimp:3"';
  return editors.all.map((d) => `"${d.prefix}:3"`).join(' or ');
}

/**
 * Parse a document argument. Returns undefined for an absent value. `loaded` is the editors whose
 * surface is loaded; a bare id is read as belonging to the only one.
 */
export function parseDoc(
  value: unknown,
  loaded: readonly EditorId[],
  editors: EditorSet = BUILTIN_EDITORS
): DocRef | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'number' && Number.isFinite(value)) {
    return bareId(String(value), loaded, editors);
  }
  if (typeof value !== 'string') {
    throw new VerbError(`document must be an id like ${idExamples(editors)}.`, 'bad_input');
  }
  const m = /^([a-z]+):(.+)$/.exec(value.trim());
  if (!m) return bareId(value.trim(), loaded, editors);
  const editor = editors.byPrefix(m[1]);
  if (!editor) {
    const use = editors.builtinOnly
      ? 'ps:, gimp: or pc:'
      : editors.all.map((d) => `${d.prefix}:`).join(' or ');
    throw new VerbError(
      `Unknown editor prefix "${m[1]}" in document "${value}". Use ${use}.`,
      'bad_input'
    );
  }
  return { editor: editor.id, id: m[2] };
}

function bareId(id: string, loaded: readonly EditorId[], editors: EditorSet): DocRef {
  if (loaded.length === 1) return { editor: loaded[0], id };
  const like = editors.builtinOnly ? `ps:${id}` : `${editors.all[0]?.prefix ?? 'ps'}:${id}`;
  throw new VerbError(
    `Document "${id}" doesn't say which editor it is in. Use the id inspect or open_photo returned, like "${like}".`,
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

/**
 * The `document` field for an instance's editors: the built-in wording when it has only those.
 * Where the host keeps conversations apart there is no fallback to the editor's active document.
 */
export function documentFieldFor(
  editors: EditorSet,
  perConversation = false
): Record<string, unknown> {
  if (editors.builtinOnly && !perConversation) return documentField;
  const ids = editors.all.map((d) => `"${d.prefix}:<id>"`).join(' or ');
  return {
    type: 'string',
    description:
      `Which open document, as open_photo or inspect returned it: ${ids}. ` +
      (perConversation
        ? 'Left out: the one this conversation last used.'
        : 'Left out: the one this session last used, else the active one.'),
  };
}

/** The `editor` field: a preference, honoured when that editor is loaded. */
export const editorField = {
  type: 'string',
  enum: ['photoshop', 'gimp', 'photocraft'],
  description:
    'Which editor to use. Default: the one the document is in, then your default editor, then the best one installed.',
} as const;

/** The `editor` field for an instance's editors: its enum is that instance's ids only. */
export function editorFieldFor(editors: EditorSet): Record<string, unknown> {
  if (editors.builtinOnly) return editorField;
  return { ...editorField, enum: editors.ids };
}
