/**
 * The editors one engine instance drives, as plain data. A host passes its own adapters (its whole
 * editor list) to `createVerbsModule`; everything that names an editor to the AI (the `editor`
 * field's enum, document ids, status, router errors) reads this instance's set, never a global, so
 * a host's own editor never shows in another host's surface.
 *
 * A leaf module with type-only imports: a host that only needs an editor's description (Connect's
 * Worker, which routes before any engine starts) can import it without the bindings.
 */
import type { BuiltinEditorId, EditorAdapter, EditorId } from './types.js';

/** What an editor is, apart from its code. */
export interface EditorDescription {
  id: EditorId;
  /** Its name in text the AI reads ("GIMP", "Editmamei Cloud"). */
  label: string;
  /** The prefix its document ids carry: `ps:1234`, `cloud:3`. */
  prefix: string;
  /** The tool whose registration says this editor is loaded. */
  presenceTool: string;
  /** Where it runs: on the person's own computer, or hosted by the service. */
  place: 'desktop' | 'hosted';
  /** Verbs whose calls in this editor may fetch from the internet (a photo or sky by URL). */
  openWorld?: readonly string[];
  /** A host's own paragraph for the server instructions: how photos get in and out. */
  instructions?: string;
}

export const BUILTIN_DESCRIPTIONS: Readonly<Record<BuiltinEditorId, EditorDescription>> = {
  photoshop: {
    id: 'photoshop',
    label: 'Photoshop',
    prefix: 'ps',
    presenceTool: 'ps_ping',
    place: 'desktop',
  },
  gimp: { id: 'gimp', label: 'GIMP', prefix: 'gimp', presenceTool: 'gimp_ping', place: 'desktop' },
  photocraft: {
    id: 'photocraft',
    label: 'PhotoCraft',
    prefix: 'pc',
    presenceTool: 'pc_ping',
    place: 'desktop',
  },
};

/** The router's fixed preference among the built-in editors, until quality ranks exist. */
export const QUALITY_ORDER: readonly BuiltinEditorId[] = ['photoshop', 'gimp', 'photocraft'];

export function isBuiltinEditor(id: EditorId): id is BuiltinEditorId {
  return Object.hasOwn(BUILTIN_DESCRIPTIONS, id);
}

/** An adapter's description: a built-in editor's, or the one a host's adapter carries. */
export function describeAdapter(adapter: EditorAdapter): EditorDescription {
  if (adapter.description) {
    return { ...adapter.description, id: adapter.editor, presenceTool: adapter.presenceTool };
  }
  if (isBuiltinEditor(adapter.editor)) {
    return { ...BUILTIN_DESCRIPTIONS[adapter.editor], presenceTool: adapter.presenceTool };
  }
  throw new Error(`editor '${adapter.editor}' needs a description (label, prefix, place)`);
}

/** The editors of one engine instance, in routing order. */
export class EditorSet {
  readonly all: readonly EditorDescription[];
  private readonly byId: Map<EditorId, EditorDescription>;
  private readonly byPrefixMap: Map<string, EditorDescription>;

  constructor(descriptions: readonly EditorDescription[]) {
    const rank = (d: EditorDescription) => {
      const i = (QUALITY_ORDER as readonly string[]).indexOf(d.id);
      return i < 0 ? QUALITY_ORDER.length : i;
    };
    // Built-ins in quality order, then a host's own in the order it gave them.
    this.all = descriptions
      .map((d, i) => ({ d, i }))
      .sort((a, b) => rank(a.d) - rank(b.d) || a.i - b.i)
      .map(({ d }) => d);
    this.byId = new Map(this.all.map((d) => [d.id, d]));
    this.byPrefixMap = new Map();
    for (const d of this.all) {
      // Document ids are read as <letters>:<id>; any other prefix could never be named.
      if (!/^[a-z]+$/.test(d.prefix)) {
        throw new Error(`editor '${d.id}' has prefix '${d.prefix}': use lowercase letters only`);
      }
      if (this.byPrefixMap.has(d.prefix)) {
        throw new Error(
          `editors '${this.byPrefixMap.get(d.prefix)!.id}' and '${d.id}' share the prefix '${d.prefix}'`
        );
      }
      this.byPrefixMap.set(d.prefix, d);
    }
  }

  static of(adapters: readonly EditorAdapter[]): EditorSet {
    return new EditorSet(adapters.map(describeAdapter));
  }

  get ids(): EditorId[] {
    return this.all.map((d) => d.id);
  }

  has(id: EditorId): boolean {
    return this.byId.has(id);
  }

  /** Whether this is the engine's own three editors, whose wording is kept exactly as it was. */
  get builtinOnly(): boolean {
    return this.all.every((d) => isBuiltinEditor(d.id));
  }

  get(id: EditorId): EditorDescription | undefined {
    return this.byId.get(id);
  }

  label(id: EditorId): string {
    return this.byId.get(id)?.label ?? (isBuiltinEditor(id) ? BUILTIN_DESCRIPTIONS[id].label : id);
  }

  prefix(id: EditorId): string {
    return (
      this.byId.get(id)?.prefix ?? (isBuiltinEditor(id) ? BUILTIN_DESCRIPTIONS[id].prefix : id)
    );
  }

  byPrefix(prefix: string): EditorDescription | undefined {
    return this.byPrefixMap.get(prefix);
  }
}

/** The engine's own editors, as Desktop and the local engine run them. */
export const BUILTIN_EDITORS = new EditorSet(Object.values(BUILTIN_DESCRIPTIONS));

/** An editor's label: from its description when the caller has one, else a built-in's own. */
export function labelOf(editor: EditorId | EditorDescription): string {
  if (typeof editor !== 'string') return editor.label;
  return isBuiltinEditor(editor) ? BUILTIN_DESCRIPTIONS[editor].label : editor;
}

/** An editor's document prefix: from its description when the caller has one, else a built-in's own. */
export function prefixOf(editor: EditorId | EditorDescription): string {
  if (typeof editor !== 'string') return editor.prefix;
  return isBuiltinEditor(editor) ? BUILTIN_DESCRIPTIONS[editor].prefix : editor;
}
