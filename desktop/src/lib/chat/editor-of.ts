// Which editor a chat works in, for a chat that can reach several. The id of a document starts with its editor ("gimp:3").
import type { ChatMsg, EditorName } from './types';

const BY_PREFIX: Readonly<Record<string, EditorName>> = { ps: 'Photoshop', gimp: 'GIMP', pc: 'PhotoCraft' };
const BY_ID: Readonly<Record<string, EditorName>> = { photoshop: 'Photoshop', gimp: 'GIMP', photocraft: 'PhotoCraft' };

const named = (names: Readonly<Record<string, EditorName>>, key: string): EditorName | null =>
  Object.hasOwn(names, key) ? names[key] : null;

/** The editor a document is open in, by its id; null for anything that is not such an id. */
export const editorOfDocument = (id: unknown): EditorName | null =>
  typeof id === 'string' ? named(BY_PREFIX, /^([a-z]+):./.exec(id)?.[1] ?? '') : null;

/** The line an answer of the engine begins with: where the call went ("[GIMP gimp:3] (the document is open there)"). */
const WENT_TO = /^\[[A-Z][A-Za-z ]* ([a-z]+:[^\]\s]+)\] \(/;

/** The editor of the document this conversation worked on last; null while it has worked on none. */
export function editorInChat(messages: readonly ChatMsg[]): EditorName | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== 'tool' || m.pending || m.isError) continue;
    const editor = editorOfDocument(WENT_TO.exec(m.text)?.[1]) ?? editorOfDocument(m.args.document);
    if (editor) return editor;
  }
  return null;
}

/**
 * The editor a call about an open document goes to, chosen as the engine does: the one of the document it names, the one
 * it asks for, the only one there is (`here`, by the engine's ids), or the one of the document this chat worked on last.
 * Null when that leaves it open.
 */
export function editorOfCall(args: Record<string, unknown>, messages: readonly ChatMsg[], here: readonly string[]): EditorName | null {
  const given = (v: unknown) => v !== undefined && v !== null && v !== '';
  if (given(args.document)) return editorOfDocument(args.document);
  if (given(args.editor)) return typeof args.editor === 'string' ? named(BY_ID, args.editor) : null;
  return here.length === 1 ? named(BY_ID, here[0]) : editorInChat(messages);
}
