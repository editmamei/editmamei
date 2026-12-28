/**
 * Choosing the editor for a call (plan section 6). In this order:
 *   1. The document's editor. A document named in the call fixes the editor; naming a different
 *      `editor` too is refused rather than guessed.
 *   2. The editor the call asks for.
 *   For an op on a document: the only loaded editor, else the editor of the document this session
 *   last worked on, else the call is refused as ambiguous. For any other op, and a call that starts
 *   something new (`startsBlank`):
 *   3. The person's default editor (`EDITMAMEI_DEFAULT_EDITOR`, else the `default_editor` setting), when loaded and able.
 *   4. The editor this session last worked in, when it can run the op.
 *   5. The first loaded editor that can run the op, in quality order.
 * An editor can be loaded without being installed (Photoshop's tools register unchecked, and on
 * Linux GIMP's do). One known to be missing is left out wherever the router chooses, and is
 * reached only when the call, its document or the person's default names it.
 * Quality ranks from the conformance kit replace the fixed order in step 5 later (Phase 5).
 */
import { readDefaultEditor } from '../core/settings.js';
import { EDITION } from '../edition.js';
import { TOOL_TIERS } from '../core/tool-tiers.js';
import { isOpAllowedInEdition } from '../core/op-tiers.js';
import { BUILTIN_EDITORS, EditorSet, QUALITY_ORDER } from './editors.js';
import {
  VerbError,
  type Binding,
  type DocRef,
  type EditorAdapter,
  type EditorId,
  type VerbSpec,
  isDirect,
  scopeOf,
} from './types.js';

export { QUALITY_ORDER };

export interface Route {
  editor: EditorId;
  adapter: EditorAdapter;
  binding: Binding;
  /** One line: why this editor. Returned to the AI in the result envelope. */
  why: string;
}

export function parseEditor(
  value: unknown,
  editors: EditorSet = BUILTIN_EDITORS
): EditorId | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'string' && editors.has(value)) return value;
  throw new VerbError(`editor must be one of: ${editors.ids.join(', ')}.`, 'bad_input');
}

export function defaultEditorFromEnv(
  env: Record<string, string | undefined> = process.env
): EditorId | undefined {
  const v = env.EDITMAMEI_DEFAULT_EDITOR?.trim().toLowerCase();
  return v && BUILTIN_EDITORS.has(v) ? v : undefined;
}

/**
 * The person's default editor: `EDITMAMEI_DEFAULT_EDITOR` for this process, else the saved
 * `default_editor` setting, read live so a change applies without a restart.
 */
export function defaultEditorSetting(
  env: Record<string, string | undefined> = process.env,
  settings: () => EditorId | undefined = () => readDefaultEditor()
): EditorId | undefined {
  return defaultEditorFromEnv(env) ?? settings();
}

export class Router {
  /** This instance's editors: the adapters it was given, in routing order. */
  readonly editors: EditorSet;

  constructor(
    private readonly adapters: readonly EditorAdapter[],
    private readonly has: (tool: string) => boolean,
    private readonly defaultEditor: () => EditorId | undefined = () => undefined,
    /** Whether an editor is known not to be on this computer. Unknown counts as here. */
    readonly missing: (editor: EditorId) => boolean = () => false
  ) {
    this.editors = EditorSet.of(adapters);
  }

  /** Editors whose surface is loaded right now (their presence tool is registered). */
  loaded(): EditorId[] {
    return this.editors.ids.filter((e) => {
      const a = this.adapter(e);
      if (!a) return false;
      return a.present ? a.present() : this.has(a.presenceTool);
    });
  }

  /** The loaded editors a call may be sent to unasked: all but the missing, or all when none is left. */
  here(): EditorId[] {
    const loaded = this.loaded();
    const here = loaded.filter((e) => !this.missing(e));
    return here.length ? here : loaded;
  }

  private label(editor: EditorId): string {
    return this.editors.label(editor);
  }

  adapter(editor: EditorId): EditorAdapter | undefined {
    return this.adapters.find((a) => a.editor === editor);
  }

  /** The binding for (verb, op) in `editor`, if that editor declares one and can run it now. */
  available(editor: EditorId, verb: string, op: string): Binding | undefined {
    const b = this.adapter(editor)?.bindings[verb]?.[op];
    if (!b) return undefined;
    // A direct binding runs no tool: its own tier row (failing closed to dev) decides.
    if (isDirect(b)) return isOpAllowedInEdition(verb, op, editor, EDITION) ? b : undefined;
    if (!b.provided && !this.has(b.tool!)) return undefined;
    if (b.needs && !b.needs.every((t) => this.has(t))) return undefined;
    return b;
  }

  /** Why (verb, op) can't run in `editor`, as a refusal. */
  refusal(editor: EditorId, verb: VerbSpec, op: string): VerbError {
    const declared = this.adapter(editor)?.bindings[verb.name]?.[op];
    // A direct op this edition may not run reads as one the editor can't do yet.
    const b =
      declared && isDirect(declared) && !this.available(editor, verb.name, op)
        ? undefined
        : declared;
    const label = this.label(editor);
    const what = verb.opField ? `${verb.name} ${verb.opField}=${op}` : verb.name;
    if (!this.loaded().includes(editor)) {
      return new VerbError(`${label} isn't available in this session.`, 'editor_unavailable', {
        editor,
      });
    }
    if (!b && verb.ops.find((o) => o.name === op)?.tier === 'pro') {
      // No editor holds code for this Pro op: no module supplies it (the host has no Pro).
      if (!this.adapters.some((a) => a.bindings[verb.name]?.[op])) {
        return new VerbError(`${what} needs Editmamei Pro.`, 'needs_pro', { editor });
      }
    }
    if (!b) {
      const elsewhere = this.here().filter((e) => e !== editor && this.available(e, verb.name, op));
      return new VerbError(
        `${label} can't do ${what} yet.` +
          (elsewhere.length ? ` ${elsewhere.map((e) => this.label(e)).join(' and ')} can.` : ''),
        'unsupported_op',
        { editor, can_run_in: elsewhere }
      );
    }
    const missing = [...(b.provided || isDirect(b) ? [] : [b.tool!]), ...(b.needs ?? [])].find(
      (t) => !this.has(t)
    );
    if (missing && TOOL_TIERS[missing] === 'pro') {
      return new VerbError(`${what} in ${label} needs Editmamei Pro.`, 'needs_pro', { editor });
    }
    return new VerbError(`${what} in ${label} isn't available on this host.`, 'not_on_this_host', {
      editor,
    });
  }

  route(
    verb: VerbSpec,
    op: string,
    opts: {
      doc?: DocRef;
      editor?: EditorId;
      recent?: DocRef;
      recentEditor?: EditorId;
      /** The call names no document because it starts a new one: no question of which. */
      blank?: boolean;
    }
  ): Route {
    const loaded = this.loaded();
    if (loaded.length === 0) {
      throw new VerbError(
        this.editors.builtinOnly
          ? 'No editor is available. Start Photoshop or GIMP (or set up PhotoCraft) and try again.'
          : `${this.editors.all.map((d) => d.label).join(' and ')} isn't available right now. Try again in a moment.`,
        'editor_unavailable'
      );
    }
    const here = this.here();
    const pick = (editor: EditorId, why: string): Route => {
      const binding = this.available(editor, verb.name, op);
      if (!binding) throw this.refusal(editor, verb, op);
      return { editor, adapter: this.adapter(editor)!, binding, why };
    };

    if (opts.doc) {
      if (opts.editor && opts.editor !== opts.doc.editor) {
        throw new VerbError(
          `That document is in ${this.label(opts.doc.editor)}, not ${this.label(opts.editor)}. Leave out editor, or open the photo in ${this.label(opts.editor)} first.`,
          'bad_input'
        );
      }
      return pick(opts.doc.editor, 'the document is open there');
    }
    if (opts.editor) return pick(opts.editor, 'you asked for it');

    if (scopeOf(verb, op) === 'document') {
      if (here.length === 1) {
        return pick(
          here[0],
          loaded.length === 1 ? 'the only editor loaded' : 'the only editor on this computer'
        );
      }
      if (opts.recent && this.available(opts.recent.editor, verb.name, op)) {
        return pick(opts.recent.editor, 'the document you were working on is there');
      }
      if (!opts.blank)
        throw new VerbError(
          `Several editors are loaded (${here.map((e) => this.label(e)).join(', ')}). Say which document: inspect with what=documents lists them.`,
          'ambiguous_document'
        );
    }

    const preferred = this.defaultEditor();
    if (preferred && loaded.includes(preferred) && this.available(preferred, verb.name, op)) {
      return pick(preferred, 'your default editor');
    }
    const lastEditor = opts.recent?.editor ?? opts.recentEditor;
    if (lastEditor && this.available(lastEditor, verb.name, op)) {
      return pick(lastEditor, 'the editor you were working in');
    }
    for (const e of here) {
      if (this.available(e, verb.name, op)) return pick(e, 'the best loaded editor for this');
    }
    throw this.refusal(here[0], verb, op);
  }
}
