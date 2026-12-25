/**
 * The verb layer: every verb call goes through `VerbEngine.call`, in this order:
 *   check   the op is one of the verb's, and every field is one that op takes, of the right
 *           type (check-args.ts);
 *   resolve the document (editor-tagged id, or the session's recent one, or the editor's active);
 *   route   to an editor (router.ts) and its binding;
 *   focus   the document, for editors whose own tools act on the active one;
 *   respell names the document stores with their accents spelled the other way (respell.ts);
 *   run     the binding;
 *   wrap    the result in one envelope: the editor, the document, and why that editor.
 */
import { delegateApprovalTo } from '../core/call-approval.js';
import type { ToolResult, ToolSpec } from '../core/tool-registry.js';
import { checkVerbArgs, LAYER_FIELDS, normalizeCall } from './check-args.js';
import { formatDoc, parseDoc } from './documents.js';
import { BUILTIN_EDITORS, type EditorSet, isBuiltinEditor } from './editors.js';
import { guideHint } from './guide-text.js';
import { rewriteLegacyNames } from './legacy.js';
import { respell } from './respell.js';
import { parseEditor, Router } from './router.js';
import {
  VerbError,
  type BindContext,
  type Binding,
  type DocRef,
  type EditorAdapter,
  type EditorId,
  type VerbSpec,
  isDirect,
  scopeOf,
} from './types.js';

export interface VerbEngineDeps {
  adapters: readonly EditorAdapter[];
  invoke(name: string, args: Record<string, unknown>): Promise<ToolResult>;
  has(name: string): boolean;
  executeScript?(body: string, timeoutMs?: number): Promise<unknown>;
  defaultEditor?: () => EditorId | undefined;
  /** Whether an editor is known not to be on this computer (router.ts). Absent: every loaded one is here. */
  missing?(editor: EditorId): boolean;
  /** Resolves once `missing` can answer. Awaited only when there are several editors to choose from. */
  lookedForEditors?(): Promise<void>;
  /** A registered tool's spec, for checking editor_options against the tool they reach. */
  spec?(name: string): ToolSpec | undefined;
  /**
   * A successful changing call whose binding ran direct scripts, or ran its editor directly, and no editor tool. Nothing else
   * records that work (inner tool calls are what telemetry counts), so the host records it.
   */
  onScriptWork?(editor: EditorId): void;
  /**
   * The conversation the current call belongs to, where one engine serves several (Connect: one
   * per chat). The last-used document is kept per conversation, so a call that names none never
   * lands on another chat's photo. Absent: one conversation, as on Desktop.
   */
  sessionKey?(): string | undefined;
}

/** How many conversations' last-used documents are kept; the longest unused go first. */
export const MAX_REMEMBERED_SESSIONS = 500;

interface Recent {
  /** The document this conversation last worked on, for calls that don't name one. */
  doc?: DocRef;
  /** The editor it last worked in. Closing a document leaves it: the user is still there. */
  editor?: EditorId;
}

/** Fields editor_options may never set: the verb layer owns which document a call reaches. */
const DOCUMENT_KEYS = new Set(['image', 'document', 'id']);

export class VerbEngine {
  readonly router: Router;
  /** Each conversation's last-used document and editor, by session key ('' on Desktop). */
  private readonly sessions = new Map<string, Recent>();

  constructor(private readonly deps: VerbEngineDeps) {
    this.router = new Router(
      deps.adapters,
      deps.has,
      deps.defaultEditor,
      (editor) => deps.missing?.(editor) ?? false
    );
  }

  /**
   * Wait until it is known which of several editors are on this computer. A call that names its
   * editor, or its document with the editor's prefix, leaves nothing to choose and does not wait.
   */
  async looked(call: { editor?: unknown; document?: unknown } = {}): Promise<void> {
    if (!this.deps.lookedForEditors || this.router.loaded().length < 2) return;
    if (call.editor || /^\s*[a-z]+:/.test(String(call.document ?? ''))) return;
    await this.deps.lookedForEditors();
  }

  /**
   * The current call's conversation: '' on Desktop (one conversation). Where a host keeps
   * conversations apart, a call it can't place (no key) has none, so it shares no memory.
   */
  private keyNow(): string | undefined {
    if (!this.deps.sessionKey) return '';
    const key = this.deps.sessionKey();
    return typeof key === 'string' && key !== '' ? key : undefined;
  }

  private recentOf(key: string | undefined): Recent {
    return (key === undefined ? undefined : this.sessions.get(key)) ?? {};
  }

  get recentDocument(): DocRef | undefined {
    return this.recentOf(this.keyNow()).doc;
  }

  /**
   * Forget a document (after it is closed), in every conversation that last used it; with
   * `onlyIn`, in that conversation alone (its editor's documents are its own).
   */
  forget(doc: DocRef, onlyIn?: string): void {
    const recents =
      onlyIn === undefined ? [...this.sessions.values()] : [this.sessions.get(onlyIn) ?? {}];
    for (const r of recents) {
      if (r.doc && r.doc.editor === doc.editor && r.doc.id === doc.id) r.doc = undefined;
    }
  }

  /**
   * A document took a new id (a host renumbered it: a reopen after the editor stopped, a restored
   * checkpoint), or is gone (`to` absent). Every conversation that last used it follows; with
   * `onlyIn`, that conversation alone (its editor's documents are its own).
   */
  moveDocument(from: DocRef, to?: DocRef, onlyIn?: string): void {
    if (!to) return this.forget(from, onlyIn);
    const recents =
      onlyIn === undefined ? [...this.sessions.values()] : [this.sessions.get(onlyIn) ?? {}];
    for (const r of recents) {
      if (r.doc && r.doc.editor === from.editor && r.doc.id === from.id) r.doc = to;
    }
  }

  /** A conversation ended: drop what it last used. */
  endSession(key: string): void {
    this.sessions.delete(key);
  }

  /** Remember the document a conversation used; a call no conversation owns keeps nothing. */
  remember(doc: DocRef, key: string | undefined = this.keyNow()): void {
    if (key === undefined) return;
    // Re-inserted, so the map's order is least recently used first.
    this.sessions.delete(key);
    this.sessions.set(key, { doc, editor: doc.editor });
    while (this.sessions.size > MAX_REMEMBERED_SESSIONS) {
      this.sessions.delete(this.sessions.keys().next().value as string);
    }
  }

  context(doc?: DocRef, editor?: EditorId): BindContext {
    const described = editor ?? doc?.editor;
    return {
      doc,
      ...(described !== undefined && this.router.editors.has(described)
        ? { editor: this.router.editors.get(described) }
        : {}),
      invoke: this.deps.invoke,
      has: this.deps.has,
      executeScript: this.deps.executeScript,
    };
  }

  /**
   * Where a call would go: the editor and document it would run on, found the way call() finds
   * them, without running anything or focusing a document. Undefined when the call would be
   * refused before it reached an editor. A call that names no document and finds none in this
   * conversation gets the editor's active one, read from the editor.
   */
  async target(
    verb: VerbSpec,
    given: Record<string, unknown>
  ): Promise<{ editor: EditorId; document?: string } | undefined> {
    try {
      const raw = normalizeCall(verb, given);
      const op = this.opOf(verb, raw);
      const checked = checkVerbArgs(verb, op, raw);
      const args = verb.prepare ? verb.prepare(op, checked) : checked;
      const editor = parseEditor(args.editor, this.router.editors);
      await this.looked(args);
      let doc = parseDoc(args.document, this.router.here(), this.router.editors);
      const recent = this.recentOf(this.keyNow());
      const route = this.router.route(verb, op, {
        doc,
        editor,
        recent: recent.doc,
        recentEditor: recent.editor,
      });
      if (scopeOf(verb, op) === 'document' && !doc) {
        if (recent.doc && recent.doc.editor === route.editor) doc = recent.doc;
        else if (!this.deps.sessionKey) doc = await this.activeDocument(route.adapter);
      }
      return {
        editor: route.editor,
        ...(doc ? { document: formatDoc(doc, this.router.editors) } : {}),
      };
    } catch (e) {
      if (e instanceof VerbError) return undefined;
      throw e;
    }
  }

  /** Documents whose history is counted around a whole call by openSpan, not by the calls inside. */
  private readonly spans = new Map<string, object>();

  /**
   * Count a document's history for undo around more than the verb call's own work: from now until
   * the returned end(), everything on the document is one verb call, including what an interceptor
   * does on it before and after the call inside. Focuses the document. Undefined when its editor
   * keeps no history record, the document isn't open, or a span is already open on it.
   */
  async openSpan(document: string): Promise<(() => Promise<void>) | undefined> {
    try {
      await this.looked({ document });
      const doc = parseDoc(document, this.router.here(), this.router.editors);
      const adapter = doc && this.deps.adapters.find((a) => a.editor === doc.editor);
      const tracker = adapter?.history;
      if (!doc || !adapter || !tracker) return undefined;
      const k = `${doc.editor}:${doc.id}`;
      if (this.spans.has(k)) return undefined;
      // Held before the first await, so a second open on the document can't slip in meanwhile.
      const token = {};
      this.spans.set(k, token);
      let mark: unknown;
      try {
        if (tracker.focusAndBefore) {
          mark = await tracker.focusAndBefore(doc, this.context(doc));
        } else {
          if (adapter.focus) await adapter.focus(doc, this.context(doc, doc.editor));
          mark = await tracker.before(doc, this.context(doc, doc.editor));
        }
      } catch (e) {
        this.spans.delete(k);
        throw e;
      }
      return async () => {
        if (this.spans.get(k) !== token) return;
        this.spans.delete(k);
        const ctx = this.context(doc, doc.editor);
        try {
          // The history read is the active document's: the work in the span may have left another one active.
          if (adapter.focus) await adapter.focus(doc, ctx);
          await tracker.after(doc, ctx, mark);
        } catch {
          // Closed in the span, or unreadable: nothing to count, and no record to keep.
          tracker.forget(doc);
        }
      };
    } catch (e) {
      if (e instanceof VerbError) return undefined;
      throw e;
    }
  }

  async call(verb: VerbSpec, args: Record<string, unknown>): Promise<ToolResult> {
    try {
      return await this.callUnsafe(verb, args);
    } catch (e) {
      if (e instanceof VerbError) return errorResult(teach(verb, args, e));
      throw e;
    }
  }

  private async callUnsafe(verb: VerbSpec, given: Record<string, unknown>): Promise<ToolResult> {
    const raw = normalizeCall(verb, given);
    const op = this.opOf(verb, raw);
    const missing = (verb.input.required ?? []).find(
      (k) => k !== verb.opField && (raw[k] === undefined || raw[k] === null)
    );
    if (missing) throw new VerbError(`Missing required argument: ${missing}`, 'bad_input');
    const checked = checkVerbArgs(verb, op, raw);
    const args = verb.prepare ? verb.prepare(op, checked) : checked;
    const editor = parseEditor(args.editor, this.router.editors);
    // Read once: the host's current conversation may change while this call awaits its editor.
    const key = this.keyNow();
    await this.looked(args);
    let doc = parseDoc(args.document, this.router.here(), this.router.editors);
    const recent = this.recentOf(key);
    const route = this.router.route(verb, op, {
      doc,
      editor,
      recent: recent.doc,
      recentEditor: recent.editor,
    });

    if (scopeOf(verb, op) === 'document' && !doc) {
      if (recent.doc && recent.doc.editor === route.editor) doc = recent.doc;
      else if (this.deps.sessionKey) {
        // The editor's active document may be another conversation's: name one instead.
        throw new VerbError(
          `This conversation has no document open in ${this.router.editors.label(route.editor)}. Open one with open_photo, or say which with document.`,
          'no_document'
        );
      } else doc = await this.activeDocument(route.adapter);
    }
    const inner: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(args)) if (!LAYER_FIELDS.has(k)) inner[k] = v;

    const options = this.editorOptions(args.editor_options, route.binding, route.editor);
    const ctx = this.context(doc, route.editor);
    const unused = new Set(options ? Object.keys(options) : []);
    if (options) {
      const reach = new Set(toolsOf(route.binding));
      const invoke = ctx.invoke;
      ctx.invoke = (tool, a) => {
        if (!reach.has(tool)) return invoke(tool, a);
        const accepts = this.fieldsOf(tool);
        const extra: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(options)) {
          // What the binding sets itself wins: an option never changes a normalized field.
          if (accepts.has(k) && !(k in a)) {
            extra[k] = v;
            unused.delete(k);
          }
        }
        return invoke(tool, { ...a, ...extra });
      };
    }

    // Count what a changing call does to the editor's history, so undo can take back whole calls.
    // Not around close_photo: the document is gone after it, and its record with it. Not inside an
    // open span: the span counts this call together with the work around it.
    const tracker =
      doc &&
      !verb.readOnly &&
      verb.name !== 'history' &&
      verb.name !== 'close_photo' &&
      !this.spans.has(`${doc.editor}:${doc.id}`) &&
      scopeOf(verb, op) === 'document'
        ? route.adapter.history
        : undefined;
    // Focus, then the history before the call: one round trip where the editor can do both.
    let mark: unknown;
    if (doc && tracker?.focusAndBefore) {
      mark = await tracker.focusAndBefore(doc, this.context(doc));
    } else {
      if (doc && route.adapter.focus) {
        await route.adapter.focus(doc, this.context(doc, route.editor));
      }
      if (tracker) mark = await tracker.before(doc!, ctx);
    }
    // A tool that asks the person first (relight spends Adobe credits) may ask in this verb's
    // place, when the client called this verb itself.
    if (route.binding.tool) delegateApprovalTo(verb.name, route.binding.tool);
    // Count what the binding itself runs (not the history reads around it): a changing call made
    // only of direct scripts reaches no editor tool, so onScriptWork records its work.
    let invoked = 0;
    let scripted = 0;
    const run = ctx.executeScript;
    const deferred: Array<() => Promise<void>> = [];
    const runCtx: BindContext = {
      ...ctx,
      defer: (step) => {
        deferred.push(step);
      },
      invoke: (tool, a) => {
        invoked += 1;
        return ctx.invoke(tool, a);
      },
      ...(run
        ? {
            executeScript: (body: string, timeoutMs?: number) => {
              scripted += 1;
              return run(body, timeoutMs);
            },
          }
        : {}),
    };
    let result: ToolResult;
    try {
      result = await route.binding.run(
        await this.asDocumentSpells(verb, op, inner, doc, route.adapter),
        runCtx
      );
    } finally {
      for (const step of deferred.reverse()) {
        try {
          await step();
        } catch {
          // A clean-up step never fails the call.
        }
      }
      if (tracker) await tracker.after(doc!, ctx, mark);
    }
    const direct = isDirect(route.binding);
    if (
      !result.isError &&
      verb.activity === 'mutate' &&
      (scripted > 0 || direct) &&
      invoked === 0
    ) {
      this.deps.onScriptWork?.(route.editor);
    }
    if (unused.size) {
      const list = [...unused];
      result = {
        ...result,
        content: [
          ...(result.content ?? []),
          { type: 'text', text: `editor_options not used on this path: ${list.join(', ')}.` },
        ],
        structuredContent: { ...(result.structuredContent ?? {}), editor_options_unused: list },
      };
    }

    // A binding that opened or created a document reports it in `document`; remember it.
    const sc = (result.structuredContent ?? {}) as Record<string, unknown>;
    const produced =
      typeof sc.document === 'string'
        ? parseDoc(sc.document, [route.editor], this.router.editors)
        : doc;
    if (!result.isError && produced) {
      if (verb.name === 'close_photo') {
        // A conversation's own documents are forgotten in that conversation only, and in none
        // when the call can't be placed in one.
        if (route.adapter.documentsPerConversation?.() !== true) this.forget(produced);
        else if (key !== undefined) this.forget(produced, key);
        route.adapter.history?.forget(produced);
        this.spans.delete(`${produced.editor}:${produced.id}`);
      } else this.remember(produced, key);
    }
    return envelope(result, route.editor, produced, route.why, this.router.editors);
  }

  /**
   * The arguments with names spelled as the document spells them; as given when it can't be read.
   * GIMP says only once that a restart lost the open images, so that failure is passed on.
   */
  private async asDocumentSpells(
    verb: VerbSpec,
    op: string,
    args: Record<string, unknown>,
    doc: DocRef | undefined,
    adapter: EditorAdapter
  ): Promise<Record<string, unknown>> {
    if (!doc || !adapter.documentNames) return args;
    try {
      return await respell(verb.name, op, args, () =>
        adapter.documentNames!(doc, this.context(doc, adapter.editor))
      );
    } catch (e) {
      if (e instanceof VerbError && e.message.includes('gimp_session_restarted')) throw e;
      return args;
    }
  }

  private fieldsOf(tool: string): Set<string> {
    return new Set(Object.keys(this.deps.spec?.(tool)?.inputSchema.properties ?? {}));
  }

  /**
   * Check editor_options before anything runs: a plain object whose every key some tool this
   * binding may run accepts. A key no tool takes is refused, never dropped.
   */
  private editorOptions(
    value: unknown,
    binding: Binding,
    editor: EditorId
  ): Record<string, unknown> | undefined {
    if (value === undefined || value === null) return undefined;
    if (!isBuiltinEditor(editor)) {
      throw new VerbError(
        `${this.router.editors.label(editor)} takes no editor_options.`,
        'unsupported_field',
        { editor, fields: ['editor_options'] }
      );
    }
    if (typeof value !== 'object' || Array.isArray(value)) {
      throw new VerbError('editor_options must be an object of field: value.', 'bad_input');
    }
    const options = value as Record<string, unknown>;
    if (isDirect(binding) && Object.keys(options).length) {
      throw new VerbError(
        `${this.router.editors.label(editor)} takes no editor_options on this call: leave them out.`,
        'unsupported_field',
        { editor, fields: Object.keys(options) }
      );
    }
    const known = new Set(toolsOf(binding).flatMap((t) => [...this.fieldsOf(t)]));
    const bad = Object.keys(options).filter((k) => DOCUMENT_KEYS.has(k) || !known.has(k));
    if (bad.length) {
      throw new VerbError(
        `${this.router.editors.label(editor)}'s tool for this call doesn't take ${bad.join(', ')}.`,
        'unsupported_field',
        { editor, fields: bad }
      );
    }
    return Object.keys(options).length ? options : undefined;
  }

  private opOf(verb: VerbSpec, args: Record<string, unknown>): string {
    if (!verb.opField) return 'default';
    const v = args[verb.opField];
    if (v === undefined) {
      throw new VerbError(`Missing required argument: ${verb.opField}`, 'bad_input');
    }
    if (typeof v !== 'string' || !verb.ops.some((o) => o.name === v)) {
      throw new VerbError(
        `${verb.opField} must be one of: ${verb.ops.map((o) => o.name).join(', ')}.`,
        'bad_input'
      );
    }
    return v;
  }

  private async activeDocument(adapter: EditorAdapter): Promise<DocRef> {
    const docs = await adapter.listDocuments(this.context(undefined, adapter.editor));
    const label = this.router.editors.label(adapter.editor);
    const active = docs.find((d) => d.active) ?? (docs.length === 1 ? docs[0] : undefined);
    if (!active) {
      throw new VerbError(
        docs.length === 0
          ? `No document is open in ${label}. Open one with open_photo.`
          : `Several documents are open in ${label} and none is active. Say which with document.`,
        docs.length === 0 ? 'no_document' : 'ambiguous_document'
      );
    }
    return { editor: adapter.editor, id: active.id };
  }
}

/** The tools a binding may run: none for a direct binding. */
function toolsOf(b: Binding): string[] {
  return [...(b.tool ? [b.tool] : []), ...(b.needs ?? []), ...(b.alsoTools ?? [])];
}

/** Refusals a guided verb's guide answers: the call's own fields or op. */
const TEACHABLE = new Set(['bad_input', 'unsupported_field', 'unsupported_op']);

/** A refusal of a call to a guided verb, ending with where to read how to call it. */
export function teach(verb: VerbSpec, args: Record<string, unknown>, e: VerbError): VerbError {
  if (!verb.guide || !TEACHABLE.has(e.code)) return e;
  const op = verb.opField ? args[verb.opField] : undefined;
  const known = typeof op === 'string' && verb.ops.some((o) => o.name === op);
  return new VerbError(e.message + guideHint(verb.name, known ? op : undefined), e.code, {
    ...e.extra,
    guide: { tool: verb.name, ...(known ? { op } : {}) },
  });
}

export function errorResult(e: VerbError): ToolResult {
  return {
    content: [{ type: 'text', text: e.message }],
    isError: true,
    structuredContent: { code: e.code, message: e.message, ...e.extra },
  };
}

/**
 * Add the editor, document and routing reason to a binding's result. On a failure the note goes
 * last: the first text block is read as the error (session log, telemetry, step summaries).
 */
export function envelope(
  result: ToolResult,
  editor: EditorId,
  doc: DocRef | undefined,
  why: string,
  editors: EditorSet = BUILTIN_EDITORS
): ToolResult {
  const where = `${editors.label(editor)}${doc ? ` ${formatDoc(doc, editors)}` : ''}`;
  const head = { type: 'text' as const, text: `[${where}] (${why})` };
  const content = (result.content ?? []).map((c) =>
    c.type === 'text' ? { ...c, text: rewriteLegacyNames(c.text) } : c
  );
  const own = { ...(result.structuredContent ?? {}) } as Record<string, unknown>;
  if (doc) {
    // An editor's bare id for the document says what `document` says; a close reports true,
    // the same in every editor.
    if (own.image !== undefined && String(own.image) === doc.id) delete own.image;
    if (typeof own.closed === 'number' && String(own.closed) === doc.id) own.closed = true;
  }
  return {
    ...result,
    content: result.isError ? [...content, head] : [head, ...content],
    structuredContent: {
      ...own,
      editor,
      ...(doc ? { document: formatDoc(doc, editors) } : {}),
      routed_because: why,
    },
  };
}
